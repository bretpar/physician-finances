// Daily cron-triggered conversion of planner paychecks → real ledger drafts.
//
// Iterates every user that has the auto_convert_future_income_to_ledger flag
// enabled and runs the same logic as the on-demand client fallback, server-side
// using the service role key. Idempotent: the planner_conversions unique
// constraints prevent double-conversion if cron fires more than once per day.
import { createClient } from "npm:@supabase/supabase-js@2";
import { resolveElectionRole } from "../_shared/companyYearElectionsCore.ts";
import { resolveOccurrence, ledgerFields, applyFsa, applyPayrollTax, healthcarePretax, recordedFicaWages, findLikelyRecordedMatch, recordNotes } from "./calc.ts";
import {
  nextRecurringPayDate, addRecurringMonths, buildPayrollEmployerIdentity, resolvePayrollTaxpayer,
  payrollAccumulatorKey, createPayrollConversionSequence, type PayrollTaxpayer,
} from "../_shared/payrollTaxCore.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-cron-secret",
};

interface Stream {
  id: string;
  user_id: string;
  organization_id: string | null;
  company: string;
  company_type: string;
  pay_frequency: string;
  custom_interval_days: number | null;
  start_date: string;
  end_date: string | null;
  paycheck_amount: number;
  taxes_withheld: number;
  retirement_401k: number;
  employer_retirement_contribution?: number;
  pre_tax_deductions: number;
  is_active: boolean;
  include_in_tax: boolean;
  source_id: string | null;
  ui_income_subtype: string | null;
  federal_withholding: number;
  state_withholding: number;
  ss_withholding: number;
  medicare_withholding: number;
  healthcare_deduction: number;
  hsa_contribution: number;
  additional_tax_reserve?: number;
}

interface Bonus {
  id: string;
  stream_id: string;
  user_id: string;
  organization_id: string | null;
  name: string;
  amount: number;
  taxes_withheld: number;
  frequency: string;
  scheduled_date: string;
}

interface Override {
  stream_id: string;
  override_date: string;
  action: string;
  paycheck_amount: number;
  taxes_withheld: number;
  retirement_401k: number;
  employer_retirement_contribution?: number;
  pre_tax_deductions: number;
  has_detailed_breakdown?: boolean;
  federal_withholding?: number;
  state_withholding?: number;
  ss_withholding?: number;
  medicare_withholding?: number;
  healthcare_deduction?: number;
  hsa_contribution?: number;
  additional_tax_reserve?: number;
  /** Optional moved date — must match the client's generateProjectedPaychecks
   * behavior so cron and client agree on which calendar date is converted. */
  new_date: string | null;
}

const BUSINESS_TYPES = new Set([
  "1099", "1099_schedule_c", "k1", "k1_partnership", "scorp_distribution",
]);

function isBusinessType(t: string): boolean {
  return BUSINESS_TYPES.has((t || "").toLowerCase().trim());
}

const ROLLOVER_LOOKBACK_DAYS = 31;
function addDays(d: Date, n: number) { const r = new Date(d); r.setDate(r.getDate() + n); return r; }
// One recurrence rule shared with the Income Planner (src/lib/paySchedule.ts):
// a Jan 31 monthly schedule pays Feb 28, then Mar 28.
const addMonths = addRecurringMonths;
function ymd(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
const nextDate = (cur: Date, freq: string, custom: number | null) => nextRecurringPayDate(cur, freq, custom);

interface OccurrenceRaw {
  date: string;
  amount: number;
  taxesWithheld: number;
  retirement401k: number;
  employerRetirement: number;
  preTaxDeductions: number;
  healthcareDeduction: number;
  hsaContribution: number;
  federalWithholding: number;
  stateWithholding: number;
  ssWithholding: number;
  medicareWithholding: number;
  additionalTaxReserve: number;
  hasDetailedBreakdown: boolean;
  stateSeparate: boolean;
  isModified?: boolean;
  type: "paycheck" | "bonus";
  streamId: string;
  bonusId: string | null;
  isSkipped: boolean;
}

// Mirrors resolveEmployerPaycheckReduction: field must be explicitly shown for
// a type that supports it AND the reduces-paycheck flag on (both default OFF).
const EMPLOYER_RET_TYPES = new Set(["1099_schedule_c", "k1_partnership", "scorp_w2", "w2"]);
function normalizeType(raw: string | null | undefined) {
  const v = (raw || "").toLowerCase().trim();
  if (!v) return "1099_schedule_c";
  if (v === "1099") return "1099_schedule_c";
  if (v === "w2" || v === "w2_user" || v === "w2_partner") return "w2";
  if (v === "k1") return "k1_partnership";
  return v;
}

function generateOccurrences(
  streams: Stream[],
  bonuses: Bonus[],
  overrides: Override[],
  todayStr: string,
): OccurrenceRaw[] {
  const overrideMap = new Map<string, Override>();
  for (const o of overrides) overrideMap.set(`${o.stream_id}:${o.override_date}`, o);
  const out: OccurrenceRaw[] = [];
  const today = new Date(todayStr + "T00:00:00");
  const yearStart = new Date(today.getFullYear() + "-01-01T00:00:00");
  const yearStartStr = ymd(yearStart);
  // Mirrors generateYearScopedProjectedPaychecks: an occurrence belongs to the
  // year of its FINAL date (after a date override) and is due on that date.
  // The scheduled-date window widens only as far as a moved occurrence needs.
  const movedFrom = new Map<string, { min: Date; max: Date }>();
  for (const o of overrides) {
    if (o.action !== "modify" || !o.new_date || o.new_date === o.override_date) continue;
    const d = new Date(o.override_date + "T00:00:00");
    if (Number.isNaN(d.getTime())) continue;
    const w = movedFrom.get(o.stream_id);
    if (!w) movedFrom.set(o.stream_id, { min: d, max: d });
    else { if (d < w.min) w.min = d; if (d > w.max) w.max = d; }
  }
  // Year rollover (mirrors rolloverScanStart in src/lib/plannerConversion.ts):
  // a late-December paycheck still unprocessed when the year changed stays
  // eligible for ROLLOVER_LOOKBACK_DAYS instead of being dropped on January 1.
  const lookbackStr = ymd(addDays(today, -ROLLOVER_LOOKBACK_DAYS));
  const scanStartStr = lookbackStr < yearStartStr ? lookbackStr : yearStartStr;
  const scanStart = new Date(scanStartStr + "T00:00:00");
  const due = (date: string) => date <= todayStr && date >= scanStartStr;

  for (const s of streams) {
    if (!s.is_active || !s.include_in_tax) continue;
    const start = new Date(s.start_date + "T00:00:00");
    const moved = movedFrom.get(s.id);
    const windowEnd = moved && moved.max > today ? moved.max : today;
    const end = s.end_date ? new Date(s.end_date + "T00:00:00") : windowEnd;

    if (s.pay_frequency === "single") {
      const dStr = ymd(start);
      const r = resolveOccurrence(s, overrideMap.get(`${s.id}:${dStr}`), dStr);
      if (r.date <= todayStr) out.push({ ...r, type: "paycheck", streamId: s.id, bonusId: null });
      continue;
    }

    let cur = start;
    const windowStart = moved && moved.min < scanStart ? moved.min : scanStart;
    const effectiveStart = start < windowStart ? windowStart : start;
    while (cur < effectiveStart) cur = nextDate(cur, s.pay_frequency, s.custom_interval_days);
    while (cur <= end && cur <= windowEnd) {
      const dStr = ymd(cur);
      const r = resolveOccurrence(s, overrideMap.get(`${s.id}:${dStr}`), dStr);
      if (due(r.date)) out.push({ ...r, type: "paycheck", streamId: s.id, bonusId: null });
      cur = nextDate(cur, s.pay_frequency, s.custom_interval_days);
    }
  }

  for (const b of bonuses) {
    const s = streams.find((x) => x.id === b.stream_id);
    if (!s?.is_active) continue;
    const base = new Date(b.scheduled_date + "T00:00:00");
    const dates: Date[] = [];
    if (b.frequency === "one-time" || b.frequency === "annual") {
      if (base <= today) dates.push(base);
    } else if (b.frequency === "quarterly") {
      let d = base;
      while (d <= today) { dates.push(d); d = addMonths(d, 3); }
    }
    for (const d of dates) {
      out.push({
        date: ymd(d), amount: b.amount, taxesWithheld: b.taxes_withheld,
        retirement401k: 0, employerRetirement: 0, preTaxDeductions: 0, healthcareDeduction: 0, hsaContribution: 0,
        federalWithholding: 0, stateWithholding: 0, ssWithholding: 0, medicareWithholding: 0,
        additionalTaxReserve: 0, hasDetailedBreakdown: false, stateSeparate: false,
        type: "bonus", streamId: b.stream_id, bonusId: b.id, isSkipped: false,
      });
    }
  }
  // Pay-date order, so each employer's year-to-date wages build up correctly.
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  // Authenticate via shared CRON secret. Without this, anyone could trigger
  // financial-data writes for every opted-in user.
  const cronSecret = Deno.env.get("CRON_SECRET");
  const provided =
    req.headers.get("x-cron-secret") ||
    (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!cronSecret || provided !== cronSecret) {
    return new Response(JSON.stringify({ error: "Unauthorized" }), {
      status: 401,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const url = Deno.env.get("SUPABASE_URL")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const admin = createClient(url, serviceKey);

  // Find every user with the toggle ON.
  const { data: optedIn, error: settingsErr } = await admin
    .from("tax_settings")
    .select("user_id, organization_id, timezone")
    .eq("auto_convert_future_income_to_ledger", true);
  if (settingsErr) {
    console.error("planner-convert-daily settings error", settingsErr);
    return new Response(JSON.stringify({ error: "Internal error" }), {
      status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  // Helper: compute YYYY-MM-DD for `now` in the given IANA timezone, with
  // safe fallback to America/Los_Angeles per product spec.
  const todayInTimezone = (tz: string | null | undefined): string => {
    const zone = tz || "America/Los_Angeles";
    try {
      return new Intl.DateTimeFormat("en-CA", {
        timeZone: zone,
        year: "numeric", month: "2-digit", day: "2-digit",
      }).format(new Date());
    } catch {
      return new Intl.DateTimeFormat("en-CA", {
        timeZone: "America/Los_Angeles",
        year: "numeric", month: "2-digit", day: "2-digit",
      }).format(new Date());
    }
  };

  const summary: Record<string, unknown>[] = [];

  for (const row of optedIn || []) {
    const userId = (row as any).user_id as string;
    const orgId = (row as any).organization_id as string | null;
    const userTimezone = (row as any).timezone as string | null;
    const today = todayInTimezone(userTimezone);
    const userStats = { user_id: userId, attempted: 0, converted: 0, duplicate_skipped: 0, exists: 0, errors: 0, awaiting_match_review: 0, waiting_on_earlier: 0 };

    // The service role bypasses RLS, so enforce the same feature entitlement
    // explicitly before performing any automatic ledger writes for this user.
    const { data: automationAllowed, error: entitlementError } = await admin.rpc("has_feature_access", {
      _user_id: userId,
      _feature_key: "forecastingAutomation",
    });
    if (entitlementError) {
      console.error("planner-convert-daily entitlement check failed", { userId, entitlementError });
      userStats.errors++;
      summary.push(userStats);
      continue;
    }
    if (!automationAllowed) {
      summary.push({ ...userStats, entitlement_skipped: 1 });
      continue;
    }

    const [streamsRes, bonusesRes, overridesRes] = await Promise.all([
      admin.from("projected_income_streams").select("*").eq("user_id", userId),
      admin.from("projected_bonus_events").select("*").eq("user_id", userId),
      admin.from("projected_income_overrides").select("*").eq("user_id", userId),
    ]);
    const streams = (streamsRes.data || []) as Stream[];
    const bonuses = (bonusesRes.data || []) as Bonus[];
    const overrides = (overridesRes.data || []) as Override[];
    const occurrences = generateOccurrences(streams, bonuses, overrides, today);

    // Company closure (same rule as src/lib/companyClosure.ts): an occurrence
    // dated in [closed_on, reopened_on) is never auto-converted, including by a
    // delayed run after reopening. Fail closed if closures can't be read.
    const coRes = await admin.from("companies").select("id, name, advanced_field_visibility, employee_role").eq("user_id", userId);
    const coIds = Array.from(new Set([
      ...((coRes.data || []) as any[]).map((c) => c.id),
      ...streams.map((st: any) => st.source_id).filter(Boolean),
    ]));
    const clRes = coIds.length
      ? await admin.from("company_closure_periods").select("company_id, closed_on, reopened_on").in("company_id", coIds)
      : { data: [], error: null };
    if (coRes.error || clRes.error) {
      console.error("planner-convert-daily closure load error", coRes.error || clRes.error);
      userStats.errors++;
      summary.push(userStats);
      continue;
    }
    const closureCompanies = (coRes.data || []) as Array<{ id: string; name: string | null }>;
    const closurePeriods = (clRes.data || []) as Array<{ company_id: string; closed_on: string; reopened_on: string | null }>;
    const isClosedOccurrence = (st: Stream, date: string): boolean => {
      if (closurePeriods.length === 0) return false;
      let cid: string | null = (st as any).source_id ?? null;
      if (!cid) {
        const n = String((st as any).company ?? "").trim().toLowerCase();
        const m = n ? closureCompanies.filter((c) => String(c.name ?? "").trim().toLowerCase() === n) : [];
        cid = m.length === 1 ? m[0].id : null;
      }
      if (!cid) return false;
      return closurePeriods.some((p) => p.company_id === cid && p.closed_on <= date && (p.reopened_on == null || date < p.reopened_on));
    };

    // Employer year-to-date for the shared payroll walk: recorded W-2 wages and
    // Social Security per employer, person and calendar year, advanced in
    // memory as this run records paychecks. One accumulator per employer and
    // person: every schedule of that person there shares it, and a spouse at
    // the same employer has their own (same rule as buildPlannerPayrollIdentity).
    const companyRows = (coRes.data || []) as Array<{ id: string; name: string | null; advanced_field_visibility: Record<string, unknown> | null; employee_role: string | null }>;
    const employerIdentity = buildPayrollEmployerIdentity([
      // Who works the job this year: an election approved for a later year does not apply yet.
      ...companyRows.map((c) => ({ id: c.id, name: c.name, role: resolveElectionRole(c.advanced_field_visibility, c.employee_role, Number(String(today).slice(0, 4))) })),
      ...streams.map((st) => ({ id: st.source_id, name: st.company })),
    ]);
    const plannedTaxpayers = new Map<string, Set<PayrollTaxpayer>>();
    for (const st of streams) {
      const id = employerIdentity.employerId(st.source_id, st.company);
      if (!plannedTaxpayers.has(id)) plannedTaxpayers.set(id, new Set());
      plannedTaxpayers.get(id)!.add(resolvePayrollTaxpayer(employerIdentity.role(id), st.ui_income_subtype));
    }
    const employerKeyForStream = (st: Stream): string => {
      const id = employerIdentity.employerId(st.source_id, st.company);
      return payrollAccumulatorKey(id, resolvePayrollTaxpayer(employerIdentity.role(id), st.ui_income_subtype));
    };
    const employerKeyForEntry = (r: { source_id?: string | null; company?: string | null; ui_income_subtype?: string | null; income_type?: string | null }): string => {
      const id = employerIdentity.employerId(r.source_id, r.company);
      const role = employerIdentity.role(id);
      const planned = plannedTaxpayers.get(id);
      const taxpayer: PayrollTaxpayer = role === "primary" || role === "spouse"
        ? role
        : planned && planned.size === 1 ? [...planned][0] : resolvePayrollTaxpayer(null, r.ui_income_subtype ?? r.income_type);
      return payrollAccumulatorKey(id, taxpayer);
    };
    const pretaxFor = (sourceId: string | null | undefined, companyType: string) =>
      healthcarePretax(companyType, companyRows.find((c) => c.id === sourceId)?.advanced_field_visibility);
    const W2_TYPES = ["w2", "w2_user", "w2_partner", "scorp_w2"];
    const ytdByYear = new Map<number, Map<string, { actualWages: number; actualSocialSecurityWithheld: number }> | null>();
    const employerYtd = async (year: number) => {
      if (ytdByYear.has(year)) return ytdByYear.get(year)!;
      const { data, error } = await admin.from("income_entries")
        .select("paycheck_amount, source_id, company, income_type, ui_income_subtype, notes, ss_withholding, pre_tax_deductions, fsa_health, fsa_dependent_care, fsa_limited_purpose, hsa_contribution, healthcare_deduction")
        .eq("user_id", userId).eq("source_bucket", "personal").eq("is_actual", true)
        .in("income_type", W2_TYPES)
        .gte("income_date", `${year}-01-01`).lte("income_date", `${year}-12-31`);
      if (error) {
        // Without year-to-date wages the saved amounts are kept (never guessed).
        console.error("planner-convert-daily year-to-date load error", error);
        ytdByYear.set(year, null);
        return null;
      }
      const map = new Map<string, { actualWages: number; actualSocialSecurityWithheld: number }>();
      for (const r of (data || []) as any[]) {
        const key = employerKeyForEntry(r);
        const b = map.get(key) ?? { actualWages: 0, actualSocialSecurityWithheld: 0 };
        b.actualWages += recordedFicaWages(r, pretaxFor(r.source_id ?? employerIdentity.employerId(r.source_id, r.company), r.income_type));
        b.actualSocialSecurityWithheld += Math.max(0, Number(r.ss_withholding) || 0);
        map.set(key, b);
      }
      ytdByYear.set(year, map);
      return map;
    };

    // Recorded rows the Planner compares against, so the job applies the
    // Planner's own likely-match review rule. Fail closed: without them a
    // paycheck that may already be recorded could be drafted a second time.
    const due = occurrences.filter((o) => !o.isSkipped);
    const matchFrom = due.length ? ymd(addDays(new Date(due[0].date + "T00:00:00"), -3)) : today;
    const matchTo = due.length ? ymd(addDays(new Date(due[due.length - 1].date + "T00:00:00"), 3)) : today;
    const [recordedIncomeRes, recordedTxRes, ownedRes] = due.length
      ? await Promise.all([
          admin.from("income_entries")
            .select("id, income_date, company, paycheck_amount, income_type, status, source_id, origin_planner_conversion_id, entry_kind, origin_type, linked_transaction_id, notes, gross_amount, deposited_amount, federal_withholding, state_withholding, ss_withholding, medicare_withholding, retirement_401k, pre_tax_deductions, healthcare_deduction, hsa_contribution")
            .eq("user_id", userId).eq("source_bucket", "personal")
            .gte("income_date", matchFrom).lte("income_date", matchTo),
          admin.from("transactions")
            .select("id, transaction_date, vendor, amount, source_id, status, transaction_type, excluded_from_reports, category")
            .eq("user_id", userId).eq("transaction_type", "income").eq("status", "active")
            .gte("transaction_date", matchFrom).lte("transaction_date", matchTo),
          admin.from("planner_conversions")
            .select("stream_id, bonus_event_id, occurrence_date, income_entry_id, transaction_id, status")
            .eq("user_id", userId).eq("status", "converted"),
        ])
      : [{ data: [], error: null }, { data: [], error: null }, { data: [], error: null }];
    if (recordedIncomeRes.error || recordedTxRes.error || ownedRes.error) {
      console.error("planner-convert-daily recorded-rows load error", recordedIncomeRes.error || recordedTxRes.error || ownedRes.error);
      userStats.errors++;
      summary.push(userStats);
      continue;
    }
    const recordedIncome = (recordedIncomeRes.data || []) as any[];
    const recordedBusiness = ((recordedTxRes.data || []) as any[])
      .filter((t) => t.excluded_from_reports !== true && (t.category || "") !== "Personal");
    // Ledger row → the occurrence that already owns it through a saved conversion.
    const rowOwners = new Map<string, string>();
    for (const c of (ownedRes.data || []) as any[]) {
      const key = c.bonus_event_id ? `bonus:${c.bonus_event_id}` : c.stream_id && c.occurrence_date ? `stream:${c.stream_id}:${c.occurrence_date}` : null;
      if (!key) continue;
      if (c.income_entry_id) rowOwners.set(c.income_entry_id, key);
      if (c.transaction_id) rowOwners.set(c.transaction_id, key);
    }
    const usedIncome = new Set<string>();
    const usedBusiness = new Set<string>();
    // Pay-date order per employer and person: a later W-2 paycheck waits while
    // an earlier one of the same employer, person and year is unresolved.
    const sequence = createPayrollConversionSequence();

    const streamById = new Map(streams.map((s) => [s.id, s] as const));
    for (const occ of occurrences) {
      if (occ.isSkipped) continue;
      const stream = streamById.get(occ.streamId);
      if (!stream) continue;
      if (isClosedOccurrence(stream, occ.date)) continue;
      userStats.attempted++;

      const incomeType = (stream.company_type || "w2").toLowerCase();
      const isBusiness = isBusinessType(incomeType);
      const bucket = isBusiness ? "business" : "personal";
      const likelyMatch = () => findLikelyRecordedMatch(
        { date: occ.date, amount: occ.amount, bonusId: occ.bonusId }, stream,
        bucket === "business" ? recordedBusiness : recordedIncome,
        { bucket, used: bucket === "business" ? usedBusiness : usedIncome, owners: rowOwners },
      );
      const sequenceKey = bucket === "personal" && W2_TYPES.includes(incomeType) ? employerKeyForStream(stream) : null;

      // Idempotency check
      const existsQ = occ.bonusId
        ? admin.from("planner_conversions").select("id, status").eq("bonus_event_id", occ.bonusId).maybeSingle()
        : admin.from("planner_conversions").select("id, status").eq("stream_id", stream.id).eq("occurrence_date", occ.date).maybeSingle();
      const { data: existing } = await existsQ;
      if (existing) {
        // Like the Planner, an occurrence that was not converted still claims its recorded row.
        if ((existing as any).status !== "converted") likelyMatch();
        userStats.exists++;
        continue;
      }

      // An earlier paycheck of this employer and person is unresolved: wait.
      if (sequence.mustWait(sequenceKey, occ.date)) { userStats.waiting_on_earlier++; continue; }

      // The Planner would show a likely recorded match for this paycheck:
      // leave it for review instead of drafting it a second time.
      if (likelyMatch()) {
        sequence.hold(sequenceKey, occ.date);
        userStats.awaiting_match_review++;
        continue;
      }

      // Duplicate protection
      const minDate = ymd(addDays(new Date(occ.date + "T00:00:00"), -3));
      const maxDate = ymd(addDays(new Date(occ.date + "T00:00:00"), 3));
      let dupeFound = false;
      if (bucket === "personal") {
        let q = admin
          .from("income_entries")
          .select("id, paycheck_amount, source_id, company")
          .eq("user_id", userId)
          .eq("source_bucket", "personal")
          .eq("is_actual", true)
          .gte("income_date", minDate)
          .lte("income_date", maxDate);
        if (stream.source_id) q = q.eq("source_id", stream.source_id);
        const { data: dupes } = await q;
        dupeFound = (dupes || []).some((r: any) =>
          (stream.source_id ? true : (r.company || "").toLowerCase() === (stream.company || "").toLowerCase()) &&
          Math.abs(Number(r.paycheck_amount) - occ.amount) <= 1
        );
      } else {
        let q = admin
          .from("transactions")
          .select("id, amount, source_id, vendor")
          .eq("user_id", userId)
          .eq("status", "active")
          .eq("transaction_type", "income")
          .gte("transaction_date", minDate)
          .lte("transaction_date", maxDate);
        if (stream.source_id) q = q.eq("source_id", stream.source_id);
        const { data: dupes } = await q;
        dupeFound = (dupes || []).some((r: any) =>
          (stream.source_id ? true : (r.vendor || "").toLowerCase() === (stream.company || "").toLowerCase()) &&
          Math.abs(Number(r.amount) - occ.amount) <= 1
        );
      }

      const { data: conv, error: convErr } = await admin
        .from("planner_conversions")
        .insert({
          user_id: userId,
          organization_id: stream.organization_id ?? orgId,
          stream_id: occ.bonusId ? null : stream.id,
          bonus_event_id: occ.bonusId,
          occurrence_date: occ.date,
          ledger_bucket: bucket,
          status: dupeFound ? "duplicate_skipped" : "converted",
          needs_review_reason: dupeFound
            ? "Possible duplicate of an existing ledger entry"
            : "Auto-converted from planner — please review actual amount and withholdings",
        })
        .select("id")
        .single();
      if (convErr) {
        if ((convErr as any).code === "23505") { userStats.exists++; continue; }
        sequence.hold(sequenceKey, occ.date);
        userStats.errors++; continue;
      }
      if (dupeFound) { userStats.duplicate_skipped++; continue; }

      const conversionId = (conv as any).id as string;

      // Company "employer retirement reduces my paycheck" — net cash only.
      let employerReduces = false;
      if (stream.source_id && (occ.employerRetirement || 0) > 0) {
        const { data: co } = await admin.from("companies")
          .select("company_type, advanced_field_visibility").eq("id", stream.source_id).maybeSingle();
        const v = ((co as any)?.advanced_field_visibility || {}) as Record<string, boolean>;
        employerReduces = !!(co as any)?.company_type
          && EMPLOYER_RET_TYPES.has(normalizeType((co as any).company_type))
          && v.employer_retirement_contribution === true
          && v.employer_retirement_reduces_paycheck === true;
      }
      const fsaEmployer = (coRes.data || []).find((c: any) => c.id === stream.source_id);
      const withFsa = applyFsa(occ, (fsaEmployer as any)?.advanced_field_visibility || {}, incomeType === "w2" || incomeType === "scorp_w2");
      // Shared payroll walk: Social Security stops at this employer's annual
      // wage base and the 0.9% Medicare starts above $200,000, counted from
      // the employer's recorded year-to-date wages.
      const isW2 = W2_TYPES.includes(incomeType);
      const occYear = Number(occ.date.slice(0, 4));
      const ytd = isW2 && bucket === "personal" ? await employerYtd(occYear) : null;
      const employerKey = employerKeyForStream(stream);
      const priced = ytd
        ? applyPayrollTax(withFsa, { w2: true, healthcarePretax: pretaxFor(stream.source_id, incomeType), baseline: ytd.get(employerKey) })
        : withFsa;
      const fields = ledgerFields(priced, employerReduces);

      if (bucket === "personal") {
        const { data: ie, error: ieErr } = await admin.from("income_entries").insert({
          user_id: userId,
          organization_id: stream.organization_id ?? orgId,
          name: stream.company,
          company: stream.company,
          source_id: stream.source_id,
          income_type: incomeType,
          ui_income_subtype: stream.ui_income_subtype ?? incomeType,
          income_date: occ.date,
          ...fields,
          source_bucket: "personal",
          tax_category: "ordinary",
          is_actual: true,
          include_in_tax_estimate: true,
          include_in_cash_flow: false,
          status: "received",
          notes: recordNotes(occ),
          origin_type: "planner_converted",
          origin_planner_conversion_id: conversionId,
          needs_review: true,
        }).select("id").single();
        if (ieErr) {
          await admin.from("planner_conversions").delete().eq("id", conversionId);
          sequence.hold(sequenceKey, occ.date);
          userStats.errors++; continue;
        }
        await admin.from("planner_conversions")
          .update({ income_entry_id: (ie as any).id })
          .eq("id", conversionId);
        if (ytd) {
          const b = ytd.get(employerKey) ?? { actualWages: 0, actualSocialSecurityWithheld: 0 };
          b.actualWages += Number((priced as any).ficaWages) || 0;
          b.actualSocialSecurityWithheld += Number(fields.ss_withholding) || 0;
          ytd.set(employerKey, b);
        }
      } else {
        const { data: tx, error: txErr } = await admin.from("transactions").insert({
          user_id: userId,
          organization_id: stream.organization_id ?? orgId,
          transaction_date: occ.date,
          vendor: stream.company,
          amount: occ.amount,
          account_source: "Planner",
          category: "Income",
          notes: recordNotes(occ),
          entity: stream.company || "Unassigned",
          company_type: incomeType,
          source_id: stream.source_id,
          transaction_type: "income",
          needs_review: true,
          status: "active",
          actual_withholding: occ.taxesWithheld,
          origin_type: "planner_converted",
          origin_planner_conversion_id: conversionId,
        }).select("id").single();
        if (txErr) {
          await admin.from("planner_conversions").delete().eq("id", conversionId);
          userStats.errors++; continue;
        }
        const txId = (tx as any).id as string;
        // Linked income-entry mirror (same shape as manual conversion) so
        // employee/employer retirement and owner deductions reach Business
        // Activity. Reuse an existing mirror for this transaction — never two.
        const mirror = {
          name: stream.company, company: stream.company, source_id: stream.source_id,
          income_type: incomeType, ui_income_subtype: stream.ui_income_subtype ?? incomeType,
          income_date: occ.date,
          ...fields,
          source_bucket: "business", tax_category: "ordinary", is_actual: true,
          include_in_tax_estimate: true, include_in_cash_flow: false, status: "received",
          linked_transaction_id: txId, origin_type: "planner_converted",
          origin_planner_conversion_id: conversionId,
        };
        const { data: existingIe } = await admin.from("income_entries")
          .select("id").eq("linked_transaction_id", txId).limit(1).maybeSingle();
        const { error: mErr } = existingIe
          ? await admin.from("income_entries").update(mirror).eq("id", (existingIe as any).id)
          : await admin.from("income_entries").insert({
              user_id: userId, organization_id: stream.organization_id ?? orgId, ...mirror,
              notes: recordNotes(occ),
            });
        if (mErr) console.warn("planner-convert-daily mirror upsert failed", mErr);
        await admin.from("planner_conversions")
          .update({ transaction_id: txId })
          .eq("id", conversionId);
      }
      userStats.converted++;
    }
    summary.push(userStats);
  }

  const totals = summary.reduce<{ users: number; attempted: number; converted: number; duplicate_skipped: number; exists: number; errors: number }>(
    (acc, s: any) => {
      acc.users += 1;
      acc.attempted += s.attempted || 0;
      acc.converted += s.converted || 0;
      acc.duplicate_skipped += s.duplicate_skipped || 0;
      acc.exists += s.exists || 0;
      acc.errors += s.errors || 0;
      return acc;
    },
    { users: 0, attempted: 0, converted: 0, duplicate_skipped: 0, exists: 0, errors: 0 },
  );
  console.log("planner-convert-daily totals", totals);

  return new Response(
    JSON.stringify({
      ok: true,
      ran_at: new Date().toISOString(),
      totals,
      per_user: summary,
    }),
    { headers: { ...corsHeaders, "Content-Type": "application/json" } },
  );
});
