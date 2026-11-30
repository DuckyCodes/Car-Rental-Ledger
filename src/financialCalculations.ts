import type { Car, Expense } from "./model";
import { num, monthKey } from "./model";

export type LoanBreakdown = {
  payment: number;
  principal: number;
  interest: number;
};

const toCents = (value: number) => Math.round((Number.isFinite(value) ? value : 0) * 100);
const fromCents = (value: number) => value / 100;
const monthAt = (month: string, offset: number) => {
  const [year, monthNumber] = month.split("-").map(Number);
  const date = new Date(year, monthNumber - 1 + offset, 1, 12);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
};
export const isInsuranceReimbursement = (expense: Expense) =>
  String(expense.category || "").toLowerCase().includes("reimbursement") &&
  String(expense.category || "").toLowerCase().includes("insurance");

export const isInsuranceExpense = (expense: Expense) =>
  String(expense.category || "").toLowerCase().startsWith("insurance");

export const isExtraPrincipalEntry = (expense: Expense) =>
  String(expense.category || "").toLowerCase().includes("extra finance") ||
  String(expense.category || "").toLowerCase().includes("extra principal");

export const isManualFinanceEntry = (expense: Expense) => {
  if (isInsuranceReimbursement(expense)) return false;
  const category = String(expense.category || "").toLowerCase();
  return (
    category.includes("finance") ||
    category.includes("loan") ||
    expense.treatment === "loan_principal"
  );
};

export const isManualPrincipalEntry = (expense: Expense) =>
  isManualFinanceEntry(expense) &&
  (String(expense.category || "").toLowerCase().includes("principal") ||
    expense.treatment === "loan_principal");

export const isManualInterestEntry = (expense: Expense) =>
  isManualFinanceEntry(expense) &&
  String(expense.category || "").toLowerCase().includes("interest");

export const isManualFullPaymentEntry = (expense: Expense) =>
  isManualFinanceEntry(expense) &&
  (() => {
    const category = String(expense.category || "").toLowerCase();
    return (
      category.includes("full payment") ||
      (!category.includes("principal") &&
        !category.includes("interest") &&
        !isExtraPrincipalEntry(expense))
    );
  })();

export const amountCents = (expense: Expense) => Math.abs(toCents(num(expense.amount)));
export const netInsuranceCost = (insuranceExpense: number, reimbursements: number) =>
  Math.round((insuranceExpense - reimbursements) * 100) / 100;

export const allocateAmountByDays = (
  amount: number,
  periodDays: number,
  totalDays: number,
) =>
  totalDays > 0 && periodDays > 0
    ? (amount * Math.min(periodDays, totalDays)) / totalDays
    : 0;

export const rentalDaysWithinMonth = (
  startDate: string,
  endDate: string,
  month: string,
) => {
  const monthStart = `${month}-01`;
  const nextMonth = monthAt(month, 1);
  const nextMonthStart = `${nextMonth}-01`;
  if (endDate < monthStart || startDate >= nextMonthStart) return 0;
  const overlapStart = startDate > monthStart ? startDate : monthStart;
  const overlapEnd = endDate < nextMonthStart ? endDate : nextMonthStart;
  const days = Math.floor(
    (Date.parse(`${overlapEnd}T00:00:00Z`) -
      Date.parse(`${overlapStart}T00:00:00Z`)) /
      86400000,
  );
  return days > 0
    ? days
    : startDate === endDate &&
        startDate >= monthStart &&
        startDate < nextMonthStart
      ? 1
      : 0;
};

export const treatmentForExpenseCategory = (
  category: string,
  previousCategory: string,
  currentTreatment: string,
) => {
  if (category === "Reimbursement — insurance received")
    return "insurance_reimbursement";
  const normalized = category.toLowerCase();
  const wasSemanticPrincipal =
    previousCategory.toLowerCase().includes("finance payment") &&
    previousCategory.toLowerCase().includes("principal");
  if (normalized.includes("finance payment") && normalized.includes("principal"))
    return "loan_principal";
  if (
    currentTreatment === "insurance_reimbursement" ||
    (currentTreatment === "loan_principal" && wasSemanticPrincipal)
  )
    return "operating";
  return currentTreatment;
};

export const isLoanConfigured = (car: Car) =>
  num(car.loan_original_amount) > 0 &&
  num(car.loan_term_months) > 0 &&
  Boolean(car.loan_start_date);

export const loanMonthlyPayment = (car: Car) => {
  const principal = Math.max(0, num(car.loan_original_amount));
  const term = Math.max(0, Math.floor(num(car.loan_term_months)));
  if (!principal || !term) return 0;
  if (num(car.loan_monthly_payment) > 0) return num(car.loan_monthly_payment);
  const statedInterest = Math.max(0, num(car.loan_total_interest));
  if (statedInterest > 0) return (principal + statedInterest) / term;
  const monthlyRate = Math.max(0, num(car.loan_annual_interest_rate)) / 1200;
  return monthlyRate === 0
    ? principal / term
    : (principal * monthlyRate) / (1 - Math.pow(1 + monthlyRate, -term));
};

export const loanMonthlyRate = (car: Car) => {
  const principal = Math.max(0, num(car.loan_original_amount));
  const term = Math.max(0, Math.floor(num(car.loan_term_months)));
  const statedInterest = Math.max(0, num(car.loan_total_interest));
  if (
    !principal ||
    !term ||
    statedInterest <= 0 ||
    num(car.loan_monthly_payment) > 0
  )
    return Math.max(0, num(car.loan_annual_interest_rate)) / 1200;

  const targetPayment = loanMonthlyPayment(car);
  const paymentAtRate = (rate: number) =>
    rate === 0
      ? principal / term
      : (principal * rate) / (1 - Math.pow(1 + rate, -term));
  let low = 0;
  let high = 1;
  while (paymentAtRate(high) < targetPayment && high < 1024) high *= 2;
  for (let index = 0; index < 100; index += 1) {
    const middle = (low + high) / 2;
    if (paymentAtRate(middle) < targetPayment) low = middle;
    else high = middle;
  }
  return (low + high) / 2;
};

const loanRowsForMonth = (
  car: Car,
  expenses: Expense[],
  month: string,
  startingBalanceCents: number,
  isMaturityMonth: boolean,
): { breakdown: LoanBreakdown; endingBalanceCents: number } => {
  const monthlyRate = loanMonthlyRate(car);
  const balance = startingBalanceCents;
  const accruedInterest = Math.min(
    balance,
    Math.max(0, Math.round(balance * monthlyRate)),
  );
  const regularPayment = toCents(loanMonthlyPayment(car));
  const records = expenses.filter(
    (expense) =>
      expense.vehicle_identification === car.identification &&
      expense.date >= String(car.loan_start_date || "") &&
      (expense.recurring_monthly
        ? expense.date <= month + "-31"
        : monthKey(expense.date) === month) &&
      isManualFinanceEntry(expense),
  );
  const fullPayments = records.filter(isManualFullPaymentEntry);
  const principalRecords = records.filter(
    (expense) => isManualPrincipalEntry(expense) && !isExtraPrincipalEntry(expense),
  );
  const interestRecords = records.filter(isManualInterestEntry);
  const extraRecords = records.filter(isExtraPrincipalEntry);

  let interestCents = accruedInterest;
  let scheduledPrincipalCents = isMaturityMonth
    ? balance
    : Math.min(balance, Math.max(0, regularPayment - accruedInterest));

  if (fullPayments.length > 0) {
    const paid = fullPayments.reduce((sum, expense) => sum + amountCents(expense), 0);
    interestCents = Math.min(paid, accruedInterest);
    scheduledPrincipalCents = Math.min(balance, Math.max(0, paid - interestCents));
  } else {
    if (principalRecords.length > 0) {
      scheduledPrincipalCents = Math.min(
        balance,
        principalRecords.reduce((sum, expense) => sum + amountCents(expense), 0),
      );
    }
    if (interestRecords.length > 0) {
      interestCents = interestRecords.reduce(
        (sum, expense) => sum + amountCents(expense),
        0,
      );
    }
  }

  const extraPrincipalCents = Math.min(
    Math.max(0, balance - scheduledPrincipalCents),
    extraRecords.reduce((sum, expense) => sum + amountCents(expense), 0),
  );
  const principalCents = scheduledPrincipalCents + extraPrincipalCents;
  return {
    breakdown: {
      payment: fromCents(principalCents + interestCents),
      principal: fromCents(principalCents),
      interest: fromCents(interestCents),
    },
    endingBalanceCents: Math.max(0, balance - principalCents),
  };
};

export const loanBreakdownThroughMonth = (
  car: Car,
  expenses: Expense[],
  endMonth: string,
) => {
  const byMonth = new Map<string, LoanBreakdown>();
  if (!isLoanConfigured(car)) {
    const hasReconciliation = Boolean(car.loan_balance_effective_date);
    const balance = hasReconciliation
      ? Math.max(0, num(car.loan_current_balance))
      : Math.max(0, num(car.loan_original_amount));
    return {
      byMonth,
      total: { payment: 0, principal: 0, interest: 0 },
      balance,
      remainingPayments: balance,
      confirmedBalance: car.loan_balance_effective_date
        ? num(car.loan_current_balance)
        : null,
      balanceEffectiveDate: car.loan_balance_effective_date || null,
      estimatedPayoffMonth: null as string | null,
    };
  }

  const firstPaymentMonth = monthAt(monthKey(car.loan_start_date || ""), 1);
  const originalCents = Math.max(0, toCents(num(car.loan_original_amount)));
  const term = Math.max(1, Math.floor(num(car.loan_term_months)));
  let balanceCents = originalCents;
  const totalCents = { payment: 0, principal: 0, interest: 0 };
  const reconciliationDate = car.loan_balance_effective_date || "";
  const reconciliationMonth = monthKey(reconciliationDate);
  const hasReconciliation = Boolean(reconciliationDate) && num(car.loan_current_balance) >= 0;
  let reconciliationApplied = false;

  for (let index = 0; index < 1200; index += 1) {
    const month = monthAt(firstPaymentMonth, index);
    if (hasReconciliation && !reconciliationApplied && month > reconciliationMonth) {
      balanceCents = Math.max(0, toCents(num(car.loan_current_balance)));
      reconciliationApplied = true;
    }
    if (month > endMonth || balanceCents <= 0) break;
    const row = loanRowsForMonth(
      car,
      expenses,
      month,
      balanceCents,
      index === term - 1,
    );
    byMonth.set(month, row.breakdown);
    balanceCents = row.endingBalanceCents;
    totalCents.payment += toCents(row.breakdown.payment);
    totalCents.principal += toCents(row.breakdown.principal);
    totalCents.interest += toCents(row.breakdown.interest);
  }

  const reportedBalanceCents = hasReconciliation && endMonth === reconciliationMonth
    ? Math.max(0, toCents(num(car.loan_current_balance)))
    : balanceCents;
  let remainingPaymentsCents = 0;
  let projectedBalanceCents = reportedBalanceCents;
  const remainingContractMonths = Math.max(0, term - byMonth.size);
  let estimatedPayoffMonth: string | null = projectedBalanceCents > 0
    ? monthAt(endMonth, 1)
    : null;
  for (let index = 0; index < 1200 && projectedBalanceCents > 0; index += 1) {
    const scheduledPayment = Math.min(
      toCents(loanMonthlyPayment(car)),
      projectedBalanceCents + Math.round(projectedBalanceCents * loanMonthlyRate(car)),
    );
    const interest = Math.min(
      projectedBalanceCents,
      Math.max(0, Math.round(projectedBalanceCents * loanMonthlyRate(car))),
    );
    const principal =
      remainingContractMonths > 0 && index === remainingContractMonths - 1
        ? projectedBalanceCents
        : Math.min(projectedBalanceCents, Math.max(0, scheduledPayment - interest));
    if (principal === 0 && scheduledPayment <= interest) break;
    remainingPaymentsCents += interest + principal;
    projectedBalanceCents -= principal;
    if (projectedBalanceCents <= 0) estimatedPayoffMonth = monthAt(endMonth, index + 1);
  }

  return {
    byMonth,
    total: {
      payment: fromCents(totalCents.payment),
      principal: fromCents(totalCents.principal),
      interest: fromCents(totalCents.interest),
    },
    balance: fromCents(reportedBalanceCents),
    remainingPayments: fromCents(remainingPaymentsCents),
    confirmedBalance: hasReconciliation ? num(car.loan_current_balance) : null,
    balanceEffectiveDate: hasReconciliation ? reconciliationDate : null,
    estimatedPayoffMonth,
  };
};

export const insuranceReimbursementsForPeriod = (
  expenses: Expense[],
  month: string,
  amountForPeriod: (expense: Expense, period: string) => number,
  period: string,
) =>
  expenses
    .filter(
      (expense) =>
        isInsuranceReimbursement(expense) &&
        (month === "all"
          ? !expense.recurring_monthly || expense.date <= new Date().toISOString().slice(0, 10)
          : monthKey(expense.date) === month),
    )
    .reduce((sum, expense) => sum + Math.abs(amountForPeriod(expense, period)), 0);

export const insuranceCostForPeriod = (
  expenses: Expense[],
  car: Car,
  month: string,
  automaticAmount: number,
  appliesToMonth: (expense: Expense, month: string) => boolean,
  amountForPeriod: (expense: Expense, period: string) => number,
  period: string,
) => {
  const entries = expenses.filter(
    (expense) =>
      expense.vehicle_identification === car.identification &&
      isInsuranceExpense(expense) &&
      appliesToMonth(expense, month),
  );
  return entries.length
    ? entries.reduce(
        (sum, expense) => sum + Math.abs(amountForPeriod(expense, period)),
        0,
      )
    : automaticAmount;
};
