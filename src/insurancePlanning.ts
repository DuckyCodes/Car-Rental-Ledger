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
  regularPolicyFees: number;
  pdProtectGross: number;
  pdProtectFinancingCost: number;
  pdProtectScheduledCash: number;
  policyBackedGross: number;
  policyBackedRenterCovered: number;
  recordedRenterCovered: number;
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
const isFinancingOrCapitalExpense = (expense: Expense) => expense.treatment === "loan_principal" || expense.treatment === "capital" || /finance|loan|principal|interest/i.test(expense.category || "");
const isPdProtect = (expense: Expense) => /pd\s*protect/i.test(expenseText(expense)) && !isFinancingOrCapitalExpense(expense);
const isFerryOrTravel = (expense: Expense) => /ferr(?:y|ies)|travel|transport/i.test(expenseText(expense));

const expenseAppliesOnDate = (expense: Expense, date: string) => {
  if (expense.recurring_monthly) {
    const start = expense.recurring_start_date || expense.date;
    return start <= date && (!expense.recurring_end_date || expense.recurring_end_date >= date);
  }
  return String(expense.date || "") === date;
};

function regularPolicyFeeSchedule(premium: VehicleInsurancePremium) {
  const policyFeeCents = Math.max(0, Number(premium.policy_fee_cents || 0));
  const financedFeeCents = Math.max(0, Number(premium.financed_fees_cents || 0));
  const basePremiumCents = Number(premium.base_premium_cents || 0);
  const referralFeeCents = Math.max(0, Number(premium.referral_fee_cents || 0));
  const disclosedTotalCents = Number(premium.total_policy_cost_cents || 0);
  const totalReconciles = premium.base_premium_cents != null
    && premium.total_policy_cost_cents != null
    && Math.abs(disclosedTotalCents - basePremiumCents - referralFeeCents - policyFeeCents) <= 1;
  const financedFeesReconcile = financedFeeCents === 0 || (
    premium.financed_principal_cents != null
    && premium.total_policy_cost_cents != null
    && Math.abs(Number(premium.financed_principal_cents) - disclosedTotalCents - financedFeeCents) <= 1
  );
  const policyPeriodDays = premium.effective_end
    ? Math.floor((dateValue(premium.effective_end) - dateValue(premium.effective_start)) / 86_400_000) + 1
    : 0;
  const policyPeriodMonths = policyPeriodDays > 0
    ? Math.max(1, Math.round(policyPeriodDays / (365.2425 / 12)))
    : 0;
  const monthlyPremiumCents = Number(premium.actual_monthly_premium_cents || 0);
  const premiumScheduleReconciles = policyPeriodMonths > 0 && monthlyPremiumCents > 0
    && Math.abs(monthlyPremiumCents * policyPeriodMonths - basePremiumCents) <= policyPeriodMonths;
  if (!totalReconciles || !financedFeesReconcile || !premiumScheduleReconciles || policyPeriodMonths <= 0) return null;
  return { policyPeriodMonths, totalFeeCents: policyFeeCents + financedFeeCents };
}

function regularPolicyFeeForDate(premium: VehicleInsurancePremium, date: string) {
  const schedule = regularPolicyFeeSchedule(premium);
  const end = String(premium.effective_end || "");
  if (!schedule || !schedule.totalFeeCents || date < premium.effective_start || date > end) return 0;
  const monthlyCents = Math.floor(schedule.totalFeeCents / schedule.policyPeriodMonths);
  const remainderCents = schedule.totalFeeCents - monthlyCents * schedule.policyPeriodMonths;
  const month = monthOf(date);
  const days = daysInMonth(month);
  const ordinaryDailyFee = monthlyCents / 100 / days;
  if (remainderCents === 0 || month !== monthOf(end)) return ordinaryDailyFee;
  const finalMonthStart = month + "-01";
  const activeStart = premium.effective_start > finalMonthStart ? premium.effective_start : finalMonthStart;
  const activeDays = Math.floor((dateValue(end) - dateValue(activeStart)) / 86_400_000) + 1;
  return ordinaryDailyFee + remainderCents / 100 / activeDays;
}

const normalizedText = (value: unknown) => String(value || "").trim().toLowerCase().replace(/\s+/g, " ");

export function regularPolicyFeeMonthlyEquivalent(premium: VehicleInsurancePremium) {
  const schedule = regularPolicyFeeSchedule(premium);
  return schedule ? roundMoney(schedule.totalFeeCents / 100 / schedule.policyPeriodMonths) : 0;
}

/** Equal expense fields cannot prove duplication, so retain every row and flag candidates. */
export function hasPotentiallyDuplicateInsuranceExpenseRecords(expenses: Expense[]) {
  const counts = new Map<string, number>();
  for (const expense of expenses) {
    const key = [
      expense.vehicle_identification ?? "unassigned",
      expense.rental_identification ?? "unlinked",
      expense.entity_identification ?? "unassigned-entity",
      expense.account_identification ?? "unassigned-account",
      normalizedText(expense.category),
      normalizedText(expense.description),
      normalizedText(expense.vendor),
      normalizedText(expense.treatment),
      normalizedText(expense.receipt_path),
      normalizedText(expense.notes),
      Math.round(amountDollars(expense) * 100),
      expense.date || "",
      expense.incurred_date || "",
      expense.recurring_monthly ? "recurring" : "one-time",
      expense.recurring_start_date || "",
      expense.recurring_end_date || "",
      expense.tax_amount_cents ?? "",
      normalizedText(expense.tax_treatment),
      normalizedText(expense.input_tax_credit_status),
      normalizedText(expense.accounting_review_status),
      expense.gst_amount_cents ?? "",
      expense.pst_amount_cents ?? "",
    ].join("|");
    const count = (counts.get(key) || 0) + 1;
    if (count > 1) return true;
    counts.set(key, count);
  }
  return false;
}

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
  let regularPolicyFees = 0;
  let pdProtectGross = 0;
  let pdProtectFinancingCost = 0;
  let pdProtectScheduledCash = 0;
  let policyBackedGross = 0;
  let policyBackedRenterCovered = 0;
  let recordedRenterCovered = 0;
  let policyBackedFinancingCost = 0;
  let renterCovered = 0;
  let provisional = false;
  let usedDefaultRegularInsurance = false;
  let usedDefaultPdProtect = false;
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
    let recordedRegularGrossForDate = 0;
    const activePremiums = vehiclePremiums
      .filter((row) => !row.coverage_type || row.coverage_type === "regular")
      .filter((row) => row.effective_start <= date && (!row.effective_end || row.effective_end >= date))
      .sort((a, b) => b.effective_start.localeCompare(a.effective_start) || Number(b.identification || 0) - Number(a.identification || 0));
    const activePdPremiums = vehiclePremiums
      .filter((row) => row.coverage_type === "pd_protect" && row.effective_start <= date && (!row.effective_end || row.effective_end >= date))
      .sort((a, b) => b.effective_start.localeCompare(a.effective_start) || Number(b.identification || 0) - Number(a.identification || 0));
    const activeExpenses = vehicleExpenses.filter((expense) => expenseAppliesOnDate(expense, date));
    const pdExpenses = activeExpenses.filter(isPdProtect);
    const financeClassifiedInsuranceEntries = activeExpenses.filter((expense) => String(expense.category || "").toLowerCase().startsWith("insurance") && isFinancingOrCapitalExpense(expense));
    const pdFinanceEntries = activeExpenses.filter((expense) => /pd\s*protect/i.test(expenseText(expense)) && isFinancingOrCapitalExpense(expense));
    if (financeClassifiedInsuranceEntries.length || pdFinanceEntries.length) {
      const entry = financeClassifiedInsuranceEntries[0] || pdFinanceEntries[0];
      reviewNotes.add(`Finance-classified insurance entry #${entry.identification} is excluded from premium expense; scheduled cash and financing costs remain separate.`);
    }
    const regularExpenses = activeExpenses.filter((expense) => String(expense.category || "").toLowerCase().startsWith("insurance") && !isPdProtect(expense) && !isFinancingOrCapitalExpense(expense) && !isFerryOrTravel(expense));
    const ambiguousPdFinancingEntries = pdExpenses.filter((expense) =>
      !isFinancingOrCapitalExpense(expense) && /\b(?:finance|financing|loan|principal|interest)\b/i.test(expenseText(expense)),
    );
    if (ambiguousPdFinancingEntries.length) {
      const ids = ambiguousPdFinancingEntries.map((expense) => `#${expense.identification}`).join(", ");
      reviewNotes.add(`PD Protect insurance record${ambiguousPdFinancingEntries.length === 1 ? "" : "s"} ${ids} mention financing in the description but are classified as insurance. Their recorded amounts remain included for their recorded dates only; verify whether they are premium or financing charges. No payment is implied.`);
      provisional = true;
    }
    const possibleLoanDuplicates = regularExpenses.filter((expense) => expense.recurring_monthly && loanPaymentCents > 0 && Math.abs(Math.round(amountDollars(expense) * 100) - loanPaymentCents) <= 1);
    if (possibleLoanDuplicates.length) reviewNotes.add(`Insurance entry #${possibleLoanDuplicates[0].identification} matches the recorded loan installment. It remains included until its classification is verified.`);
    const likelyDuplicateOneTime = regularExpenses.filter((expense) => !expense.recurring_monthly && /monthly\s+insurance/i.test(expenseText(expense)) && regularExpenses.some((recurring) => recurring.recurring_monthly && Math.round(amountDollars(recurring) * 100) === Math.round(amountDollars(expense) * 100)));
    if (likelyDuplicateOneTime.length) reviewNotes.add(`One-time insurance entry #${likelyDuplicateOneTime[0].identification} matches a recurring amount. Both records remain included pending source reconciliation.`);
    if (hasPotentiallyDuplicateInsuranceExpenseRecords([...pdExpenses, ...regularExpenses])) reviewNotes.add("Insurance entries with identical source details remain included pending confirmation that they are duplicate records.");

    if (activePremiums.length) {
      const chosen = activePremiums[0];
      policyRegularGrossForDate = Number(chosen.actual_monthly_premium_cents || 0) / 100 / daysThisMonth;
      recordedRegularGrossForDate = policyRegularGrossForDate;
      regularGross += policyRegularGrossForDate;
      const scheduledDailyPolicyFee = regularPolicyFeeForDate(chosen, date);
      if (scheduledDailyPolicyFee > 0) {
        regularPolicyFees += scheduledDailyPolicyFee;
        policyBackedGrossForDate += scheduledDailyPolicyFee;
      } else if (Number(chosen.policy_fee_cents || 0) > 0 || Number(chosen.financed_fees_cents || 0) > 0) {
        reviewNotes.add("Fees on premium record #" + String(chosen.identification ?? "unknown") + " were not added to insurance cost because the disclosed premium, policy totals, or financing totals do not reconcile.");
      }
      policyBackedGrossForDate += policyRegularGrossForDate;
      regularSource = "policy";
      provisional ||= /\bprovisional\b|\b(?:unverified|pending) (?:premium|insurance amount)\b/i.test(chosen.notes || "");
      if (activePremiums.length > 1) reviewNotes.add("Overlapping policy premium records exist. The latest effective record is used once.");
      if (provisional) reviewNotes.add("The selected vehicle-specific premium is provisional and has not been verified against the original policy.");
    } else if (regularExpenses.length) {
      const recurringAmounts = regularExpenses.filter((expense) => expense.recurring_monthly).map(amountDollars);
      const oneTimeAmounts = regularExpenses.filter((expense) => !expense.recurring_monthly).map(amountDollars);
      const vehicleMonthly = Number(car.personal_insurance_monthly) || 0;
      const recurringMonthly = recurringAmounts.reduce((sum, amount) => sum + amount, 0);
      if (vehicleMonthly > 0 && recurringAmounts.length && Math.abs(Math.round(vehicleMonthly * 100) - Math.round(recurringMonthly * 100)) > 1) {
        const ids = regularExpenses.filter((expense) => expense.recurring_monthly).map((expense) => `#${expense.identification}`).join(", ");
        const oneTimePd = pdExpenses.filter((expense) => !expense.recurring_monthly);
        const oneTimeNote = oneTimePd.length
          ? ` A separate one-time PD Protect record${oneTimePd.length === 1 ? "" : "s"} ${oneTimePd.map((expense) => `#${expense.identification}`).join(", ")} is not treated as a monthly premium.`
          : "";
        reviewNotes.add(`Vehicle #${car.identification} insurance field is $${vehicleMonthly.toFixed(2)}/month, while recurring insurance expense record${regularExpenses.filter((expense) => expense.recurring_monthly).length === 1 ? "" : "s"} ${ids} total $${recurringMonthly.toFixed(2)}/month. The selected period uses the dated expense records; verify the policy source before changing either amount.${oneTimeNote}`);
        provisional = true;
      }
      recordedRegularGrossForDate = recurringAmounts.reduce((sum, amount) => sum + amount / daysThisMonth, 0) + oneTimeAmounts.reduce((sum, amount) => sum + amount, 0);
      regularGross += recordedRegularGrossForDate;
      regularSource = "expense";
    } else if (!car.purchase_date || date >= car.purchase_date) {
      const vehicleMonthly = Number(car.personal_insurance_monthly) > 0 ? Number(car.personal_insurance_monthly) : DEFAULT_REGULAR_INSURANCE_MONTHLY;
      regularGross += vehicleMonthly / daysThisMonth;
      regularSource = Number(car.personal_insurance_monthly) > 0 ? "vehicle" : "default";
      if (regularSource === "default") usedDefaultRegularInsurance = true;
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
      const recurringAmounts = pdExpenses.filter((expense) => expense.recurring_monthly).map(amountDollars);
      const oneTimeAmounts = pdExpenses.filter((expense) => !expense.recurring_monthly).map(amountDollars);
      pdProtectGross += recurringAmounts.reduce((sum, amount) => sum + amount / daysThisMonth, 0) + oneTimeAmounts.reduce((sum, amount) => sum + amount, 0);
    } else if (!car.purchase_date || date >= car.purchase_date) {
      pdProtectGross += DEFAULT_PD_PROTECT_MONTHLY / daysThisMonth;
      usedDefaultPdProtect = true;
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
    recordedRenterCovered += Math.min(recordedRegularGrossForDate, directOrContractualCoverage);
    policyBackedGross += policyBackedGrossForDate;
    policyBackedRenterCovered += Math.min(policyRegularGrossForDate, directOrContractualCoverage);
  }

  regularGross = roundMoney(regularGross);
  regularPolicyFees = roundMoney(regularPolicyFees);
  pdProtectGross = roundMoney(pdProtectGross);
  pdProtectFinancingCost = roundMoney(pdProtectFinancingCost);
  pdProtectScheduledCash = roundMoney(pdProtectScheduledCash);
  policyBackedGross = roundMoney(policyBackedGross);
  policyBackedRenterCovered = roundMoney(policyBackedRenterCovered);
  recordedRenterCovered = roundMoney(recordedRenterCovered);
  policyBackedFinancingCost = roundMoney(policyBackedFinancingCost);
  const gross = roundMoney(regularGross + regularPolicyFees + pdProtectGross);
  const covered = roundMoney(Math.min(regularGross, renterCovered));
  if (usedDefaultRegularInsurance) {
    provisional = true;
    reviewNotes.add("The regular insurance total includes the $337.82/month planning fallback for days without a verified vehicle premium or recorded insurance expense. It is not a confirmed historical payment.");
  }
  if (usedDefaultPdProtect) {
    provisional = true;
    reviewNotes.add("The PD Protect total includes the $78.05/month planning fallback where no effective vehicle policy or expense is recorded. It is not a confirmed historical payment.");
  }
  return { regularGross, regularPolicyFees, pdProtectGross, pdProtectFinancingCost, pdProtectScheduledCash, policyBackedGross, policyBackedRenterCovered, recordedRenterCovered, policyBackedFinancingCost, gross, renterCovered: covered, netBusiness: Math.max(0, roundMoney(gross - covered)), provisional, regularSource, reviewNotes: [...reviewNotes] };
}

export function withCommercialInsuranceAdjustment(base: MonthlyInsuranceBreakdown, adjustment: number): MonthlyInsuranceBreakdown {
  if (adjustment <= 0) return base;
  const regularGross = roundMoney(base.regularGross + adjustment);
  const gross = roundMoney(regularGross + base.regularPolicyFees + base.pdProtectGross);
  const renterCovered = roundMoney(Math.min(regularGross, base.renterCovered));
  return { ...base, regularGross, gross, renterCovered, netBusiness: Math.max(0, roundMoney(gross - renterCovered)) };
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
