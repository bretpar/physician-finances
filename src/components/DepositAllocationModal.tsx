import { useEffect, useMemo, useState } from "react";
import { Split } from "lucide-react";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { usePersonalIncomeEntries, type PersonalIncomeEntry } from "@/hooks/usePersonalIncome";
import {
  isImportedCashIncomeRow, useConfirmDepositAllocation, useIncomeMatchGroups, useUnlinkIncomeMatchGroupItem,
  type DepositAllocationInput,
} from "@/hooks/useIncomeMatching";
import { assertPlannerOccurrenceOpen, buildPlannedPersonalEntryFields } from "@/hooks/useProjectedIncome";
import { usePlannerAllocationCandidates, type PlannedAllocationCandidate } from "@/hooks/useDepositAllocation";
import { expectedNetFromRecord, fromCents, toCents } from "@/lib/depositReconciliation";
import { checkAllocation, parseDollarsToCents, suggestAllocation } from "@/lib/depositAllocation";
import type { DepositAllocationSummary } from "@/hooks/useDepositReconciliation";
import { formatDateShort } from "@/lib/localDate";
import { useCompanies } from "@/contexts/CompanyContext";
import { cashTreatmentResolver } from "@/lib/paymentCashTreatment";

const usd = (n: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(n);
const signed = (cents: number) => `${cents > 0 ? "+" : cents < 0 ? "−" : ""}${usd(fromCents(Math.abs(cents)))}`;
const DAY = 86400000;
const WINDOW_DAYS = 21;

interface Line {
  key: string;
  kind: "recorded" | "planned";
  entryId?: string;
  planned?: PlannedAllocationCandidate;
  label: string;
  date: string;
  isBonus: boolean;
  /** Gross on the saved record, or the Planner's estimated gross. */
  gross: number;
  /** Saved record has been reviewed (its payroll figures are user-confirmed). */
  grossConfirmed: boolean;
  expectedCents: number;
  /** Expected net when this share was first confirmed (kept for comparison). */
  originalExpectedCents: number | null;
  netKnown: boolean;
}

/**
 * One bank deposit covering several paychecks: pick the paychecks (recorded
 * or still planned), enter each one's actual net share and confirm.
 *
 * The deposit is NET cash. Nothing here changes gross pay, withholding,
 * deductions, retirement or tax reserves on any paycheck.
 */
export function DepositAllocationModal({ deposit, open, onOpenChange }: {
  deposit: PersonalIncomeEntry | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { data: allEntries = [] } = usePersonalIncomeEntries();
  const { companies } = useCompanies();
  const treatmentOf = useMemo(() => cashTreatmentResolver(companies as any), [companies]);
  const { data: groups } = useIncomeMatchGroups();
  const depositYear = deposit ? Number(String(deposit.income_date).slice(0, 4)) : null;
  const { candidates: planned, buildConvertInput } = usePlannerAllocationCandidates(open ? depositYear : null);
  const confirmAllocation = useConfirmDepositAllocation();
  const unlink = useUnlinkIncomeMatchGroupItem();
  const [selected, setSelected] = useState<string[]>([]);
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [touched, setTouched] = useState<Set<string>>(new Set());
  const [netConfirmed, setNetConfirmed] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);

  const depositCents = deposit
    ? toCents(Math.abs(Number((deposit as any).deposited_amount) || Number(deposit.gross_amount) || Number((deposit as any).paycheck_amount) || 0))
    : 0;

  // The deposit's current group and the paychecks it already pays.
  const current = useMemo(() => {
    if (!deposit || !groups) return null;
    for (const [groupId, items] of groups.entries()) {
      const it = items.find((x) => x.entry.id === deposit.id);
      if (it) return { groupId, claims: it.claims || [], items };
    }
    return null;
  }, [deposit, groups]);

  const lines = useMemo<Line[]>(() => {
    if (!deposit) return [];
    const dTime = new Date(deposit.income_date).getTime();
    const near = (date: string) => Math.abs(new Date(date).getTime() - dTime) / DAY <= WINDOW_DAYS;
    const claimBy = new Map((current?.claims || []).map((c) => [c.canonicalId, c]));
    const recordedPool = new Map<string, PersonalIncomeEntry>();
    for (const e of allEntries as PersonalIncomeEntry[]) recordedPool.set(e.id, e);
    for (const it of current?.items || []) recordedPool.set(it.entry.id, it.entry);
    const out: Line[] = [];
    for (const e of recordedPool.values()) {
      const a: any = e;
      if (e.id === deposit.id || isImportedCashIncomeRow(e) || a.status === "merged") continue;
      if (String(a.origin_type || "") === "ytd_catchup" || a.linked_ytd_catchup_id) continue;
      if ((Number(e.gross_amount) || 0) <= 0) continue;
      if (!claimBy.has(e.id) && !near(e.income_date)) continue;
      const claim = claimBy.get(e.id);
      const isBonus = /bonus/i.test(`${e.name || ""} ${e.notes || ""} ${a.ui_income_subtype || ""}`);
      out.push({
        key: `recorded:${e.id}`,
        kind: "recorded",
        entryId: e.id,
        label: e.name || e.company || "Paycheck",
        date: e.income_date,
        isBonus,
        gross: Number(e.gross_amount) || 0,
        grossConfirmed: !!a.reviewed_at,
        expectedCents: toCents(expectedNetFromRecord(a, { treatment: treatmentOf(a) })),
        originalExpectedCents: claim?.expectedAtAllocation != null ? toCents(claim.expectedAtAllocation) : null,
        netKnown: !a.needs_review || !!a.reviewed_at,
      });
    }
    for (const p of planned) {
      if (!near(p.date)) continue;
      // A planned paycheck that already points at another recorded entry is
      // resolved in the Planner, never recorded a second time here.
      if (p.occurrence.matchStatus === "suggested" && p.occurrence.suggestedIncomeId !== deposit.id) continue;
      out.push({
        key: p.key,
        kind: "planned",
        planned: p,
        label: p.label,
        date: p.date,
        isBonus: p.isBonus,
        gross: p.estimatedGross,
        grossConfirmed: false,
        expectedCents: toCents(p.expectedNet),
        originalExpectedCents: null,
        netKnown: false,
      });
    }
    return out.sort((x, y) => Math.abs(new Date(x.date).getTime() - dTime) - Math.abs(new Date(y.date).getTime() - dTime));
  }, [deposit, allEntries, planned, current, treatmentOf]);

  // Opening: start from the saved allocation, if there is one.
  useEffect(() => {
    if (!open || !deposit) return;
    const claims = current?.claims || [];
    setSelected(claims.map((c) => `recorded:${c.canonicalId}`));
    setAmounts(Object.fromEntries(
      claims.map((c) => [`recorded:${c.canonicalId}`, c.allocated != null ? fromCents(toCents(c.allocated)).toFixed(2) : ""]),
    ));
    setTouched(new Set(claims.filter((c) => c.allocated != null).map((c) => `recorded:${c.canonicalId}`)));
    setNetConfirmed(new Set());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, deposit?.id, current?.groupId]);

  const lineByKey = useMemo(() => new Map(lines.map((l) => [l.key, l])), [lines]);
  const selectedLines = selected.map((k) => lineByKey.get(k)).filter(Boolean) as Line[];
  const isKnown = (l: Line) => l.kind === "recorded" && (l.netKnown || netConfirmed.has(l.key));
  const isVariable = (l: Line) => l.kind === "planned" || (l.isBonus && !isKnown(l));

  // Amounts the user has not typed follow the suggestion.
  const suggestion = useMemo(() => {
    const fixedCents = selectedLines
      .filter((l) => touched.has(l.key))
      .reduce((s, l) => s + Math.max(0, parseDollarsToCents(amounts[l.key] ?? "") || 0), 0);
    const open_ = selectedLines.filter((l) => !touched.has(l.key));
    const typedAllKnown = selectedLines.filter((l) => touched.has(l.key)).every((l) => !isVariable(l) ? isKnown(l) : true);
    return suggestAllocation(
      Math.max(0, depositCents - fixedCents),
      open_.map((l) => ({
        key: l.key,
        expectedCents: l.expectedCents,
        netKnown: isKnown(l) && typedAllKnown,
        variable: isVariable(l),
      })),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, touched, amounts, netConfirmed, lines, depositCents]);

  const centsOf = (l: Line): number =>
    touched.has(l.key) ? parseDollarsToCents(amounts[l.key] ?? "") : suggestion.cents[l.key] ?? 0;
  const valueOf = (l: Line): string =>
    touched.has(l.key) ? amounts[l.key] ?? "" : fromCents(suggestion.cents[l.key] ?? 0).toFixed(2);

  const check = checkAllocation(depositCents, selectedLines.map(centsOf));
  const hasSaved = (current?.claims || []).some((c) => c.allocated != null);

  const toggle = (key: string) => {
    setSelected((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));
    setTouched((prev) => { const n = new Set(prev); n.delete(key); return n; });
  };
  const setAmount = (key: string, v: string) => {
    setAmounts((prev) => ({ ...prev, [key]: v }));
    setTouched((prev) => new Set(prev).add(key));
  };
  const addRemaining = (l: Line) => {
    const next = Math.max(0, centsOf(l) || 0) + check.unallocatedCents;
    setAmount(l.key, fromCents(next).toFixed(2));
  };

  const close = (next: boolean) => { if (!saving) onOpenChange(next); };

  const handleConfirm = async () => {
    if (!deposit || check.errors.length > 0) return;
    setSaving(true);
    try {
      // Nothing is written here. Planned paychecks are only described; the
      // single allocation step records them and saves every share together.
      const allocations: DepositAllocationInput[] = [];
      for (const l of selectedLines) {
        if (l.kind === "planned" && l.planned) {
          const input = buildConvertInput(l.planned.occurrence);
          await assertPlannerOccurrenceOpen({ sourceId: input.sourceId, label: input.label, occurrenceDate: input.occurrenceDate });
          const entry = buildPlannedPersonalEntryFields(input);
          allocations.push({
            cents: centsOf(l),
            expectedNet: Number((entry as any).deposited_amount) || fromCents(l.expectedCents),
            planned: {
              streamId: input.streamId,
              bonusEventId: input.bonusEventId ?? null,
              occurrenceDate: input.occurrenceDate,
              entry,
            },
          });
        } else if (l.entryId) {
          allocations.push({ entryId: l.entryId, cents: centsOf(l), expectedNet: fromCents(l.expectedCents) });
        }
      }
      // The allocation reports its own result; the window closes only once it is saved.
      await confirmAllocation.mutateAsync({ depositEntryId: deposit.id, allocations }).then(
        () => onOpenChange(false),
        () => undefined,
      );
    } catch (e: any) {
      // Checks before the allocation step (e.g. a company closure period).
      toast.error(e?.message || "Could not save the allocation");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto" data-testid="deposit-allocation-modal">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><Split className="h-5 w-5" /> Combined payment</DialogTitle>
          <DialogDescription>
            Split one bank deposit across the paychecks it paid. A deposit is net pay: it never changes gross pay, withholding or deductions.
          </DialogDescription>
        </DialogHeader>

        {deposit && (
          <div className="rounded-lg border border-border bg-muted/30 px-3 py-2 text-sm">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Actual bank deposit</p>
                <p className="truncate text-foreground">{deposit.name || deposit.company || "Bank deposit"} · {formatDateShort(deposit.income_date)}</p>
              </div>
              <p className="shrink-0 text-base font-semibold tabular-nums">{usd(fromCents(depositCents))}</p>
            </div>
          </div>
        )}

        {lines.length === 0 ? (
          <p className="py-8 text-center text-sm text-muted-foreground">
            No recorded or planned paychecks within {WINDOW_DAYS} days of this deposit.
          </p>
        ) : (
          <ul className="space-y-2">
            {lines.map((l) => {
              const on = selected.includes(l.key);
              const cents = on ? centsOf(l) : 0;
              const diff = on && Number.isFinite(cents) ? cents - l.expectedCents : 0;
              return (
                <li key={l.key} className={cn("rounded-lg border p-3", on ? "border-primary/40 bg-primary/5" : "border-border")}>
                  <label className="flex cursor-pointer items-start gap-2.5">
                    <Checkbox checked={on} onCheckedChange={() => toggle(l.key)} className="mt-0.5" />
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                        <span className="truncate text-sm font-medium text-foreground">{l.label}</span>
                        <span className="text-xs text-muted-foreground">{formatDateShort(l.date)}</span>
                        <span className={cn(
                          "rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide",
                          l.kind === "planned" ? "bg-warning/15 text-warning" : "bg-muted text-muted-foreground",
                        )}>
                          {l.kind === "planned" ? (l.isBonus ? "Planned bonus · not recorded" : "Planned · not recorded") : "Recorded paycheck"}
                        </span>
                      </span>
                      <span className="mt-1 flex flex-wrap gap-x-4 gap-y-0.5 text-xs text-muted-foreground">
                        <span>
                          {l.kind === "planned" ? "Estimated gross" : l.grossConfirmed ? "Confirmed payroll gross" : "Gross on record"}:{" "}
                          <span className="tabular-nums text-foreground">{usd(l.gross)}</span>
                        </span>
                        <span>
                          Expected bank deposit: <span className="tabular-nums text-foreground">{usd(fromCents(l.expectedCents))}</span>
                        </span>
                        {l.originalExpectedCents != null && l.originalExpectedCents !== l.expectedCents && (
                          <span>
                            Original estimate: <span className="tabular-nums text-foreground">{usd(fromCents(l.originalExpectedCents))}</span>
                          </span>
                        )}
                      </span>
                    </span>
                  </label>

                  {on && (
                    <div className="mt-2.5 space-y-2 pl-6">
                      <div className="flex flex-wrap items-end gap-3">
                        <div>
                          <p className="mb-1 text-[11px] font-medium text-muted-foreground">Actual net from this deposit</p>
                          <Input
                            inputMode="decimal"
                            value={valueOf(l)}
                            onChange={(ev) => setAmount(l.key, ev.target.value)}
                            className="h-8 w-36 tabular-nums"
                            aria-label={`Actual net for ${l.label}`}
                          />
                        </div>
                        <div className="pb-1.5 text-xs">
                          <span className="text-muted-foreground">Difference from expected: </span>
                          <span className={cn("tabular-nums font-medium", diff === 0 ? "text-success" : "text-foreground")}>
                            {diff === 0 ? "None" : signed(diff)}
                          </span>
                        </div>
                        {check.unallocatedCents > 0 && (
                          <Button size="sm" variant="outline" className="h-8 text-xs" onClick={() => addRemaining(l)}>
                            Add remaining {usd(fromCents(check.unallocatedCents))}
                          </Button>
                        )}
                      </div>
                      {l.kind === "recorded" && !l.netKnown && (
                        <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
                          <Checkbox
                            checked={netConfirmed.has(l.key)}
                            onCheckedChange={(v) =>
                              setNetConfirmed((prev) => { const n = new Set(prev); if (v) n.add(l.key); else n.delete(l.key); return n; })
                            }
                          />
                          The net pay on this paycheck ({usd(fromCents(l.expectedCents))}) is correct
                        </label>
                      )}
                      {suggestion.residualKey === l.key && (
                        <p className="text-xs text-muted-foreground">
                          Suggested from what is left of the deposit after the other paychecks. Check it against the pay statement.
                        </p>
                      )}
                      {diff !== 0 && (
                        <p className="text-xs text-muted-foreground">
                          {l.kind === "planned"
                            ? "It will be recorded with the Planner's estimated gross and withholding as unconfirmed payroll — the net deposit is not treated as gross income."
                            : "Gross pay and withholding stay as saved. This paycheck will be flagged so you can check its payroll breakdown."}
                        </p>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        <dl className="space-y-1 rounded-lg border border-border p-3 text-sm">
          <div className="flex justify-between"><dt className="text-muted-foreground">Actual bank deposit</dt><dd className="tabular-nums font-medium">{usd(fromCents(depositCents))}</dd></div>
          <div className="flex justify-between"><dt className="text-muted-foreground">Allocated</dt><dd className="tabular-nums font-medium">{usd(fromCents(check.allocatedCents))}</dd></div>
          <div className="flex justify-between">
            <dt className="text-muted-foreground">{check.unallocatedCents < 0 ? "Over-allocated" : "Remaining unallocated"}</dt>
            <dd className={cn("tabular-nums font-semibold", check.unallocatedCents < 0 ? "text-destructive" : check.unallocatedCents > 0 ? "text-warning" : "text-success")}>
              {usd(fromCents(Math.abs(check.unallocatedCents)))}
            </dd>
          </div>
          {selectedLines.length > 0 && check.errors.map((err) => (
            <p key={err} className="pt-1 text-xs text-destructive">{err}</p>
          ))}
          {check.errors.length === 0 && check.unallocatedCents > 0 && (
            <p className="pt-1 text-xs text-muted-foreground">The remaining balance stays open for review until you allocate it.</p>
          )}
        </dl>

        <DialogFooter className="gap-2 sm:justify-between">
          <div>
            {hasSaved && current && deposit && (
              <Button
                variant="ghost"
                className="text-destructive"
                disabled={saving || unlink.isPending}
                onClick={() => unlink.mutate({ itemId: deposit.id, groupId: current.groupId }, { onSuccess: () => onOpenChange(false) })}
              >
                Remove allocation
              </Button>
            )}
          </div>
          <div className="flex flex-col-reverse gap-2 sm:flex-row">
            <Button variant="ghost" disabled={saving} onClick={() => close(false)}>Cancel</Button>
            <Button disabled={saving || selectedLines.length === 0 || check.errors.length > 0} onClick={handleConfirm}>
              {saving ? "Saving…" : check.unallocatedCents > 0 ? "Confirm and keep open" : "Confirm allocation"}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Compact Income-page notice: combined deposits with part of the cash still unallocated. */
export function OpenAllocationAlert({ allocations, onOpen, className }: {
  allocations: DepositAllocationSummary[];
  onOpen: (a: DepositAllocationSummary) => void;
  className?: string;
}) {
  const open = allocations.filter((a) => a.unallocatedCents > 0);
  if (open.length === 0) return null;
  return (
    <div className={cn("rounded-md border border-warning/40 bg-warning/5 px-3 py-2 space-y-1", className)} role="status" data-testid="open-allocation-alert">
      {open.map((a) => (
        <div key={a.depositEntry.id} className="flex items-center justify-between gap-3">
          <p className="min-w-0 text-xs text-foreground">
            <span className="font-semibold">{usd(fromCents(a.unallocatedCents))} of a combined deposit isn&apos;t allocated</span>
            <span className="text-muted-foreground"> · {a.depositEntry.name || "Bank deposit"} · {formatDateShort(a.depositEntry.income_date)}</span>
          </p>
          <Button size="sm" variant="outline" className="h-7 shrink-0 text-xs" onClick={() => onOpen(a)}>Review</Button>
        </div>
      ))}
    </div>
  );
}
