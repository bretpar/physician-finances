import { currentTaxYear as currentCalendarTaxYear } from "@/lib/taxYearContext";
import { actionableLinkIssues, LINK_ISSUE_LABEL } from "@/components/IncomeLinkIssuesBanner";
import { useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useTransactions, useTransactionHistory } from "@/hooks/useTransactions";
import { useIncomeEntries } from "@/hooks/useIncome";
import { useTaxEstimate } from "@/hooks/useTaxEstimate";
import { useCompanies } from "@/contexts/CompanyContext";
import {
  useSuggestedMatches,
  useLinkTransactions,
  useCreateMatchGroup,
  useIgnoreMatch, detachFromGroup, applyLinkedDepositSummary } from "@/hooks/useTransactionMatching";
import { buildRecordSelectionBridge } from "@/lib/recordSelectionBridge";
import { buildLinkReviewItems, buildLineageConflictItems, buildNetDifferenceItems, manualLinkCandidates, type LinkReviewItem } from "@/lib/linkReview";
import { useBusinessReconciliations, usePersonalReconciliations, useAcceptDepositDifference, useReopenDepositDifference, type RecordReconciliation } from "@/hooks/useDepositReconciliation";
import { buildAcceptance, fromCents } from "@/lib/depositReconciliation";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "sonner";
import { useNavigate } from "react-router-dom";
import ReviewPaymentDialog from "@/components/ReviewPaymentDialog";
import { reviewOfRecord } from "@/components/DepositReconciliationCard";
import { usePaymentConflictReviews, PaymentConflictReviewDialog } from "@/components/PaymentConflictReview";
import { useUndoPaymentResolution } from "@/hooks/useLineageConfirmations";
import { useDepositDifferenceAcceptances } from "@/hooks/useDepositReconciliation";
import { useUnlinkMatchGroupItem } from "@/hooks/useTransactionMatching";
import { useUnlinkIncomeMatchGroupItem } from "@/hooks/useIncomeMatching";
import { RETIREMENT_OUTCOME_LABEL } from "@/lib/paymentResolution";

const KIND_LABEL: Record<LinkReviewItem["kind"], string> = {
  suggested: "Suggested match",
  unlinked_deposit: "Unlinked deposit",
  unconfirmed_income: "No deposit linked",
  auto_linked: "Linked automatically",
  merge_group: "Entry and deposits don't line up",
  income_conflict: "Income-record conflict",
  net_difference: "Net difference",
};

const money = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function useAllLinks() {
  return useQuery({
    queryKey: ["transaction-links", "all-for-review"],
    queryFn: async () => {
      const { data, error } = await supabase.from("transaction_links").select("*").eq("status", "linked");
      if (error) throw error;
      return data || [];
    },
  });
}

function useDismissals() {
  return useQuery({
    queryKey: ["link-review-dismissals"],
    queryFn: async () => {
      const { data, error } = await supabase.from("link_review_dismissals").select("item_key");
      if (error) throw error;
      return new Set((data || []).map((d) => d.item_key));
    },
  });
}

/** Undo a group's links and return its records to active/unmatched (links and link status only). */
async function releaseGroup(groupId: string | null | undefined, txIds: string[]) {
  let canonicalId: string | null = null;
  if (groupId) {
    const { data: link } = await supabase
      .from("transaction_links")
      .select("manual_transaction_id")
      .eq("linked_group_id", groupId)
      .eq("status", "linked")
      .limit(1)
      .maybeSingle();
    canonicalId = ((link as any)?.manual_transaction_id as string | undefined) ?? null;
    const { error } = await supabase.from("transaction_links").update({ status: "unlinked" }).eq("linked_group_id", groupId);
    if (error) throw error;
  }
  // Same rule as every other unlink: a bank deposit released from a payment
  // that keeps its own record waits for review instead of counting as income.
  await detachFromGroup(txIds, canonicalId);
  if (canonicalId) await applyLinkedDepositSummary(canonicalId, []);
}

export default function LinkReview() {
  const qc = useQueryClient();
  const { data: transactions = [], isLoading: txLoading } = useTransactions();
  const { data: incomeEntries = [], isLoading: ieLoading } = useIncomeEntries();
  const { data: links = [] } = useAllLinks();
  const { data: dismissed = new Set<string>() } = useDismissals();
  const { recordSelection, mergeLineageFindings, linkIssues } = useTaxEstimate({ taxYear: currentCalendarTaxYear() });
  const { companies } = useCompanies();
  const checkIssues = actionableLinkIssues(linkIssues ?? []);
  const suggestions = useSuggestedMatches(transactions as any, incomeEntries as any);
  const linkPair = useLinkTransactions();
  const createGroup = useCreateMatchGroup();
  const ignore = useIgnoreMatch();
  const [pick, setPick] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const navigate = useNavigate();
  const conflictReviews = usePaymentConflictReviews();
  const undoResolution = useUndoPaymentResolution();
  const unlinkBusinessDeposit = useUnlinkMatchGroupItem();
  const unlinkPersonalDeposit = useUnlinkIncomeMatchGroupItem();
  const { data: differenceAcceptances } = useDepositDifferenceAcceptances();
  const [conflictGroupId, setConflictGroupId] = useState<string | null>(null);
  const [differenceKey, setDifferenceKey] = useState<string | null>(null);

  const bridge = useMemo(() => {
    const sel = recordSelection?.actualOnly;
    if (!sel) return null;
    const ids = (r: any[]) => r.map((x) => x.id as string);
    return buildRecordSelectionBridge({
      incomeEntries: incomeEntries as any[],
      transactions: transactions as any[],
      transactionLinks: links as any[],
      plannerConversions: [],
      companies: companies as any[],
      selection: {
        businessIncomeTransactionIds: ids(sel.businessIncomeTransactions),
        linkedEnrichmentEntryIds: ids(sel.linkedEnrichmentEntries),
        personalEntryIds: ids(sel.personalEntries),
        projectedPaychecks: sel.projectedPaychecks,
      },
    });
  }, [recordSelection, incomeEntries, transactions, links, companies]);

  const items = useMemo(
    () =>
      buildLinkReviewItems({
        transactions: transactions as any[],
        incomeEntries: incomeEntries as any[],
        transactionLinks: links as any[],
        suggestions: suggestions as any,
        bridge,
        dismissedKeys: dismissed,
        today: new Date().toISOString().slice(0, 10),
      }),
    [transactions, incomeEntries, links, suggestions, bridge, dismissed],
  );

  const refresh = () => {
    ["transactions", "transaction-links", "income_entries", "match-groups", "link-review-dismissals", "tax-estimate"].forEach((k) =>
      qc.invalidateQueries({ queryKey: [k] }),
    );
  };

  const markReviewed = useMutation({
    mutationFn: async (key: string) => {
      const { error } = await supabase.from("link_review_dismissals").insert({ item_key: key });
      if (error) throw error;
    },
    onSuccess: () => {
      refresh();
      toast.success("Marked as reviewed");
    },
    onError: (e: any) => toast.error(e.message),
  });

  async function run(key: string, fn: () => Promise<unknown>) {
    setBusy(key);
    try {
      await fn();
      refresh();
    } catch (e: any) {
      toast.error(e?.message || "Something went wrong");
    } finally {
      setBusy(null);
    }
  }

  const txById = useMemo(() => new Map((transactions as any[]).map((t) => [t.id, t])), [transactions]);

  // Historical findings. Both lists are read from calculations that already
  // exist (merge lineage, deposit reconciliation); nothing is recomputed here.
  const mirrorByTx = useMemo(() => {
    const map = new Map<string, any>();
    for (const e of incomeEntries as any[]) if (e.linked_transaction_id) map.set(e.linked_transaction_id, e);
    return map;
  }, [incomeEntries]);
  const { data: transactionHistory } = useTransactionHistory();
  const business = useBusinessReconciliations(mirrorByTx);
  const personal = usePersonalReconciliations();
  const acceptDifference = useAcceptDepositDifference();
  const reopenDifference = useReopenDepositDifference();
  const reconciliations = useMemo(
    () => [...business.byCanonical.values(), ...personal.byCanonical.values()],
    [business.byCanonical, personal.byCanonical],
  );
  const reconByKey = useMemo(() => new Map<string, RecordReconciliation>(reconciliations.map((r) => [r.acceptanceKey, r])), [reconciliations]);
  const conflictItems = useMemo(
    () => (transactionHistory ? buildLineageConflictItems({ findings: mergeLineageFindings ?? [], incomeEntries: incomeEntries as any[], transactionHistory: transactionHistory as any[] }) : []),
    [mergeLineageFindings, incomeEntries, transactionHistory],
  );
  const netItems = useMemo(() => {
    const grossById = new Map<string, number>();
    for (const r of business.byCanonical.values()) {
      const t = txById.get(r.canonicalId);
      if (t) grossById.set(r.canonicalId, Math.abs(Number(t.amount) || 0));
    }
    for (const group of personal.groups?.values() ?? []) for (const it of group) {
      const e: any = it.entry;
      grossById.set(e.id, Number(e.gross_amount) || Number(e.paycheck_amount) || 0);
    }
    return buildNetDifferenceItems({ reconciliations, grossById });
  }, [reconciliations, business.byCanonical, personal.groups, txById]);
  const entryByCanonical = useMemo(() => {
    const map = new Map<string, any>();
    for (const r of business.byCanonical.values()) map.set(r.canonicalId, mirrorByTx.get(r.canonicalId));
    for (const group of personal.groups?.values() ?? []) for (const it of group) map.set((it.entry as any).id, it.entry);
    return map;
  }, [business.byCanonical, personal.groups, mirrorByTx]);
  const grossOf = (rec: RecordReconciliation) =>
    rec.kind === "business" ? Math.abs(Number(txById.get(rec.canonicalId)?.amount) || 0) : undefined;
  const differenceRecord = differenceKey ? reconByKey.get(differenceKey) : undefined;
  const resolvedConflicts = Array.from(conflictReviews.entries()).filter(([, r]) => r.resolution && !r.resolutionStale);
  const openFindings = [...conflictItems, ...netItems.filter((i) => !i.confirmed)].sort((a, b) => String(b.date ?? "").localeCompare(String(a.date ?? "")));
  const confirmedDifferences = netItems.filter((i) => i.confirmed);

  function findingCard(item: LinkReviewItem) {
    const rec = item.acceptanceKey ? reconByKey.get(item.acceptanceKey) : undefined;
    return (
      <Card key={item.key} data-testid={`finding-${item.kind}`}>
        <CardContent className="space-y-3 p-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <Badge variant={item.kind === "income_conflict" ? "destructive" : "secondary"}>
                {item.confirmed ? "Confirmed difference" : KIND_LABEL[item.kind]}
              </Badge>
              <p className="mt-2 break-words font-medium text-foreground">{item.title}</p>
              <p className="text-xs text-muted-foreground">{item.date ?? "No date"}</p>
            </div>
            <p className="font-semibold tabular-nums text-foreground">{money(item.amount)}</p>
          </div>
          <p className="break-words rounded-md bg-muted p-3 text-sm text-muted-foreground">{item.howCounted}</p>
          {item.kind === "income_conflict" ? (
            <div className="space-y-2">
              {item.groupId && conflictReviews.get(item.groupId)?.resolutionStale && (
                <p className="text-xs text-destructive">The records changed after you confirmed this payment, so that confirmation is no longer used.</p>
              )}
              <p className="text-xs text-muted-foreground">This stays listed until you confirm the payment. Nothing is changed until you do.</p>
              {item.groupId && conflictReviews.has(item.groupId) && (
                <Button size="sm" onClick={() => setConflictGroupId(item.groupId!)}>Review payment</Button>
              )}
            </div>
          ) : rec ? (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant={item.confirmed ? "outline" : "default"} onClick={() => setDifferenceKey(rec.acceptanceKey)}>Review payment</Button>
              {item.confirmed && (
                <Button size="sm" variant="ghost" disabled={reopenDifference.isPending} onClick={() => reopenDifference.mutate(rec.acceptanceKey)}>
                  Reopen
                </Button>
              )}
            </div>
          ) : null}
        </CardContent>
      </Card>
    );
  }

  function actions(item: LinkReviewItem) {
    const isBusy = busy === item.key;
    const reviewed = (
      <Button size="sm" variant="ghost" disabled={isBusy} onClick={() => markReviewed.mutate(item.key)}>
        Mark as reviewed
      </Button>
    );
    if (item.kind === "suggested") {
      const s = (suggestions as any[]).find((x) =>
        item.transactionIds.includes(x.plaidTx.id),
      );
      return (
        <>
          <Button
            size="sm"
            disabled={isBusy || !s}
            onClick={() =>
              run(item.key, () =>
                s.kind === "single"
                  ? linkPair.mutateAsync({ manualTxId: s.manualTx.id, plaidTxId: s.plaidTx.id, confidence: s.confidence })
                  : createGroup.mutateAsync({ transactionIds: item.transactionIds }),
              )
            }
          >
            Confirm link
          </Button>
          {s?.kind === "single" && (
            <Button size="sm" variant="outline" disabled={isBusy}
              onClick={() => run(item.key, () => ignore.mutateAsync({ manualTxId: s.manualTx.id, plaidTxId: s.plaidTx.id }))}>
              Not a match
            </Button>
          )}
        </>
      );
    }
    if (item.kind === "unlinked_deposit" || item.kind === "unconfirmed_income") {
      const self = txById.get(item.transactionIds[0]);
      const candidates = self ? manualLinkCandidates(self, transactions as any[]) : [];
      return (
        <>
          <Select value={pick[item.key]} onValueChange={(v) => setPick((p) => ({ ...p, [item.key]: v }))}>
            <SelectTrigger className="h-9 w-full sm:w-64">
              <SelectValue placeholder={candidates.length ? (item.kind === "unlinked_deposit" ? "Choose income entry" : "Choose deposit") : "Nothing nearby to link"} />
            </SelectTrigger>
            <SelectContent>
              {candidates.map((c) => (
                <SelectItem key={c.id} value={c.id}>
                  {c.transaction_date} · {c.vendor} · {money(Math.abs(Number(c.amount)))}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button size="sm" disabled={isBusy || !pick[item.key]}
            onClick={() => run(item.key, () => createGroup.mutateAsync({ transactionIds: [item.transactionIds[0], pick[item.key]] }))}>
            Link
          </Button>
          {reviewed}
        </>
      );
    }
    if (item.kind === "auto_linked") {
      return (
        <>
          <Button size="sm" variant="outline" disabled={isBusy}
            onClick={() => run(item.key, async () => { await releaseGroup(item.groupId, item.transactionIds); toast.success("Unlinked"); })}>
            Unlink
          </Button>
          <Button size="sm" variant="ghost" disabled={isBusy} onClick={() => markReviewed.mutate(item.key)}>
            Link is correct
          </Button>
        </>
      );
    }
    // merge_group
    return (
      <>
        <Button size="sm" disabled={isBusy}
          onClick={() => run(item.key, async () => {
            await releaseGroup(item.groupId, item.linkAllIds ?? []);
            await createGroup.mutateAsync({ transactionIds: item.linkAllIds ?? [] });
          })}>
          Link all deposits to this entry
        </Button>
        {reviewed}
      </>
    );
  }

  const loading = txLoading || ieLoading;
  const proposed = (mergeLineageFindings ?? []).filter((f) => f.status === "proposed_pending_confirmation" && f.proposedMapping);


  return (
    <div className="mx-auto max-w-4xl space-y-6 p-4 md:p-6">
      <div>
        <h1 className="text-2xl font-bold text-foreground">Link Review</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Income entries and bank deposits whose links are missing or uncertain. Each fix only changes the records shown on that card.
        </p>
      </div>
      {proposed.length > 0 && (
        <div className="space-y-3">
          <p className="text-sm font-medium text-foreground">Confirm before counting gross pay ({proposed.length})</p>
          {proposed.map((f) => {
            const m = f.proposedMapping!;
            const entry = (incomeEntries as any[]).find((e) => e.id === m.strandedEntryId);
            return (
              <Card key={m.confirmationKey}>
                <CardContent className="space-y-3 p-4">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <Badge variant="secondary">Needs your confirmation</Badge>
                      <p className="mt-2 break-words font-medium text-foreground">{entry?.company ?? "Income"} — {entry?.income_date ?? ""}</p>
                    </div>
                    <p className="font-semibold tabular-nums text-foreground">{money(m.gross)}</p>
                  </div>
                  <p className="rounded-md bg-muted p-3 text-sm text-muted-foreground">
                    Counted now: the {money(m.survivorDeposit)} bank deposit, with no deductions. Your gross-pay entry
                    ({money(m.gross)}, Net Received saved as {money(m.savedNetReceived)}) is not counted.
                    If you confirm they are the same payment, taxes will count {money(m.gross)} once with that entry's
                    deductions{m.mirrorEntryId ? ", and the imported copy of the deposit is no longer counted" : ""}.
                    Your records stay as they are.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" disabled={markReviewed.isPending} onClick={() => markReviewed.mutate(m.confirmationKey)}>
                      Yes, same payment
                    </Button>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
      {openFindings.length > 0 && (
        <div className="space-y-3">
          <p className="text-sm font-medium text-foreground">Payment conflicts to resolve ({openFindings.length})</p>
          {openFindings.map(findingCard)}
        </div>
      )}
      {resolvedConflicts.length > 0 && (
        <div className="space-y-3">
          <p className="text-sm font-medium text-foreground">Payments you confirmed ({resolvedConflicts.length})</p>
          {resolvedConflicts.map(([groupId, r]) => (
            <Card key={groupId} data-testid="finding-resolved_conflict">
              <CardContent className="space-y-3 p-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <Badge variant="secondary">Confirmed payment</Badge>
                    <p className="mt-2 break-words font-medium text-foreground">{r.title}</p>
                    <p className="text-xs text-muted-foreground">{r.date ?? "No date"}</p>
                  </div>
                  <p className="font-semibold tabular-nums text-foreground">{money(r.countedNow)}</p>
                </div>
                <p className="break-words rounded-md bg-muted p-3 text-sm text-muted-foreground">
                  Counted once at {money(r.countedNow)} gross, as you confirmed{r.resolution?.confirmedAt ? ` on ${r.resolution.confirmedAt.slice(0, 10)}` : ""}.
                  {" "}{r.deposits.length} linked deposit{r.deposits.length === 1 ? "" : "s"} totaling {money(r.depositsTotal)}.
                  {r.details.employeeRetirement + r.details.employerRetirement > 0 ? ` Retirement of ${money(r.details.employeeRetirement + r.details.employerRetirement)}: ${RETIREMENT_OUTCOME_LABEL[r.resolution!.retirement].toLowerCase()}.` : ""}
                  {r.resolution?.explanation ? ` Note: ${r.resolution.explanation}` : ""} Your saved records are unchanged.
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="outline" onClick={() => setConflictGroupId(groupId)}>Review payment</Button>
                  <Button size="sm" variant="ghost" disabled={undoResolution.isPending} onClick={() => undoResolution.mutate(groupId)}>Undo</Button>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
      <PaymentConflictReviewDialog groupId={conflictGroupId} onClose={() => setConflictGroupId(null)} />
      <ReviewPaymentDialog
        open={!!differenceRecord}
        onOpenChange={(o) => { if (!o) setDifferenceKey(null); }}
        review={differenceRecord ? reviewOfRecord(differenceRecord, { gross: grossOf(differenceRecord), entry: entryByCanonical.get(differenceRecord.canonicalId), acceptance: differenceAcceptances?.get(differenceRecord.acceptanceKey) }) : null}
        pending={acceptDifference.isPending || reopenDifference.isPending || unlinkBusinessDeposit.isPending || unlinkPersonalDeposit.isPending}
        onConfirmDifference={({ reason, explanation }) => {
          if (!differenceRecord) return;
          const rec = differenceRecord.reconciliation;
          acceptDifference.mutate(
            { key: differenceRecord.acceptanceKey, acceptance: { ...buildAcceptance(fromCents(rec.expectedCents), rec.deposits), reason, ...(explanation.trim() ? { explanation: explanation.trim() } : {}) } },
            { onSuccess: () => setDifferenceKey(null) },
          );
        }}
        onReopenDifference={() => differenceRecord && reopenDifference.mutate(differenceRecord.acceptanceKey)}
        onUnlinkDeposit={differenceRecord?.groupId ? (itemId) => {
          const args = { itemId, groupId: differenceRecord.groupId! };
          (differenceRecord.kind === "business" ? unlinkBusinessDeposit : unlinkPersonalDeposit).mutate(args, { onSuccess: refresh });
        } : undefined}
        onAddDeposit={() => navigate(differenceRecord?.kind === "personal" ? "/personal-income" : "/business-activity")}
        onEditDetails={() => navigate(differenceRecord?.kind === "personal" ? "/personal-income" : "/business-activity")}
      />
      {checkIssues.length > 0 && (
        <div className="space-y-3">
          <p className="text-sm font-medium text-foreground">Link checks that may affect your taxes ({checkIssues.length})</p>
          {checkIssues.map((i) => (
            <Card key={i.key}>
              <CardContent className="space-y-2 p-4">
                <Badge variant="destructive">{LINK_ISSUE_LABEL[i.kind]}</Badge>
                <p className="text-sm text-foreground">{i.message}</p>
                <p className="text-xs text-muted-foreground">Fix it by linking or unlinking the records involved below or in Business Activity. Nothing changes until you do.</p>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
      {loading ? (
        <p className="text-sm text-muted-foreground">Loading…</p>
      ) : items.length === 0 && (proposed.length > 0 || checkIssues.length > 0 || openFindings.length > 0) ? null : items.length === 0 ? (
        <Card><CardContent className="p-6 text-sm text-muted-foreground">Nothing to review. All income entries and deposits are linked or reviewed.</CardContent></Card>
      ) : (
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">{items.length} item{items.length === 1 ? "" : "s"} to review</p>
          {items.map((item) => (
            <Card key={item.key}>
              <CardContent className="space-y-3 p-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant="secondary">{KIND_LABEL[item.kind]}</Badge>
                      {item.confidenceLabel && <Badge variant="outline">{item.confidenceLabel}</Badge>}
                    </div>
                    <p className="mt-2 break-words font-medium text-foreground">{item.title}</p>
                    <p className="text-xs text-muted-foreground">{item.date ?? "No date"}</p>
                  </div>
                  <p className="font-semibold tabular-nums text-foreground">{money(item.amount)}</p>
                </div>
                <p className="rounded-md bg-muted p-3 text-sm text-muted-foreground">{item.howCounted}</p>
                <div className="flex flex-wrap items-center gap-2">{actions(item)}</div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
      {confirmedDifferences.length > 0 && (
        <div className="space-y-3">
          <p className="text-sm font-medium text-foreground">Differences you confirmed ({confirmedDifferences.length})</p>
          {confirmedDifferences.map(findingCard)}
        </div>
      )}
    </div>
  );
}
