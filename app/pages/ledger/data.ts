/* Types, categories and blank starting values for the Ledger.
   This repository and the site's scripts are public: never put real figures here.
   They live in the database and arrive only with the ledger key. */

export const fx: Record<string, number> = { EUR: 1.0, USD: 0.91, GBP: 1.17, CAD: 0.68 };

export const PEOPLE = {
  ashton: { name: "Ashton", short: "AS" },
  partner: { name: "Maria", short: "MA" },
};

export type CategoryKey =
  | "housing" | "food" | "utilities" | "transit" | "media" | "health"
  | "loans" | "savings" | "insurance" | "gifts" | "education" | "other";

export const CATEGORIES: Record<string, { label: string; color: string }> = {
  housing:   { label: "Housing",            color: "#1A1714" },
  food:      { label: "Food",               color: "#8B5A3C" },
  utilities: { label: "Utilities",          color: "#6B7458" },
  transit:   { label: "Transit",            color: "#A68A5B" },
  media:     { label: "Media & subs",       color: "#4A6B7E" },
  health:    { label: "Health & body",      color: "#9B4D3A" },
  loans:     { label: "Loan repayment",     color: "#3A4B5E" },
  savings:   { label: "Savings & vacation", color: "#2D6154" },
  insurance: { label: "Insurance",          color: "#7C6E8F" },
  gifts:     { label: "Gifts & family",     color: "#8F6A4A" },
  education: { label: "Education",          color: "#4B7C6E" },
  other:     { label: "Other",              color: "#555" },
};

export interface TaxRates {
  salaryTaxRate: number;
  corpTaxRate: number;
  dividendTaxRate: number;
  mariaTaxRate: number;
}

/* Public Finnish rates; the personal ones are entered in the ledger. */
export const TAX: TaxRates = {
  salaryTaxRate: 0,
  corpTaxRate: 0.2,
  dividendTaxRate: 0.2625,
  mariaTaxRate: 0,
};

export interface BizCost { label: string; amt: number; }

export function deriveBiz(biz: { monthlyRevenue: number; costs: BizCost[]; grossSalary: number; dividendMonthly: number }, tax: TaxRates) {
  const opCosts = biz.costs.reduce((s, c) => s + c.amt, 0);
  const salaryTax = biz.grossSalary * tax.salaryTaxRate;
  const netSalary = biz.grossSalary - salaryTax;
  const preTaxProfit = biz.monthlyRevenue - opCosts - biz.grossSalary;
  const corpTax = Math.max(0, preTaxProfit * tax.corpTaxRate);
  const afterCorp = preTaxProfit - corpTax;
  const dividendGross = biz.dividendMonthly;
  const dividendTax = dividendGross * tax.dividendTaxRate;
  const dividendNet = dividendGross - dividendTax;
  const retained = afterCorp - dividendGross;
  return { opCosts, salaryTax, netSalary, preTaxProfit, corpTax, afterCorp,
           dividendGross, dividendTax, dividendNet, retained };
}

export interface Income {
  ashton: { gross: number; salary: number; dividend: number; personalTax: number; total: number };
  partner: { gross: number; salary: number; personalTax: number; total: number };
}

export const INCOME: Income = {
  ashton:  { gross: 0, salary: 0, dividend: 0, personalTax: 0, total: 0 },
  partner: { gross: 0, salary: 0, personalTax: 0, total: 0 },
};

export interface Expense { id?: string; label: string; amt: number; cat?: CategoryKey | string; }

export type AssetType = "cash" | "hysa" | "brokerage" | "receivable";
export type AssetScope = "personal" | "business";
export type AssetOwner = "ashton" | "partner";

export interface Asset {
  id: string;
  label: string;
  type: AssetType;
  scope: AssetScope;
  owner: AssetOwner;
  cur: string;
  bal: number;
  apy: number | null;
}

export type DebtCounterparty = "external" | "ashton" | "partner";

export interface Debt {
  id: string;
  label: string;
  owner: AssetOwner;
  counterparty?: DebtCounterparty;
  bal: number;
  cur: string;
  rate: number;
}

export interface IouEntry { d: string; label: string; amt: number; kind: "lent" | "borrowed" | "repaid" | "adjust"; }

export interface Iou {
  id: string;
  counterparty: string;
  direction: "incoming" | "outgoing";
  cur: string;
  principal: number;
  paid: number;
  note: string;
  history: IouEntry[];
}

export type SplitMode = "gross" | "net" | "bizNet" | "fifty" | "custom";

export interface PensionAccount {
  id: string;
  label: string;
  owner: "ashton" | "partner";
  type: "YEL" | "TyEL" | "private" | "state";
  cur: string;
  currentBal: number;
  monthlyContrib: number;
  accrualRatePct: number;
  projectedMonthlyAt65: number;
  note: string;
}

export interface ScenarioExpense { id?: string; label: string; amt: number; cat?: string; }

export interface Scenario {
  id: string;
  name: string;
  note: string;
  partnerWorking: boolean;
  includeInvest: boolean;
  includeBusiness: boolean;
  // Per-scenario snapshots of personal/joint expenses — edit independently of live inputs
  joint: ScenarioExpense[];
  ashtonP: ScenarioExpense[];
  mariaP: ScenarioExpense[];
  // Business inputs for this scenario (Ashton turndown model)
  bizRevenue: number;
  bizCosts: ScenarioExpense[];
  // Per-scenario joint cost split
  scenarioSplitMode: SplitMode;
  scenarioSplitCustom: number;
}

export const SCENARIOS: Scenario[] = [
  {
    id: "current", name: "Current spend", note: "",
    partnerWorking: true, includeInvest: false, includeBusiness: false,
    joint: [], ashtonP: [], mariaP: [], bizRevenue: 0, bizCosts: [],
    scenarioSplitMode: "net", scenarioSplitCustom: 0.5,
  },
];

export interface Profile {
  birthYears: { ashton: number | null; partner: number | null };
  netWorthHistory: { m: string; v: number }[];
}

export const PROFILE: Profile = { birthYears: { ashton: null, partner: null }, netWorthHistory: [] };

/** Gross salary behind the net salary entered in the ledger. */
export function ashtonGrossSalary(income: Income, tax: TaxRates): number {
  return tax.salaryTaxRate < 1 ? income.ashton.salary / (1 - tax.salaryTaxRate) : income.ashton.salary;
}

export function fmt(n: number, cur = "EUR", opts: { decimals?: number; signed?: boolean } = {}) {
  const { decimals = 0, signed = false } = opts;
  const sign = signed && n > 0 ? "+" : "";
  const v = Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  const sym = cur === "EUR" ? "€" : cur === "USD" ? "$" : cur === "GBP" ? "£" : cur === "CAD" ? "C$" : "";
  return `${sign}${n < 0 ? "−" : ""}${sym}${v}`;
}

export function fmtFig(n: number, cur = "EUR") {
  const neg = n < 0;
  const abs = Math.abs(n);
  const whole = Math.floor(abs).toLocaleString("en-US");
  const dec = (abs % 1).toFixed(2).slice(1);
  const sym = cur === "EUR" ? "€" : cur === "USD" ? "$" : cur === "GBP" ? "£" : cur === "CAD" ? "C$" : "€";
  return { sym, whole: (neg ? "−" : "") + whole, dec };
}
