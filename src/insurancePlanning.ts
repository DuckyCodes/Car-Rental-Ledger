import type { Car, Expense } from "./model";

export const DEFAULT_REGULAR_INSURANCE_MONTHLY = 337.82;
export const DEFAULT_PD_PROTECT_MONTHLY = 78.05;

export type VehicleInsurancePremium = {
  identification?: number;
  vehicle_identification: number;
  effective_start: string;
  effective_end?: string | null;
  actual_monthly_premium_cents: number;
  notes?: string;
  coverage_type?: "regular" | "pd_protect";
  policy_reference?: string;
  provider?: string;
  underwriter?: string;
  financing_provider?: string;
  policy_expiry?: string | null;
  policy_purchase_odometer_km?: number | null;
  base_premium_cents?: number | null;
  referral_fee_cents?: number | null;
  policy_fee_cents?: number | null;
  total_policy_cost_cents?: number | null;
  financed_principal_cents?: number | null;
  financed_fees_cents?: number | null;
  financing_term_months?: number | null;
  annual_interest_rate_bps?: number | null;
  apr_bps?: number | null;
  total_cost_of_credit_cents?: number | null;
  total_scheduled_payments_cents?: number | null;
  financing_effective_date?: string | null;
  monthly_installment_cents?: number | null;
  rideshare_delivery_endorsement?: "yes" | "no" | "unknown";
};

export type InsuranceCoverageRecord = {
  vehicle_identification: number;
  period_start: string;
  period_end: string;
  responsibility: string;
  amount_cents: number;
  reimbursement_expected_cents?: number;
};

export type MonthlyInsuranceBreakdown = {
  regularGross: number;
  pdProtectGross: number;
  pdProtectFinancingCost: number;
  pdProtectScheduledCash: number;
  policyBackedGross: number;
  policyBackedRenterCovered: number;
  policyBackedFinancingCost: number;
  gross: number;
  renterCovered: number;
  netBusiness: number;
  provisional: boolean;
  regularSource: "policy" | "expense" | "vehicle" | "default";
  reviewNotes: string[];
};

const daysInMonth = (month: string) => {
  const [year, monthNumber] = month.split("-").map(Number);
  return new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
};
const monthOf = (date: string) => date.slice(0, 7);
const dateValue = (value: string) => Date.parse(`${value}T00:00:00Z`);
const dayAfter = (date: string) => new Date(dateValue(date) + 86_400_000).toISOString().slice(0, 10);
const amountDollars = (expense: Expense) => Math.abs(Number(expense.amount) || 0);
const roundMoney = (amount: number) => Math.sign(amount) * Math.round((Math.abs(amount) + 1e-9) * 100) / 100;
const expenseText = (expense: Expense) => `${expense.category || ""} ${expense.description || ""} ${expense.notes || ""}`.toLowerCase();
const isPdProtect = (expense: Expense) => /pd\s*protect/i.test(expenseText(expense));
const isFerryOrTravel = (expense: Expense) => /ferr(?:y|ies)|travel|transport/i.test(expenseText(expense));

const expenseAppliesOnDate = (expense: Expense, date: string) => {
  if (expense.recurring_monthly) {
    const start = expense.recurring_start_date || expense.date;
    return start <= date && (!expense.recurring_end_date || expense.recurring_end_date >= date);
  }
  return String(expense.date || "") === date;
};

const uniqueAmounts = (expenses: Expense[]) => [...new Map(expenses.map((expense) => [Math.round(amountDollars(expense) * 100), amountDollars(expense)])).values()];

export function insuranceBreakdownForDateRange(input: {
  car: Car;
  startDate: string;
  endDate: string;
  premiums?: VehicleInsurancePremium[];
  records?: InsuranceCoverageRecord[];
  expenses?: Expense[];
}): MonthlyInsuranceBreakdown {
  const { car } = input;
  const reviewNotes = new Set<string>();
  let regularGross = 0;
  let pdProtectGross = 0;
  let pdProtectFinancingCost = 0;
  let pdProtectScheduledCash = 0;
  let policyBackedGross = 0;
  let policyBackedRenterCovered = 0;
  let policyBackedFinancingCost = 0;
  let renterCovered = 0;
  let provisional = false;
  let regularSource: MonthlyInsuranceBreakdown["regularSource"] = "default";
  const vehicleExpenses = (input.expenses || []).filter((expense) => Number(expense.vehicle_identification) === car.identification);
  const vehiclePremiums = (input.premiums || []).filter((premium) => Number(premium.vehicle_identification) === car.identification);
  const vehicleRecords = (input.records || []).filter((record) => Number(record.vehicle_identification) === car.identification);
  const loanPaymentCents = Math.round(Math.abs(Number(car.loan_monthly_payment) || 0) * 100);

  for (let date = input.startDate; date <= input.endDate; date = dayAfter(date)) {
    const month = monthOf(date);
    const daysThisMonth = daysInMonth(month);
    let policyRegularGrossForDate = 0;
    let policyBackedGrossForDate = 0;
    const activePremiums = vehiclePremiums
      .filter((row) => !row.coverage_type || row.coverage_type === "regular")
      .filter((row) => row.effective_start <= date && (!row.effective_end || row.effective_end >= date))
      .sort((a, b) => b.effective_start.localeCompare(a.effective_start) || Number(b.identification || 0) - Number(a.identification || 0));
    const activePdPremiums = vehiclePremiums
      .filter((row) => row.coverage_type === "pd_protect" && row.effective_start <= date && (!row.effective_end || row.effective_end >= date))
      .sort((a, b) => b.effective_start.localeCompare(a.effective_start) || Number(b.identification || 0) - Number(a.identification || 0));
    const activeExpenses = vehicleExpenses.filter((expense) => expenseAppliesOnDate(expense, date));
    const pdExpenses = activeExpenses.filter(isPdProtect);
    const regularExpenses = activeExpenses.filter((expense) => String(expense.category || "").toLowerCase().startsWith("insurance") && !isPdProtect(expense) && !isFerryOrTravel(expense));
    const possibleLoanDuplicates = regularExpenses.filter((expense) => expense.recurring_monthly && loanPaymentCents > 0 && Math.abs(Math.round(amountDollars(expense) * 100) - loanPaymentCents) <= 1);
    const usableRegularExpenses = regularExpenses.filter((expense) => !possibleLoanDuplicates.includes(expense));
    if (possibleLoanDuplicates.length) reviewNotes.add(`Insurance entry #${possibleLoanDuplicates[0].identification} matches the recorded loan installment and was excluded from the insurance estimate pending classification review.`);
    const likelyDuplicateOneTime = usableRegularExpenses.filter((expense) => !expense.recurring_monthly && /monthly\s+insurance/i.test(expenseText(expense)) && usableRegularExpenses.some((recurring) => recurring.recurring_monthly && Math.round(amountDollars(recurring) * 100) === Math.round(amountDollars(expense) * 100)));
    const usableRegularExpensesAfterDedupe = usableRegularExpenses.filter((expense) => !likelyDuplicateOneTime.includes(expense));
    if (likelyDuplicateOneTime.length) reviewNotes.add(`One-time insurance entry #${likelyDuplicateOneTime[0].identification} duplicates a same-amount recurring monthly insurance entry and was excluded from forecast totals pending review.`);

    if (activePremiums.length) {
      const chosen = activePremiums[0];
      policyRegularGrossForDate = Number(chosen.actual_monthly_premium_cents || 0) / 100 / daysThisMonth;
      regularGross += policyRegularGrossForDate;
      policyBackedGrossForDate += policyRegularGrossForDate;
      regularSource = "policy";
      provisional ||= /\bprovisional\b|\b(?:unverified|pending) (?:premium|insurance amount)\b/i.test(chosen.notes || "");
      if (activePremiums.length > 1) reviewNotes.add("Overlapping policy premium records exist. The latest effective record is used once.");
      if (provisional) reviewNotes.add("The selected vehicle-specific premium is provisional and has not been verified against the original policy.");
    } else if (usableRegularExpenses.length) {
      const recurringAmounts = uniqueAmounts(usableRegularExpensesAfterDedupe.filter((expense) => expense.recurring_monthly));
      const oneTimeAmounts = uniqueAmounts(usableRegularExpensesAfterDedupe.filter((expense) => !expense.recurring_monthly));
      regularGross += recurringAmounts.reduce((sum, amount) => sum + amount / daysThisMonth, 0) + oneTimeAmounts.reduce((sum, amount) => sum + amount, 0);
      regularSource = "expense";
      if (regularExpenses.length !== usableRegularExpensesAfterDedupe.length) reviewNotes.add("A possible duplicate or misclassified insurance entry was excluded from the estimate.");
    } else if (!car.purchase_date || date >= car.purchase_date) {
      const vehicleMonthly = Number(car.personal_insurance_monthly) > 0 ? Number(car.personal_insurance_monthly) : DEFAULT_REGULAR_INSURANCE_MONTHLY;
      regularGross += vehicleMonthly / daysThisMonth;
      regularSource = Number(car.personal_insurance_monthly) > 0 ? "vehicle" : "default";
    }

    if (activePdPremiums.length) {
      const chosen = activePdPremiums[0];
      const termMonths = Number(chosen.financing_term_months || 0);
      const policyCostCents = Number(chosen.total_policy_cost_cents ?? 0);
      const creditCostCents = Number(chosen.total_cost_of_credit_cents ?? 0);
      const hasContractTotals = termMonths > 0 && chosen.total_policy_cost_cents != null;
      const policyMonthly = hasContractTotals ? policyCostCents / 100 / termMonths : Number(chosen.actual_monthly_premium_cents || 0) / 100;
      const financingMonthly = hasContractTotals ? creditCostCents / 100 / termMonths : 0;
      const scheduledMonthly = Number(chosen.monthly_installment_cents ?? chosen.actual_monthly_premium_cents ?? 0) / 100;
      const policyDaily = policyMonthly / daysThisMonth;
      const financingDaily = financingMonthly / daysThisMonth;
      pdProtectGross += policyDaily;
      policyBackedGrossForDate += policyDaily;
      pdProtectFinancingCost += financingDaily;
      policyBackedFinancingCost += financingDaily;
      pdProtectScheduledCash += scheduledMonthly / daysThisMonth;
      provisional ||= /\bprovisional\b|\b(?:unverified|pending) (?:premium|insurance amount)\b/i.test(chosen.notes || "");
      if (activePdPremiums.length > 1) reviewNotes.add("Overlapping PD Protect policy records exist. The latest effective record is used once.");
      if (provisional) reviewNotes.add("The selected PD Protect amount is provisional and has not been verified against the policy documents.");
    } else if (pdExpenses.length) {
      const recurringAmounts = uniqueAmounts(pdExpenses.filter((expense) => expense.recurring_monthly));
      const oneTimeAmounts = uniqueAmounts(pdExpenses.filter((expense) => !expense.recurring_monthly));
      pdProtectGross += recurringAmounts.reduce((sum, amount) => sum + amount / daysThisMonth, 0) + oneTimeAmounts.reduce((sum, amount) => sum + amount, 0);
    } else if (!car.purchase_date || date >= car.purchase_date) {
      pdProtectGross += DEFAULT_PD_PROTECT_MONTHLY / daysThisMonth;
    }

    const activeCoverageRecords = vehicleRecords.filter((record) => record.period_start <= date && record.period_end >= date);
    const directOrContractualCoverage = activeCoverageRecords
      .reduce((sum, record) => {
        const amountCents = record.responsibility === "renter"
          ? Number(record.amount_cents || 0)
          : Number(record.reimbursement_expected_cents || 0);
        const periodDays = Math.max(1, Math.floor((dateValue(record.period_end) - dateValue(record.period_start)) / 86_400_000) + 1);
        return sum + amountCents / 100 / periodDays;
      }, 0);
    // These insurance records describe regular policy coverage. PD Protect remains
    // an owner cost unless a separate record explicitly says the renter covers it.
    // A renter/direct record represents only its recorded period amount. Do not
    // silently extend one payment across the full premium or a longer period.
    renterCovered += directOrContractualCoverage;
    policyBackedGross += policyBackedGrossForDate;
    policyBackedRenterCovered += Math.min(policyRegularGrossForDate, directOrContractualCoverage);
  }

  regularGross = roundMoney(regularGross);
  pdProtectGross = roundMoney(pdProtectGross);
  pdProtectFinancingCost = roundMoney(pdProtectFinancingCost);
  pdProtectScheduledCash = roundMoney(pdProtectScheduledCash);
  policyBackedGross = roundMoney(policyBackedGross);
  policyBackedRenterCovered = roundMoney(policyBackedRenterCovered);
  policyBackedFinancingCost = roundMoney(policyBackedFinancingCost);
  const gross = roundMoney(regularGross + pdProtectGross);
  const covered = roundMoney(Math.min(regularGross, renterCovered));
  return { regularGross, pdProtectGross, pdProtectFinancingCost, pdProtectScheduledCash, policyBackedGross, policyBackedRenterCovered, policyBackedFinancingCost, gross, renterCovered: covered, netBusiness: Math.max(0, roundMoney(gross - covered)), provisional, regularSource, reviewNotes: [...reviewNotes] };
}

export function monthlyInsuranceBreakdown(input: {
  car: Car;
  month: string;
  premiums?: VehicleInsurancePremium[];
  records?: InsuranceCoverageRecord[];
  expenses?: Expense[];
}): MonthlyInsuranceBreakdown {
  const [year, monthNumber] = input.month.split("-").map(Number);
  const startDate = `${input.month}-01`;
  const endDate = new Date(Date.UTC(year, monthNumber, 0)).toISOString().slice(0, 10);
  return insuranceBreakdownForDateRange({ ...input, startDate, endDate });
}
