import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  DIAGNOSTIC_KIND_LABEL, runDepositReconciliationDiagnostic, type DiagnosticKind,
} from "@/lib/depositReconciliationDiagnostic";

async function selectAll(table: string, columns: string): Promise<any[]> {
  const rows: any[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await (supabase as any).from(table).select(columns).range(from, from + 999);
    if (error) throw error;
    rows.push(...(data || []));
    if (!data || data.length < 1000) break;
  }
  return rows;
}

/**
 * Developer-only dry run for multi-deposit reconciliation. Reads the signed-in
 * account's own records and lists what looks wrong and what a repair would
 * change. It has no write path: nothing is repaired or reclassified here.
 */
export default function DepositReconciliationDiagnostic() {
  const { data, isLoading, error } = useQuery({
    queryKey: ["deposit-reconciliation-diagnostic"],
    queryFn: async () => {
      const [transactions, transactionLinks, incomeEntries, incomeEntryLinks, plannerConversions, plaidTransactions] = await Promise.all([
        selectAll("transactions", "id, user_id, organization_id, vendor, amount, transaction_date, transaction_type, source_type, status, excluded_from_reports, linked_group_id, linked_plaid_amount, plaid_transaction_ref"),
        selectAll("transaction_links", "id, user_id, organization_id, linked_group_id, manual_transaction_id, plaid_transaction_record_id, status"),
        selectAll("income_entries", "id, user_id, organization_id, name, company, income_date, status, origin_type, origin_planner_conversion_id, needs_review, reviewed_at, gross_amount, paycheck_amount, deposited_amount, taxes_withheld, federal_withholding, state_withholding, ss_withholding, medicare_withholding, pre_tax_deductions, retirement_401k, hsa_contribution, healthcare_deduction, include_in_tax_estimate, linked_transaction_id"),
        selectAll("income_entry_links", "id, user_id, organization_id, linked_group_id, canonical_entry_id, merged_entry_id, status, allocated_amount, allocation_expected_net"),
        selectAll("planner_conversions", "id, occurrence_date, stream_id, bonus_event_id, ledger_bucket, income_entry_id, transaction_id, status"),
        selectAll("plaid_transactions", "id, plaid_transaction_id, plaid_account_id, date, amount, name, pending, dedupe_fingerprint"),
      ]);
      return { transactions, transactionLinks, incomeEntries, incomeEntryLinks, plannerConversions, plaidTransactions };
    },
  });
  const findings = useMemo(() => (data ? runDepositReconciliationDiagnostic(data) : []), [data]);
  const counts = useMemo(() => {
    const m = new Map<DiagnosticKind, number>();
    for (const f of findings) m.set(f.kind, (m.get(f.kind) || 0) + 1);
    return m;
  }, [findings]);

  return (
    <Card data-testid="deposit-reconciliation-diagnostic">
      <CardHeader>
        <CardTitle className="text-sm">Deposit reconciliation integrity — dry run</CardTitle>
        <CardDescription>
          Read-only. Lists this account&apos;s affected records and what a repair would change. Nothing is modified or reclassified.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 overflow-auto">
        {isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
        {error && <p className="text-sm text-destructive">Could not load the records for this check.</p>}
        {data && (
          <div className="flex flex-wrap gap-2">
            {(Object.keys(DIAGNOSTIC_KIND_LABEL) as DiagnosticKind[]).map((k) => (
              <Badge key={k} variant={counts.get(k) ? "destructive" : "outline"}>
                {DIAGNOSTIC_KIND_LABEL[k]}: {counts.get(k) || 0}
              </Badge>
            ))}
          </div>
        )}
        {data && findings.length === 0 && <p className="text-sm text-muted-foreground">No affected records found.</p>}
        {findings.length > 0 && (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Issue</TableHead>
                <TableHead>Route</TableHead>
                <TableHead>Record</TableHead>
                <TableHead>Finding</TableHead>
                <TableHead>Proposed repair (not applied)</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {findings.map((f, i) => (
                <TableRow key={`${f.kind}:${f.recordId}:${i}`}>
                  <TableCell className="text-xs">{DIAGNOSTIC_KIND_LABEL[f.kind]}</TableCell>
                  <TableCell className="text-xs">{f.route}</TableCell>
                  <TableCell className="text-xs">
                    {f.label}
                    <div className="font-mono text-[10px] text-muted-foreground">{f.recordId}</div>
                  </TableCell>
                  <TableCell className="text-xs">{f.detail}</TableCell>
                  <TableCell className="text-xs">
                    {f.proposedRepair ?? <Badge variant="outline">Manual review</Badge>}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}
