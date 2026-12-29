import type { Car, Expense } from "./model";
import type { MonthlyInsuranceBreakdown, VehicleInsurancePremium } from "./insurancePlanning";

export type MonthlyVehicleCommitment = {
  vehicleIdentification: number;
  vehicleName: string;
  month: string;
  insuranceReferenceMonth: string;
  loanPayment: number;
  loanPrincipal: number;
  loanInterest: number;
  loanSplitMonth: string | null;
  regularInsuranceGross: number;
  regularPolicyFees: number;
  pdProtectPremium: number;
  insuranceGross: number;
  renterCoveredInsurance: number;
  netOwnerInsurance: number;
  insuranceCashPlanning: number;
  pdProtectScheduledCash: number;
  pdProtectFinancingInterest: number;
  regularPolicyFeeEquivalent: number;
  recurringExpenses: { identification: number; label: string; amount: number; scheduledStartDate: string | null; endDate: string | null; possibleDuplicateSourceIds: number[] }[];
  grossScheduledCommitment: number;
  totalScheduledOwnerCommitment: number;
  provisionalInsurance: boolean;
  insuranceReviewNotes: string[];
};

type LoanBreakdown = { payment: number; principal: number; interest: number };

const roundMoney = (amount: number) => Math.round((Math.abs(amount) + 1e-9) * 100) / 100;
const monthAtOffset = (month: string, offset: number) => {
  const [year, monthNumber] = month.split("-").map(Number);
  return new Date(Date.UTC(year, monthNumber - 1 + offset, 1)).toISOString().slice(0, 7);
};
const monthBounds = (month: string) => {
  const [year, monthNumber] = month.split("-").map(Number);
  return {
    start: `${month}-01`,
    end: new Date(Date.UTC(year, monthNumber, 0)).toISOString().slice(0, 10),
  };
};
const isInsuranceExpense = (expense: Expense) => /insurance|pd\s*protect/i.test(`${expense.category || ""} ${expense.description || ""}`);
const isFinanceExpense = (expense: Expense) => expense.treatment === "loan_principal" || expense.treatment === "capital"
  || /finance|loan|principal|interest/i.test(`${expense.category || ""} ${expense.description || ""}`);
const recurringExpenseAmount = (expense: Expense, month: string, expenseAppliesToMonth: (expense: Expense, month: string) => boolean) => {
  if (!expense.recurring_monthly || !expenseAppliesToMonth(expense, month) || isInsuranceExpense(expense) || isFinanceExpense(expense)) return 0;
  return roundMoney(Math.abs(Number(expense.amount) || 0));
};

export function unallocatedMonthlyCommitments(expenses: Expense[], month: string, expenseAppliesToMonth: (expense: Expense, month: string) => boolean) {
  return roundMoney(unallocatedMonthlyCommitmentRows(expenses, month, expenseAppliesToMonth)
    .reduce((sum, expense) => sum + expense.amount, 0));
}

export function unallocatedMonthlyCommitmentRows(expenses: Expense[], month: string, expenseAppliesToMonth: (expense: Expense, month: string) => boolean) {
  return expenses.filter((expense) => expense.vehicle_identification == null)
    .map((expense) => ({
      identification: expense.identification,
      label: expense.description || expense.category || "Recurring expense",
      amount: recurringExpenseAmount(expense, month, expenseAppliesToMonth),
    }))
    .filter((expense) => expense.amount > 0);
}

function commitmentReferenceMonth(input: {
  car: Car;
  month: string;
  premiums: VehicleInsurancePremium[];
  expenses: Expense[];
  expenseAppliesToMonth: (expense: Expense, month: string) => boolean;
}) {
  const target = monthBounds(input.month);
  const relevantPremiums = input.premiums.filter((premium) => Number(premium.vehicle_identification) === input.car.identification
    && premium.effective_start <= target.end && (!premium.effective_end || premium.effective_end >= target.start));
  const relevantRecurringInsurance = input.expenses.filter((expense) => expense.vehicle_identification === input.car.identification
    && Boolean(expense.recurring_monthly) && isInsuranceExpense(expense)
    && input.expenseAppliesToMonth(expense, input.month));
  const nextMonth = monthAtOffset(input.month, 1);
  const acquiredPartwayThroughMonth = Boolean(input.car.purchase_date
    && input.car.purchase_date > target.start
    && input.car.purchase_date <= target.end);
  if (acquiredPartwayThroughMonth) return nextMonth;
  const upcomingRecurringStart = input.expenses.some((expense) => expense.vehicle_identification === input.car.identification
    && Boolean(expense.recurring_monthly)
    && (expense.recurring_start_date || expense.date).slice(0, 7) > input.month
    && (expense.recurring_start_date || expense.date).slice(0, 7) <= nextMonth
    && input.expenseAppliesToMonth(expense, nextMonth));
  const hasPartialPremium = relevantPremiums.some((premium) => premium.effective_start > target.start
    || Boolean(premium.effective_end && premium.effective_end < target.end));
  const hasPartialRecurringStart = relevantRecurringInsurance.some((expense) => {
    const starts = expense.recurring_start_date || expense.date;
    return starts.slice(0, 7) === input.month && starts > target.start;
  });
  if (upcomingRecurringStart) return nextMonth;
  if (!hasPartialPremium && !hasPartialRecurringStart) return input.month;
  const nextBounds = monthBounds(nextMonth);
  const nextMonthPremiums = input.premiums.filter((premium) => Number(premium.vehicle_identification) === input.car.identification
    && premium.effective_start <= nextBounds.end && (!premium.effective_end || premium.effective_end >= nextBounds.start));
  const nextMonthInsuranceExpenses = input.expenses.filter((expense) => expense.vehicle_identification === input.car.identification
    && Boolean(expense.recurring_monthly) && isInsuranceExpense(expense) && input.expenseAppliesToMonth(expense, nextMonth));
  const nextMonthPolicyCoversWholeMonth = nextMonthPremiums.length === 0 || nextMonthPremiums.some((premium) => premium.effective_start <= nextBounds.start
    && (!premium.effective_end || premium.effective_end >= nextBounds.end));
  const nextMonthRecurringInsuranceCoversWholeMonth = nextMonthInsuranceExpenses.every((expense) => {
    const starts = expense.recurring_start_date || expense.date;
    return starts <= nextBounds.start && (!expense.recurring_end_date || expense.recurring_end_date >= nextBounds.end);
  });
  const nextMonthFullyCovered = nextMonthPolicyCoversWholeMonth && nextMonthRecurringInsuranceCoversWholeMonth;
  return nextMonthFullyCovered ? nextMonth : input.month;
}

function policyFeeMonthlyEquivalent(premiums: VehicleInsurancePremium[], vehicleIdentification: number, month: string) {
  const active = premiums
    .filter((premium) => Number(premium.vehicle_identification) === vehicleIdentification)
    .filter((premium) => !premium.coverage_type || premium.coverage_type === "regular")
    .filter((premium) => premium.effective_start <= `${month}-31` && (!premium.effective_end || premium.effective_end >= `${month}-01`))
    .filter((premium) => Number(premium.policy_fee_cents || 0) > 0 && premium.effective_end)
    .sort((a, b) => b.effective_start.localeCompare(a.effective_start) || Number(b.identification || 0) - Number(a.identification || 0));
  const selected = active[0];
  if (!selected?.effective_end) return 0;
  const coveredDays = Math.floor((Date.parse(`${selected.effective_end}T00:00:00Z`) - Date.parse(`${selected.effective_start}T00:00:00Z`)) / 86_400_000) + 1;
  if (coveredDays <= 0) return 0;
  const coveredMonths = Math.max(1, Math.round(coveredDays / (365.2425 / 12)));
  const basePremiumCents = Number(selected.base_premium_cents || 0);
  const totalPolicyCostCents = Number(selected.total_policy_cost_cents || 0);
  const referralFeeCents = Number(selected.referral_fee_cents || 0);
  const policyFeeCents = Number(selected.policy_fee_cents || 0);
  const financedFeeCents = Number(selected.financed_fees_cents || 0);
  const totalReconciles = Math.abs(totalPolicyCostCents - basePremiumCents - referralFeeCents - policyFeeCents) <= 1;
  const financingReconciles = financedFeeCents === 0
    || (selected.financed_principal_cents != null
      && Math.abs(Number(selected.financed_principal_cents) - totalPolicyCostCents - financedFeeCents) <= 1);
  const premiumReconciles = Math.abs(Number(selected.actual_monthly_premium_cents || 0) * coveredMonths - basePremiumCents) <= coveredMonths;
  if (selected.base_premium_cents == null || selected.total_policy_cost_cents == null || !totalReconciles || !financingReconciles || !premiumReconciles) return 0;
  return roundMoney((policyFeeCents + financedFeeCents) / 100 / coveredMonths);
}

export function buildMonthlyVehicleCommitments(input: {
  cars: Car[];
  expenses: Expense[];
  insurancePremiums?: VehicleInsurancePremium[];
  month: string;
  vehicleFilter?: string | number;
  insuranceFor: (car: Car, month: string) => MonthlyInsuranceBreakdown;
  loanFor: (car: Car, month: string) => LoanBreakdown;
  expenseAppliesToMonth: (expense: Expense, month: string) => boolean;
  isManualFinanceEntry?: (expense: Expense) => boolean;
}): MonthlyVehicleCommitment[] {
  const vehicleId = input.vehicleFilter == null || input.vehicleFilter === "all" || input.vehicleFilter === ""
    ? null
    : Number(input.vehicleFilter);
  return input.cars
    .filter((car) => vehicleId == null || car.identification === vehicleId)
    .map((car) => {
      const insuranceMonth = commitmentReferenceMonth({ car, month: input.month, premiums: input.insurancePremiums || [], expenses: input.expenses, expenseAppliesToMonth: input.expenseAppliesToMonth });
      const insurance = input.insuranceFor(car, insuranceMonth);
      const selectedLoan = input.loanFor(car, input.month);
      let loanSplit = selectedLoan;
      let loanSplitMonth: string | null = selectedLoan.payment > 0 ? input.month : null;
      if (!loanSplitMonth) {
        for (let offset = 1; offset <= 24; offset++) {
          const candidate = monthAtOffset(input.month, offset);
          const candidateLoan = input.loanFor(car, candidate);
          if (candidateLoan.payment > 0) {
            loanSplit = candidateLoan;
            loanSplitMonth = candidate;
            break;
          }
        }
      }
      const recurringExpenses = input.expenses
        .filter((expense) => expense.vehicle_identification === car.identification && Boolean(expense.recurring_monthly))
        .filter((expense) => input.expenseAppliesToMonth(expense, insuranceMonth))
        .filter((expense) => !isInsuranceExpense(expense))
        .filter((expense) => !isFinanceExpense(expense) && !input.isManualFinanceEntry?.(expense))
        .map((expense) => ({
          identification: expense.identification,
          label: expense.description || expense.category || "Recurring expense",
          amount: roundMoney(Math.abs(Number(expense.amount) || 0)),
          scheduledStartDate: expense.recurring_start_date || null,
          endDate: expense.recurring_end_date || null,
          possibleDuplicateSourceIds: [] as number[],
        }))
        .filter((expense) => expense.amount > 0);
      const recurringBySignature = new Map<string, typeof recurringExpenses>();
      for (const row of recurringExpenses) {
        const source = input.expenses.find((expense) => expense.identification === row.identification);
        if (!source) continue;
        const signature = [
          source.vehicle_identification,
          String(source.category || "").trim().toLowerCase(),
          String(source.description || "").trim().toLowerCase(),
          Math.round(Math.abs(Number(source.amount) || 0) * 100),
          source.recurring_start_date || source.date,
          source.recurring_end_date || "",
        ].join("|");
        const group = recurringBySignature.get(signature) || [];
        group.push(row);
        recurringBySignature.set(signature, group);
      }
      for (const group of recurringBySignature.values()) {
        if (group.length < 2) continue;
        for (const row of group) row.possibleDuplicateSourceIds = group.filter((candidate) => candidate.identification !== row.identification).map((candidate) => candidate.identification);
      }
      const feeEquivalent = policyFeeMonthlyEquivalent(input.insurancePremiums || [], car.identification, input.month);
      const pdScheduledCash = roundMoney(insurance.pdProtectScheduledCash || insurance.pdProtectGross);
      // Replace the PD Protect premium recognition with its scheduled installment
      // for cash planning. They describe the same policy obligation and must not be added together.
      const netInsuranceCashPlanning = roundMoney(Math.max(0, insurance.netBusiness + pdScheduledCash - insurance.pdProtectGross));
      const loanEffectiveStart = String(car.loan_first_payment_date || car.loan_start_date || "").slice(0, 7);
      const loanMaturity = String(car.loan_maturity_date || "").slice(0, 7);
      // If no installment is due in the selected month, the monthly plan uses
      // the next configured installment. Gate the amount against that same month.
      const loanPlanningMonth = loanSplitMonth || input.month;
      const loanActiveInMonth = (!loanEffectiveStart || loanPlanningMonth >= loanEffectiveStart) && (!loanMaturity || loanPlanningMonth <= loanMaturity);
      const contractualMonthlyPayment = Number(car.loan_monthly_payment || 0);
      const loanPayment = roundMoney(Math.max(0, loanActiveInMonth ? contractualMonthlyPayment || loanSplit.payment : 0));
      const totalScheduledOwnerCommitment = roundMoney(
        loanPayment + netInsuranceCashPlanning + recurringExpenses.reduce((sum, expense) => sum + expense.amount, 0),
      );
      const grossScheduledCommitment = roundMoney(totalScheduledOwnerCommitment + insurance.renterCovered);
      return {
        vehicleIdentification: car.identification,
        vehicleName: car.name,
        month: input.month,
        insuranceReferenceMonth: insuranceMonth,
        loanPayment,
        loanPrincipal: roundMoney(Math.max(0, loanSplit.principal)),
        loanInterest: roundMoney(Math.max(0, loanSplit.interest)),
        loanSplitMonth,
        regularInsuranceGross: roundMoney(insurance.regularGross),
        regularPolicyFees: roundMoney(insurance.regularPolicyFees),
        pdProtectPremium: roundMoney(insurance.pdProtectGross),
        insuranceGross: roundMoney(insurance.gross),
        renterCoveredInsurance: roundMoney(insurance.renterCovered),
        netOwnerInsurance: roundMoney(insurance.netBusiness),
        insuranceCashPlanning: netInsuranceCashPlanning,
        pdProtectScheduledCash: pdScheduledCash,
        pdProtectFinancingInterest: roundMoney(insurance.pdProtectFinancingCost || 0),
        regularPolicyFeeEquivalent: feeEquivalent,
        recurringExpenses,
        grossScheduledCommitment,
        totalScheduledOwnerCommitment,
        provisionalInsurance: insurance.provisional,
        insuranceReviewNotes: insurance.reviewNotes,
      };
    });
}
