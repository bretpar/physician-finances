/**
 * Tax Prep PDF export.
 *
 * Accountant/TurboTax-friendly multi-page export. NO independent tax
 * calculations live here — every value is computed upstream and passed
 * in via the shared `exportPayload` in Reports.tsx.
 */
import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";

const fmt = (n: number) =>
  new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  }).format(n || 0);

/**
 * Formats a rate that is ALREADY in percent units (the tax engine emits
 * percent: 0.75 means 0.75%, 16.19 means 16.19%). Units are explicit — the
 * magnitude of the number is never used to guess them.
 */
export const pct = (percent: number) => `${(Number(percent) || 0).toFixed(2)}%`;

const NA = "Not available";
const fmtOrNA = (n: number | null | undefined) => (n === null || n === undefined ? NA : fmt(n));

export const FILING_STATUS_LABEL: Record<string, string> = {
  single: "Single",
  married_filing_jointly: "Married Filing Jointly",
  married_filing_separately: "Married Filing Separately",
  head_of_household: "Head of Household",
};

// ──────────────────────────────────────────────────────────── Types ────
export interface IncomeSummaryRows {
  w2: number;
  income1099: number;
  k1: number;
  k1Active?: number;
  k1Passive?: number;
  investment: number;
  interest: number;
  dividend: number;
  /** Ordinary Personal Income losses (positive), subtracted from the total. */
  ordinaryLosses?: number;
  total: number;
}

export interface CategoryRow {
  label: string;
  /** Recorded expense amount. */
  amount: number;
  /** Established-deductible portion (defaults to the recorded amount). */
  deductible?: number;
  /** Portion not deductible under a general rule (e.g. 50% meals limit). */
  adjustment?: number;
  /** Portion left for accountant review. */
  review?: number;
  note?: string;
}

export interface BusinessSummaryRows {
  grossReceipts: number;
  categories: CategoryRow[];
  /** Recorded expenses. */
  totalExpenses: number;
  deductibleExpenses?: number;
  reviewExpenses?: number;
  adjustmentExpenses?: number;
  netProfit: number;
  netProfitDeductibleOnly?: number;
  /** Recorded → tax-adjusted reconciliation rows (from the shared Reports dataset). */
  reconciliation?: Array<{ label: string; amount: number; emphasis?: boolean }>;
}

export interface InvestmentRows {
  shortTerm: number;
  longTerm: number;
  interest: number;
  dividends: number;
  qualifiedDividends?: number;
  capitalLossDeduction: number;
  /** Estimated only — not saved for next year automatically. */
  capitalLossCarryforward: number;
  /** Missing cost basis, unresolved classifications, suspected duplicates. */
  warnings: string[];
}

export interface DeductionRows {
  hsa: number;
  /** Per-type HSA breakdown for report/PDF display. */
  hsaEmployeePayroll?: number;
  hsaEmployer?: number;
  hsaIndividual?: number;
  /** Deductible HSA capped at the applicable annual limit. */
  hsaDeductible?: number;
  /** Contributions above the annual limit (non-deductible, may be subject to tax). */
  hsaExcess?: number;
  /** Applicable IRS HSA limit for the tax year and coverage type. */
  hsaLimit?: number;
  /** Standalone employee plan contributions, dated records — recorded, deductibility not established. */
  retirement401k: number;
  /** Same, derived from recurring schedules (deposits not confirmed). */
  retirementScheduleDerived?: number;
  /** Possible payroll duplicates — unresolved review item. */
  retirementReview?: number;
  /** Already inside business expenses — informational, never added again. */
  mileage: number;
  /** Already inside business expenses — informational, never added again. */
  homeOffice: number;
  /** Self-employed health insurance recorded on 1099 / K-1 income (owner-level). */
  healthcare: number;
  /** Pre-tax payroll health premiums (already excluded from W-2 wages). */
  payrollHealthPremiums?: number;
}

export interface TaxSummaryRows {
  /** False when no estimate exists for the year: amounts are unknown, not $0. */
  available?: boolean;
  totalLiability: number | null;
  federal: number | null;
  state: number | null;
  selfEmployment: number | null;
  niit?: number | null;
  /** Actual withholding (federal + state), subtracted once. */
  withheld: number | null;
  federalWithheld?: number | null;
  stateWithheld?: number | null;
  /** Excess Social Security withheld across several employers: a federal credit, already subtracted in `remaining`. */
  excessSocialSecurityCredit?: number | null;
  /** Reserves recorded for the year — not a payment. */
  reserveSaved: number;
  /** Part of reserveSaved already sent as estimated payments, and what is still set aside. */
  reserveUsedForPayments?: number;
  reserveAvailable?: number;
  /** Actual estimated tax payments applied to the tax year. */
  paymentsMade: number;
  /** Split of paymentsMade by recorded jurisdiction. */
  paymentsFederal?: number;
  paymentsState?: number;
  paymentsUnclassified?: number;
  /** Liability less withholding and estimated payments. */
  remaining: number | null;
  /** Remaining balance not covered by saved reserves. */
  fundingGap?: number | null;
}

export interface RetirementRows {
  lines: Array<{ earnerLabel: string; label: string; treatment: string; amount: number }>;
  employeeTotal: number;
  employerTotal: number;
  iraTotal: number;
  reviewTotal: number;
  notes: string[];
}

export interface QuarterRow {
  quarter: "Q1" | "Q2" | "Q3" | "Q4";
  recommended?: number;
  /** Recorded estimated payments only (never payroll withholding). */
  paid?: number;
  /** Federal payroll withholding in the quarter — reference only. */
  federalWithheld?: number;
  remaining?: number;
}

export interface BusinessEntityRow {
  entity: string;
  type?: string; // "1099 / Schedule C" | "K-1 (Active)"
  income: number;
  expenses: number;
  net: number;
}

export interface PassiveK1Row {
  entity: string;
  income: number;
}

export interface TransactionRow {
  date: string;
  vendor: string;
  category: string;
  amount: number;
  type: "income" | "expense";
  entity?: string;
}

export interface BusinessWorksheet {
  entity: string;
  type?: string; // "1099 / Schedule C" | "K-1 (Active)"
  grossReceipts: number;
  categories: CategoryRow[];
  totalExpenses: number;
  deductibleExpenses?: number;
  reviewExpenses?: number;
  adjustmentExpenses?: number;
  netProfit: number;
  netProfitDeductibleOnly?: number;
  /** Recorded → tax-adjusted reconciliation rows (from the shared Reports dataset). */
  reconciliation?: Array<{ label: string; amount: number; emphasis?: boolean }>;
}

export interface TaxPrepPdfInput {
  taxYear: string;
  companyLabel: string;
  filingStatus?: string;
  taxableIncome?: number;
  /** Effective tax rate in PERCENT units (0.75 = 0.75%). */
  effectiveRatePercent?: number;
  income: IncomeSummaryRows;
  /** Schedule C (1099) businesses only. */
  business: BusinessSummaryRows;
  /** Active K-1 partnerships, combined — separate from Schedule C. */
  k1Business?: BusinessSummaryRows;
  investments?: InvestmentRows;
  /** Report basis, exclusions and items needing accountant review. */
  reportNotes?: string[];
  businessEntityRows?: BusinessEntityRow[];
  businessWorksheets?: BusinessWorksheet[];
  passiveK1Rows?: PassiveK1Row[];
  deductions: DeductionRows;
  /** Recorded retirement contributions (payroll + standalone, counted once). */
  retirement?: RetirementRows;
  tax: TaxSummaryRows;
  quarters: QuarterRow[];
  includeAppendix?: boolean;
  transactions?: TransactionRow[];
  /** Unique per-export identifier (short hex). Stamped in the footer so QA
   *  can confirm each downloaded PDF is a fresh generation. */
  exportId?: string;
  /** Explicit generation timestamp (defaults to now). Stamped in the footer
   *  and used to build the unique filename. */
  generatedAt?: Date;
}

export interface TaxPrepPdfResult {
  filename: string;
  exportId: string;
  generatedAt: Date;
}

function generateExportId(): string {
  const cryptoObj: Crypto | undefined =
    typeof globalThis !== "undefined" ? (globalThis as any).crypto : undefined;
  if (cryptoObj?.getRandomValues) {
    const bytes = new Uint8Array(4);
    cryptoObj.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }
  return Math.random().toString(16).slice(2, 10).padEnd(8, "0");
}

function formatFilenameStamp(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}` +
    `-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
  );
}

// ──────────────────────────────────────────── Layout primitives ────

const MARGIN_X = 48;
const HEADER_Y = 36;
const CONTENT_TOP = 92;
const FOOTER_Y = 760;

function drawPageChrome(
  doc: jsPDF,
  data: TaxPrepPdfInput,
  generatedAt: string,
  pageTitle: string,
) {
  const pageWidth = doc.internal.pageSize.getWidth();

  // Top brand bar
  doc.setDrawColor(220);
  doc.setLineWidth(0.5);
  doc.line(MARGIN_X, HEADER_Y + 22, pageWidth - MARGIN_X, HEADER_Y + 22);

  doc.setFont("helvetica", "bold");
  doc.setFontSize(10);
  doc.setTextColor(40);
  doc.text("Tax Preparation Package", MARGIN_X, HEADER_Y + 12);

  doc.setFont("helvetica", "normal");
  doc.setFontSize(8);
  doc.setTextColor(110);
  doc.text(`Tax Year ${data.taxYear}`, pageWidth / 2, HEADER_Y + 12, {
    align: "center",
  });
  doc.text(
    `Generated ${generatedAt}`,
    pageWidth - MARGIN_X,
    HEADER_Y + 12,
    { align: "right" },
  );

  // Page title (large)
  doc.setFont("helvetica", "bold");
  doc.setFontSize(16);
  doc.setTextColor(20);
  doc.text(pageTitle, MARGIN_X, HEADER_Y + 50);

  doc.setFont("helvetica", "normal");
  doc.setFontSize(9);
  doc.setTextColor(110);
  doc.text(
    `Company: ${data.companyLabel}`,
    pageWidth - MARGIN_X,
    HEADER_Y + 50,
    { align: "right" },
  );

  // Footer (page number drawn later in stampFooters)
  doc.setDrawColor(230);
  doc.line(MARGIN_X, FOOTER_Y, pageWidth - MARGIN_X, FOOTER_Y);
}

function stampFooters(
  doc: jsPDF,
  meta: { generatedAtLabel: string; exportId: string; taxYear: string },
) {
  const total = doc.getNumberOfPages();
  for (let i = 1; i <= total; i++) {
    doc.setPage(i);
    const w = doc.internal.pageSize.getWidth();
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(120);
    doc.text(
      "Tax-prep worksheet for reference — not an official IRS form.",
      MARGIN_X,
      FOOTER_Y + 14,
    );
    doc.text(`Page ${i} of ${total}`, w - MARGIN_X, FOOTER_Y + 14, {
      align: "right",
    });
    // Export provenance stamp — lets QA / users confirm the PDF is the
    // freshly generated one and not a stale re-opened download.
    doc.setFontSize(7);
    doc.setTextColor(150);
    doc.text(
      `Tax Year ${meta.taxYear} · Generated ${meta.generatedAtLabel} · Export ID: ${meta.exportId}`,
      MARGIN_X,
      FOOTER_Y + 26,
    );
  }
}

function tableBottom(doc: jsPDF, fallback: number): number {
  // @ts-expect-error attached by jspdf-autotable
  return (doc.lastAutoTable?.finalY ?? fallback) + 18;
}

// ─────────────────────────────────────────────────── Page renderers ────

function renderSummaryCards(doc: jsPDF, data: TaxPrepPdfInput) {
  const cards: Array<{ label: string; value: string; emphasis?: boolean }> = [
    { label: "Tax Year", value: data.taxYear, emphasis: true },
    {
      label: "Filing Status",
      value: data.filingStatus
        ? FILING_STATUS_LABEL[data.filingStatus] ?? data.filingStatus
        : "—",
    },
    { label: "Total Gross Income", value: fmt(data.income.total), emphasis: true },
    {
      label: "Total Taxable Income",
      value: data.taxableIncome !== undefined ? fmt(data.taxableIncome) : "—",
    },
    {
      label: "Effective Tax Rate",
      value: data.effectiveRatePercent !== undefined ? pct(data.effectiveRatePercent) : "—",
    },
    {
      label: "Estimated Annual Tax Liability",
      value: fmtOrNA(data.tax.totalLiability),
      emphasis: true,
    },
    { label: "Actual Withholding", value: fmtOrNA(data.tax.withheld) },
    ...((data.tax.excessSocialSecurityCredit ?? 0) > 0
      ? [{ label: "Excess Social Security Credit", value: fmt(data.tax.excessSocialSecurityCredit ?? 0) }]
      : []),
    { label: "Estimated Payments Made (federal + state + not classified)", value: fmt(data.tax.paymentsMade) },
    {
      label: "Remaining Balance After Payments",
      value: fmtOrNA(data.tax.remaining),
      emphasis: true,
    },
  ];

  const pageWidth = doc.internal.pageSize.getWidth();
  const cols = 3;
  const gap = 12;
  const cardW = (pageWidth - 2 * MARGIN_X - gap * (cols - 1)) / cols;
  const cardH = 78;
  let x = MARGIN_X;
  let y = CONTENT_TOP + 8;

  cards.forEach((c, idx) => {
    const col = idx % cols;
    if (col === 0 && idx > 0) {
      x = MARGIN_X;
      y += cardH + gap;
    }
    // Card border
    doc.setDrawColor(225);
    doc.setFillColor(c.emphasis ? 245 : 252, c.emphasis ? 247 : 252, c.emphasis ? 255 : 252);
    doc.roundedRect(x, y, cardW, cardH, 4, 4, "FD");

    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(110);
    // Long labels wrap inside the card instead of running past its edge.
    const labelText = c.label.toUpperCase();
    const labelLines = doc.splitTextToSize ? (doc.splitTextToSize(labelText, cardW - 24) as string[]) : [labelText];
    doc.text(labelLines.slice(0, 3), x + 12, y + 18);

    doc.setFont("helvetica", "bold");
    doc.setFontSize(c.value.length > 14 ? 14 : 18);
    doc.setTextColor(c.emphasis ? 25 : 40);
    doc.text(c.value, x + 12, y + 50);

    x += cardW + gap;
  });

  // Quick reading note
  const noteY = y + cardH + 24;
  doc.setFont("helvetica", "italic");
  doc.setFontSize(9);
  doc.setTextColor(110);
  doc.text(
    "Use these summary numbers for quick CPA / TurboTax review. Detailed tables follow.",
    MARGIN_X,
    noteY,
  );
}

function renderTable(
  doc: jsPDF,
  startY: number,
  head: string[][],
  body: any[][],
  opts?: { moneyCols?: number[]; striped?: boolean },
) {
  const money = new Set(opts?.moneyCols ?? []);
  const columnStyles: Record<number, any> = {};
  head[0].forEach((_, i) => {
    if (money.has(i)) columnStyles[i] = { halign: "right", cellWidth: "auto" };
  });
  autoTable(doc, {
    startY,
    head,
    body,
    theme: opts?.striped ? "striped" : "grid",
    headStyles: {
      fillColor: [235, 238, 245],
      textColor: 30,
      fontStyle: "bold",
      fontSize: 9,
    },
    styles: { fontSize: 9, cellPadding: 6, textColor: 30 },
    columnStyles,
    margin: { left: MARGIN_X, right: MARGIN_X },
  });
}

function renderIncomeSummary(doc: jsPDF, data: TaxPrepPdfInput) {
  const rows: any[][] = [
    ["W-2 Income", fmt(data.income.w2)],
    ["1099 Income", fmt(data.income.income1099)],
    ["Active K-1 Income", fmt(data.income.k1Active ?? 0)],
    ["Passive K-1 Income", fmt(data.income.k1Passive ?? 0)],
    ["Investment Income (capital gains)", fmt(data.income.investment)],
    ["Interest Income", fmt(data.income.interest)],
    ["Dividend Income", fmt(data.income.dividend)],
    ...((data.income.ordinaryLosses ?? 0) > 0 ? [["Ordinary Losses (Personal Income)", fmt(-(data.income.ordinaryLosses ?? 0))]] : []),
    [
      { content: "Total Gross Income", styles: { fontStyle: "bold" } },
      { content: fmt(data.income.total), styles: { fontStyle: "bold", halign: "right" } },
    ],
  ];
  renderTable(doc, CONTENT_TOP + 8, [["Income Source", "Amount"]], rows, {
    moneyCols: [1],
  });

  const y = tableBottom(doc, CONTENT_TOP + 8);
  doc.setFont("helvetica", "italic");
  doc.setFontSize(9);
  doc.setTextColor(110);
  doc.text(
    "Enter these amounts directly into the matching sections of your tax software.",
    MARGIN_X,
    y,
  );
}

function renderBusinessByEntity(doc: jsPDF, data: TaxPrepPdfInput) {
  const rows = data.businessEntityRows ?? [];
  const body =
    rows.length === 0
      ? [[{ content: "No business entities for this period.", colSpan: 5, styles: { halign: "center", textColor: 120 } }]]
      : rows.map((r) => [
          r.entity,
          r.type ?? "—",
          fmt(r.income),
          fmt(r.expenses),
          fmt(r.net),
        ]);

  // Schedule C and active K-1 are totalled separately — never combined.
  const isK1 = (r: BusinessEntityRow) => (r.type ?? "").toLowerCase().includes("k-1");
  for (const [label, group] of [["Schedule C total", rows.filter((r) => !isK1(r))], ["Active K-1 total", rows.filter(isK1)]] as const) {
    if (group.length === 0) continue;
    const totalIncome = group.reduce((s, r) => s + r.income, 0);
    const totalExp = group.reduce((s, r) => s + r.expenses, 0);
    body.push([
      { content: label, colSpan: 2, styles: { fontStyle: "bold" } },
      { content: fmt(totalIncome), styles: { fontStyle: "bold", halign: "right" } },
      { content: fmt(totalExp), styles: { fontStyle: "bold", halign: "right" } },
      { content: fmt(totalIncome - totalExp), styles: { fontStyle: "bold", halign: "right" } },
    ] as any);
  }

  renderTable(
    doc,
    CONTENT_TOP + 8,
    [["Business", "Type", "Income", "Expenses", "Net Profit"]],
    body,
    { moneyCols: [2, 3, 4] },
  );

  const y = tableBottom(doc, CONTENT_TOP + 8);
  doc.setFont("helvetica", "italic");
  doc.setFontSize(9);
  doc.setTextColor(110);
  doc.text(
    "Schedule C businesses and active K-1 partnerships are totalled separately. Expenses are recorded amounts.",
    MARGIN_X,
    y,
  );
}

const bold = (content: string) => ({ content, styles: { fontStyle: "bold" } });
const boldR = (content: string) => ({ content, styles: { fontStyle: "bold", halign: "right" } });

/** Recorded / established-deductible / needs-review table shared by every business page. */
function renderBusinessTable(doc: jsPDF, startY: number, b: BusinessSummaryRows, lineHeader: string, incomeLabel: string) {
  const cats = b.categories.filter((c) => c.amount > 0);
  const ded = (c: CategoryRow) => c.deductible ?? c.amount;
  const rev = (c: CategoryRow) => c.review ?? 0;
  const totalDed = b.deductibleExpenses ?? cats.reduce((s, c) => s + ded(c), 0);
  const adj = (c: CategoryRow) => c.adjustment ?? 0;
  const totalAdj = b.adjustmentExpenses ?? cats.reduce((s, c) => s + adj(c), 0);
  const totalRev = b.reviewExpenses ?? cats.reduce((s, c) => s + rev(c), 0);
  const dash = (n: number) => (n > 0 ? fmt(n) : "—");
  const body: any[][] = [
    [bold(incomeLabel), boldR(fmt(b.grossReceipts)), "", "", ""],
    ...(cats.length === 0
      ? [[{ content: "No expenses recorded.", colSpan: 5, styles: { halign: "center", textColor: 120 } }]]
      : cats.map((c) => [c.label, fmt(c.amount), fmt(ded(c)), dash(adj(c)), dash(rev(c))])),
    [bold("Total Expenses"), boldR(fmt(b.totalExpenses)), boldR(fmt(totalDed)), boldR(dash(totalAdj)), boldR(dash(totalRev))],
    [bold("Recorded business profit"), boldR(fmt(b.netProfit)), "", "", ""],
  ];
  if (totalAdj > 0 || totalRev > 0) {
    body.push([{ content: "Recorded vs. tax-adjusted profit — the in-app tax estimate applies the deductibility adjustments; review items are still deducted until resolved", colSpan: 5, styles: { fontStyle: "italic", textColor: 110 } }]);
    const rows = b.reconciliation ?? [
      { label: "Supported deductible expenses", amount: totalDed },
      { label: "Deductibility adjustments (recorded, not deductible)", amount: totalAdj },
      { label: "Amounts requiring accountant review (not deducted below)", amount: totalRev },
      { label: "Estimated tax-adjusted business profit", amount: b.netProfitDeductibleOnly ?? b.grossReceipts - totalDed, emphasis: true },
    ];
    for (const r of rows) body.push(r.emphasis ? [bold(r.label), boldR(fmt(r.amount)), "", "", ""] : [r.label, fmt(r.amount), "", "", ""]);
  }
  renderTable(doc, startY, [[lineHeader, "Recorded", "Deductible", "Not deductible", "Needs review"]], body, { moneyCols: [1, 2, 3, 4] });

  let y = tableBottom(doc, startY);
  doc.setFont("helvetica", "italic");
  doc.setFontSize(8.5);
  doc.setTextColor(110);
  const width = doc.internal.pageSize.getWidth() - 2 * MARGIN_X;
  const notes = [...new Set(cats.map((c) => (c.note ? `${c.label}: ${c.note}` : "")).filter(Boolean))];
  for (const n of notes) {
    const lines = doc.splitTextToSize ? (doc.splitTextToSize(n, width) as string[]) : [n];
    doc.text(lines, MARGIN_X, y);
    y += 11 * lines.length + 3;
  }
  return y;
}

function renderScheduleC(doc: jsPDF, data: TaxPrepPdfInput) {
  const y = renderBusinessTable(doc, CONTENT_TOP + 8, data.business, "Schedule C Line", "Gross receipts / sales");
  doc.setFont("helvetica", "italic");
  doc.setFontSize(9);
  doc.setTextColor(110);
  doc.text(
    "Schedule C (1099) businesses only. Active K-1 partnerships are reported on their own pages.",
    MARGIN_X,
    y,
  );
}

function renderInvestments(doc: jsPDF, data: TaxPrepPdfInput) {
  const v = data.investments!;
  const body: any[][] = [
    ["Short-term realized gain / loss", fmt(v.shortTerm)],
    ["Long-term realized gain / loss", fmt(v.longTerm)],
    ["Interest", fmt(v.interest)],
    ["Dividends", fmt(v.dividends)],
    ...(typeof v.qualifiedDividends === "number" ? [["  of which qualified", fmt(v.qualifiedDividends)]] : []),
    ["Capital-loss deduction used", fmt(v.capitalLossDeduction)],
    ["Estimated capital-loss carryforward (not saved automatically)", fmt(v.capitalLossCarryforward)],
  ];
  renderTable(doc, CONTENT_TOP + 8, [["Investment item", "Amount"]], body, { moneyCols: [1] });
  renderNoteLines(doc, tableBottom(doc, CONTENT_TOP + 8), v.warnings.length ? ["Needs review:", ...v.warnings] : []);
}

function renderNoteLines(doc: jsPDF, startY: number, notes: string[]) {
  let y = startY;
  const width = doc.internal.pageSize.getWidth() - 2 * MARGIN_X;
  const maxY = doc.internal.pageSize.getHeight() - 60;
  doc.setFont("helvetica", "normal");
  doc.setFontSize(9);
  doc.setTextColor(60);
  for (const n of notes) {
    const lines = doc.splitTextToSize ? (doc.splitTextToSize(`• ${n}`, width) as string[]) : [`• ${n}`];
    if (y + 12 * lines.length > maxY) break;
    doc.text(lines, MARGIN_X, y);
    y += 12 * lines.length + 4;
  }
}

function renderDeductions(doc: jsPDF, data: TaxPrepPdfInput) {
  const d = data.deductions;
  const hsaDeductible = d.hsaDeductible ?? d.hsa;
  const hsaExcess = d.hsaExcess ?? 0;
  // Owner-level adjustments only. Mileage and home office are business expenses already.
  // Standalone retirement contributions are recorded amounts, not established deductions: listed, not totalled.
  const total = hsaDeductible + d.healthcare;
  const body: any[][] = [
    ["HSA Contributions (total)", fmt(d.hsa)],
  ];
  if (typeof d.hsaEmployeePayroll === "number") {
    body.push(["  Employee (payroll)", fmt(d.hsaEmployeePayroll)]);
  }
  if (typeof d.hsaEmployer === "number") {
    body.push(["  Employer contribution", fmt(d.hsaEmployer)]);
  }
  if (typeof d.hsaIndividual === "number") {
    body.push(["  Individual", fmt(d.hsaIndividual)]);
  }
  body.push([
    d.hsaLimit && d.hsaLimit > 0
      ? `HSA Deductible (limit ${fmt(d.hsaLimit)})`
      : "HSA Deductible",
    fmt(hsaDeductible),
  ]);
  if (hsaExcess > 0) {
    body.push(["HSA Excess (non-deductible)", fmt(hsaExcess)]);
  }
  body.push(
    ["Self-employed health insurance recorded", fmt(d.healthcare)],
    [
      { content: "Owner-level adjustments recorded", styles: { fontStyle: "bold" } },
      { content: fmt(total), styles: { fontStyle: "bold", halign: "right" } },
    ],
    [{ content: "Standalone employee plan contributions (not through payroll) — recorded, deductibility not established, not in the total above", colSpan: 2, styles: { fontStyle: "italic", textColor: 110 } }],
    ["  Dated records", fmt(d.retirement401k)],
    ...((d.retirementScheduleDerived ?? 0) > 0 ? [["  From recurring schedules (deposits not confirmed)", fmt(d.retirementScheduleDerived!)]] : []),
    ...((d.retirementReview ?? 0) > 0 ? [["  Possible payroll duplicates (needs review)", fmt(d.retirementReview!)]] : []),
    [{ content: "Already included in business expenses — do not claim again", colSpan: 2, styles: { fontStyle: "italic", textColor: 110 } }],
    ["  Standard mileage", fmt(d.mileage)],
    ["  Home office", fmt(d.homeOffice)],
  );
  if (typeof d.payrollHealthPremiums === "number" && d.payrollHealthPremiums > 0) {
    body.push(
      [{ content: "Already excluded from W-2 wages — informational", colSpan: 2, styles: { fontStyle: "italic", textColor: 110 } }],
      ["  Pre-tax payroll health premiums", fmt(d.payrollHealthPremiums)],
    );
  }
  renderTable(doc, CONTENT_TOP + 8, [["Owner-level adjustment", "Amount"]], body, {
    moneyCols: [1],
  });
}

function renderK1Summary(doc: jsPDF, data: TaxPrepPdfInput) {
  let y = CONTENT_TOP + 24;

  // Active K-1
  doc.setFont("helvetica", "bold");
  doc.setFontSize(11);
  doc.setTextColor(25);
  doc.text("Active K-1 (reported separately from Schedule C)", MARGIN_X, y);
  y += 6;

  const active = (data.businessEntityRows ?? []).filter(
    (r) => (r.type ?? "").toLowerCase().includes("k-1"),
  );
  const activeBody =
    active.length === 0
      ? [[{ content: "No active K-1 entities.", colSpan: 4, styles: { halign: "center", textColor: 120 } }]]
      : active.map((r) => [r.entity, fmt(r.income), fmt(r.expenses), fmt(r.net)]);
  renderTable(
    doc,
    y + 4,
    [["Entity", "Income", "Expenses", "Net"]],
    activeBody,
    { moneyCols: [1, 2, 3] },
  );
  y = tableBottom(doc, y + 4);

  // Passive K-1
  doc.setFont("helvetica", "bold");
  doc.setFontSize(11);
  doc.setTextColor(25);
  doc.text("Passive K-1 (income only)", MARGIN_X, y);
  y += 6;

  const passive = data.passiveK1Rows ?? [];
  const passiveBody =
    passive.length === 0
      ? [[{ content: "No passive K-1 entities.", colSpan: 2, styles: { halign: "center", textColor: 120 } }]]
      : passive.map((r) => [r.entity, fmt(r.income)]);
  renderTable(doc, y + 4, [["Entity", "Income"]], passiveBody, {
    moneyCols: [1],
  });
}

function renderRetirement(doc: jsPDF, data: TaxPrepPdfInput) {
  const r = data.retirement!;
  const body: any[][] = r.lines.length === 0
    ? [[{ content: "No retirement contributions recorded for this period.", colSpan: 4, styles: { halign: "center", textColor: 120 } }]]
    : [
        ...r.lines.map((l) => [l.earnerLabel, l.label, l.treatment, fmt(l.amount)]),
        [bold("Employee contributions"), "", "", boldR(fmt(r.employeeTotal))],
        [bold("Employer contributions"), "", "", boldR(fmt(r.employerTotal))],
        [bold("IRA contributions"), "", "", boldR(fmt(r.iraTotal))],
        ...(r.reviewTotal > 0 ? [["Needs review (not in totals)", "", "", fmt(r.reviewTotal)]] : []),
      ];
  renderTable(doc, CONTENT_TOP + 8, [["Owner", "Contribution", "Tax treatment", "Amount"]], body, { moneyCols: [3] });
  renderNoteLines(doc, tableBottom(doc, CONTENT_TOP + 8), r.notes);
}

function renderQuarterly(doc: jsPDF, data: TaxPrepPdfInput) {
  const body = data.quarters.map((q) => [
    q.quarter,
    q.paid !== undefined ? fmt(q.paid) : "Not available",
    q.federalWithheld !== undefined ? fmt(q.federalWithheld) : "Not available",
    q.recommended !== undefined ? fmt(q.recommended) : "Not available",
  ]);
  renderTable(
    doc,
    CONTENT_TOP + 8,
    [["Quarter", "Estimated payments recorded", "Federal payroll withholding (not a payment)", "Planning estimate — forecast-based, not a recorded payment"]],
    body,
    { moneyCols: [1, 2, 3], striped: true },
  );
  let y = tableBottom(doc, CONTENT_TOP + 8);

  const totalsBody: any[][] = [
    ["Federal income tax estimate", fmtOrNA(data.tax.federal)],
    ["Self-employment tax estimate", fmtOrNA(data.tax.selfEmployment)],
    ...(data.tax.niit ? [["Net investment income tax estimate", fmt(data.tax.niit)]] : []),
    ["State tax estimate (before withholding)", fmtOrNA(data.tax.state)],
    [bold("Estimated tax liability (before withholding and payments)"), boldR(fmtOrNA(data.tax.totalLiability))],
    ["Actual federal withholding", fmtOrNA(data.tax.federalWithheld ?? data.tax.withheld)],
    ...((data.tax.excessSocialSecurityCredit ?? 0) > 0
      ? [["Excess Social Security credit (several employers)", fmt(data.tax.excessSocialSecurityCredit ?? 0)]]
      : []),
    ...(data.tax.federalWithheld !== undefined ? [["Actual state withholding", fmtOrNA(data.tax.stateWithheld)]] : []),
    ["Actual estimated tax payments (federal + state + not classified)", fmt(data.tax.paymentsMade)],
    ...(data.tax.paymentsFederal !== undefined
      ? [
          ["   Federal estimated payments", fmt(data.tax.paymentsFederal)],
          ["   State estimated payments", fmt(data.tax.paymentsState ?? 0)],
          ...((data.tax.paymentsUnclassified ?? 0) > 0 ? [["   Not classified (not counted as federal or state)", fmt(data.tax.paymentsUnclassified ?? 0)]] : []),
        ]
      : []),
    [bold("Estimated remaining balance after withholding and payments"), boldR(fmtOrNA(data.tax.remaining))],
    ...(data.tax.reserveAvailable !== undefined
      ? [
          ["Tax reserves recorded (set aside for taxes)", fmt(data.tax.reserveSaved)],
          ...((data.tax.reserveUsedForPayments ?? 0) > 0 ? [["   Already sent as estimated payments", fmt(data.tax.reserveUsedForPayments ?? 0)]] : []),
          ["Tax reserves available (set aside, not paid)", fmt(data.tax.reserveAvailable)],
        ]
      : [["Tax reserves saved (set aside, not paid)", fmt(data.tax.reserveSaved)]]),
    [bold("Additional funding needed after available reserves"), boldR(fmtOrNA(data.tax.fundingGap))],
  ];
  doc.setFont("helvetica", "bold");
  doc.setFontSize(11);
  doc.setTextColor(25);
  doc.text("Annual Totals", MARGIN_X, y + 8);
  renderTable(doc, y + 14, [["Item", "Amount"]], totalsBody, { moneyCols: [1] });
}

function renderAppendix(doc: jsPDF, data: TaxPrepPdfInput, generatedAt: string) {
  const txs = data.transactions ?? [];
  if (txs.length === 0) return;

  doc.addPage();
  drawPageChrome(doc, data, generatedAt, "Appendix — Transaction Detail");

  let y = CONTENT_TOP + 8;
  doc.setFont("helvetica", "normal");
  doc.setFontSize(9);
  doc.setTextColor(110);
  doc.text(
    `${txs.length} transactions for tax year ${data.taxYear}, grouped by entity and category.`,
    MARGIN_X,
    y,
  );
  y += 14;

  // Group by entity → (income source OR expense category)
  const byEntity = new Map<string, TransactionRow[]>();
  for (const t of txs) {
    const key = t.entity || "Unassigned";
    const list = byEntity.get(key) ?? [];
    list.push(t);
    byEntity.set(key, list);
  }

  const sortedEntities = [...byEntity.keys()].sort();
  for (const entity of sortedEntities) {
    const rows = byEntity.get(entity)!;
    const expenses = rows.filter((r) => r.type === "expense");
    const income = rows.filter((r) => r.type === "income");

    doc.setFont("helvetica", "bold");
    doc.setFontSize(11);
    doc.setTextColor(25);
    if (y > FOOTER_Y - 60) {
      doc.addPage();
      drawPageChrome(doc, data, generatedAt, "Appendix — Transaction Detail");
      y = CONTENT_TOP + 8;
    }
    doc.text(entity, MARGIN_X, y);
    y += 4;

    const groupAndRender = (
      title: string,
      list: TransactionRow[],
      groupKey: (t: TransactionRow) => string,
    ) => {
      if (list.length === 0) return;
      const groups = new Map<string, TransactionRow[]>();
      for (const t of list) {
        const k = groupKey(t) || "Uncategorized";
        const g = groups.get(k) ?? [];
        g.push(t);
        groups.set(k, g);
      }
      const sortedGroups = [...groups.keys()].sort();

      const body: any[][] = [];
      for (const g of sortedGroups) {
        body.push([
          {
            content: `${title}: ${g}`,
            colSpan: 4,
            styles: { fontStyle: "bold", fillColor: [245, 247, 250] },
          },
        ]);
        let groupTotal = 0;
        const items = groups.get(g)!.sort((a, b) => a.date.localeCompare(b.date));
        for (const t of items) {
          body.push([t.date, t.vendor, t.category, fmt(t.amount)]);
          groupTotal += t.amount;
        }
        body.push([
          { content: "Subtotal", colSpan: 3, styles: { fontStyle: "bold", halign: "right" } },
          { content: fmt(groupTotal), styles: { fontStyle: "bold", halign: "right" } },
        ]);
      }

      autoTable(doc, {
        startY: y + 4,
        head: [["Date", "Description", "Category", "Amount"]],
        body,
        theme: "grid",
        headStyles: { fillColor: [235, 238, 245], textColor: 30, fontSize: 8 },
        styles: { fontSize: 8, cellPadding: 4 },
        columnStyles: { 3: { halign: "right" } },
        margin: { left: MARGIN_X, right: MARGIN_X },
      });
      y = tableBottom(doc, y + 4);
    };

    groupAndRender("Income source", income, (t) => t.category);
    groupAndRender("Expense category", expenses, (t) => t.category);

    y += 6;
  }
}

function renderWorksheetForEntity(doc: jsPDF, w: BusinessWorksheet) {
  const isK1 = (w.type ?? "").toLowerCase().includes("k-1");
  doc.setFont("helvetica", "bold");
  doc.setFontSize(11);
  doc.setTextColor(25);
  doc.text(w.entity, MARGIN_X, CONTENT_TOP + 4);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(9);
  doc.setTextColor(110);
  doc.text(
    `${isK1 ? "Active K-1 Expense Summary" : "Schedule C Worksheet"} · ${w.type ?? "—"}`,
    MARGIN_X,
    CONTENT_TOP + 18,
  );
  renderBusinessTable(doc, CONTENT_TOP + 28, w, isK1 ? "Active K-1 Line" : "Schedule C Line", isK1 ? "Active K-1 Income" : "Gross receipts / sales");
}

// ─────────────────────────────────────────────────────────── Main ────

export function exportTaxPrepPdf(data: TaxPrepPdfInput): TaxPrepPdfResult {
  const doc = new jsPDF({ unit: "pt", format: "letter" });
  const generatedAt = data.generatedAt ?? new Date();
  const exportId = data.exportId ?? generateExportId();
  const generatedAtLabel = generatedAt.toLocaleString();

  const pages: Array<{ title: string; render: () => void }> = [
    { title: "Tax Preparation Summary", render: () => renderSummaryCards(doc, data) },
    { title: "Income Summary", render: () => renderIncomeSummary(doc, data) },
    { title: "Business Summary by Entity", render: () => renderBusinessByEntity(doc, data) },
    { title: "Schedule C — Combined Expense Breakdown", render: () => renderScheduleC(doc, data) },
  ];
  if (data.k1Business && (data.k1Business.grossReceipts !== 0 || data.k1Business.totalExpenses !== 0)) {
    pages.push({
      title: "Active K-1 — Combined (not Schedule C)",
      render: () => { renderBusinessTable(doc, CONTENT_TOP + 8, data.k1Business!, "Active K-1 Line", "Active K-1 Income"); },
    });
  }

  // Per-entity worksheet pages (one per 1099 / active K-1 business).
  const worksheets = data.businessWorksheets ?? [];
  if (worksheets.length > 0) {
    pages.push({
      title: "Business Worksheets by Entity",
      render: () => {
        doc.setFont("helvetica", "normal");
        doc.setFontSize(10);
        doc.setTextColor(80);
        doc.text(
          `${worksheets.length} business ${worksheets.length === 1 ? "entity" : "entities"} — one worksheet per business follows.`,
          MARGIN_X,
          CONTENT_TOP + 8,
        );
        const list = worksheets.map((w, i) => `${i + 1}. ${w.entity}  (${w.type ?? "—"})`);
        list.forEach((line, i) => {
          doc.setFontSize(10);
          doc.setTextColor(40);
          doc.text(line, MARGIN_X, CONTENT_TOP + 36 + i * 16);
        });
      },
    });
    worksheets.forEach((w) => {
      pages.push({
        title: (w.type ?? "").toLowerCase().includes("k-1")
          ? `Active K-1 Worksheet — ${w.entity}`
          : `Schedule C Worksheet — ${w.entity}`,
        render: () => renderWorksheetForEntity(doc, w),
      });
    });
  }

  pages.push(
    { title: "Owner-Level Adjustments", render: () => renderDeductions(doc, data) },
    { title: "K-1 Summary", render: () => renderK1Summary(doc, data) },
  );
  if (data.retirement) pages.push({ title: "Retirement Contributions Recorded", render: () => renderRetirement(doc, data) });
  pages.push({ title: "Quarterly Estimated Taxes", render: () => renderQuarterly(doc, data) });
  if (data.investments) pages.push({ title: "Investment Summary", render: () => renderInvestments(doc, data) });
  if (data.reportNotes && data.reportNotes.length > 0) {
    pages.push({ title: "Report Basis and Review Items", render: () => renderNoteLines(doc, CONTENT_TOP + 12, data.reportNotes!) });
  }

  pages.forEach((p, i) => {
    if (i > 0) doc.addPage();
    drawPageChrome(doc, data, generatedAtLabel, p.title);
    p.render();
  });

  if (data.includeAppendix && data.transactions && data.transactions.length > 0) {
    renderAppendix(doc, data, generatedAtLabel);
  }

  stampFooters(doc, { generatedAtLabel, exportId, taxYear: data.taxYear });

  const filename = `PaycheckMD-Tax-Prep-${data.taxYear}-${formatFilenameStamp(
    generatedAt,
  )}-${exportId}.pdf`;

  // Generate a fresh Blob + object URL for this export, trigger the
  // download, then revoke the URL so no prior blob/URL can be reused.
  try {
    const blob: Blob = doc.output("blob") as Blob;
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    // Revoke on the next tick so the browser has committed the download.
    setTimeout(() => URL.revokeObjectURL(url), 0);
  } catch {
    // Fallback for non-browser environments (tests / SSR).
    doc.save(filename);
  }

  return { filename, exportId, generatedAt };
}
