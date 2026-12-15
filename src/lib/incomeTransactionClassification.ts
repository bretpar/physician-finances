/**
 * Canonical classification of an income transaction (Business Activity ledger).
 *
 * One pathway shared by the tax estimate, Business Profit (Dashboard and
 * Business Activity), reports and the Dashboard chart, so a receipt is either
 * counted by all of them, in the same class, or by none.
 *
 * Read-only: it never changes a saved record. A row nobody has classified
 * (an unassigned bank deposit, or bank interest that still carries only the
 * account's automatic assignment) is `unresolved_import`: it is not income
 * anywhere until the user classifies it, and is reported for review instead
 * of being treated as Schedule C income.
 */
import { isExcludedFromBusiness } from "@/lib/businessExclusion";
import { normalizeFilingType, type FilingType } from "@/lib/filingTypes";

export type IncomeTxClass =
  | "business"          // Schedule C, K-1, S-corp distribution or "other" company income
  | "w2_business"       // W-2 / S-corp W-2 wages booked on a business ledger row
  | "taxable_interest"  // interest the user recorded without a business
  | "investment_income" // dividends / gains / rental recorded without a business
  | "transfer"          // movement between accounts
  | "nontaxable"        // explicitly excluded (report exclusion or Personal)
  | "merged"            // merged-away or deleted representation
  | "unresolved_import" // needs the user's classification; counted nowhere
  | "not_income";

export interface ClassifiableCompany {
  id: string;
  name: string;
  companyType: string;
}

export interface ClassifiableIncomeTx {
  transaction_type?: string | null;
  status?: string | null;
  excluded_from_reports?: boolean | null;
  category?: string | null;
  vendor?: string | null;
  entity?: string | null;
  source_id?: string | null;
  company_type?: string | null;
  source_type?: string | null;
  user_edited?: boolean | null;
}

export interface IncomeTxClassification<C extends ClassifiableCompany = ClassifiableCompany> {
  cls: IncomeTxClass;
  /** Saved company the row belongs to, when one could be resolved. */
  company: C | null;
  /** Filing type used when the row is counted; null when it is not. */
  filing: FilingType | null;
}

export interface IncomeClassifier<C extends ClassifiableCompany = ClassifiableCompany> {
  classify(tx: ClassifiableIncomeTx | null | undefined): IncomeTxClassification<C>;
  /** True when the row is income counted by the canonical calculations. */
  isCounted(tx: ClassifiableIncomeTx | null | undefined): boolean;
}

const norm = (v: unknown) => String(v ?? "").trim().toLowerCase();

export function isInterestLikeIncome(tx: ClassifiableIncomeTx | null | undefined): boolean {
  if (tx?.transaction_type !== "income") return false;
  return /\binterest\b/.test(`${tx?.vendor || ""} ${tx?.category || ""}`.toLowerCase());
}

/** Interest with no business, or still carrying only an untouched automatic bank assignment. */
export function isUnassignedOrAutoAssignedInterest(tx: ClassifiableIncomeTx | null | undefined): boolean {
  if (!isInterestLikeIncome(tx)) return false;
  if (!tx!.source_id) return true;
  return (tx!.source_type || "manual") === "plaid" && !tx!.user_edited;
}

const INTEREST_TYPES = new Set(["interest", "interest_income", "other_income"]);
const INVESTMENT_TYPES = new Set(["dividend", "dividends", "capital_gains", "capital_gain", "rental", "investment"]);
const COUNTED: ReadonlySet<IncomeTxClass> = new Set(["business", "w2_business", "taxable_interest", "investment_income"]);

export function buildIncomeClassifier<C extends ClassifiableCompany>(companies: readonly C[]): IncomeClassifier<C> {
  const byId = new Map(companies.map((c) => [String(c.id), c] as const));
  const byName = new Map(companies.map((c) => [norm(c.name), c] as const));
  const none = (cls: IncomeTxClass): IncomeTxClassification<C> => ({ cls, company: null, filing: null });

  const classify = (tx: ClassifiableIncomeTx | null | undefined): IncomeTxClassification<C> => {
    if (!tx) return none("not_income");
    if (tx.transaction_type === "transfer") return none("transfer");
    if (tx.transaction_type !== "income") return none("not_income");
    if (tx.status && tx.status !== "active") return none("merged");
    if (isExcludedFromBusiness(tx)) return none("nontaxable");

    const entity = norm(tx.entity);
    const company =
      (tx.source_id && byId.get(String(tx.source_id))) ||
      (entity && entity !== "unassigned" ? byName.get(entity) : undefined) ||
      null;
    const explicitType = norm(tx.company_type);
    // The user's own row: entered by hand, or an import they have edited.
    const userConfirmed = (tx.source_type || "manual") !== "plaid" || !!tx.user_edited;

    if (!company) {
      if (userConfirmed && explicitType && INVESTMENT_TYPES.has(explicitType)) {
        return { cls: "investment_income", company: null, filing: "other" };
      }
      if (userConfirmed && isInterestLikeIncome(tx) && (!explicitType || INTEREST_TYPES.has(explicitType) || explicitType === "other")) {
        return { cls: "taxable_interest", company: null, filing: "other" };
      }
    }
    // Bank interest nobody has confirmed is never business revenue.
    if (isUnassignedOrAutoAssignedInterest(tx)) return none("unresolved_import");

    // An explicit saved filing type is the user's classification; a missing one
    // is never assumed to be Schedule C.
    const filingRaw = company?.companyType || explicitType;
    if (!filingRaw) return none("unresolved_import");
    const filing = normalizeFilingType(filingRaw);
    return { cls: filing === "w2" || filing === "scorp_w2" ? "w2_business" : "business", company, filing };
  };

  return { classify, isCounted: (tx) => COUNTED.has(classify(tx).cls) };
}
