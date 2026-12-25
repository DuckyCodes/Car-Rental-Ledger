import type { Car, Expense, Rental } from "./model";
import { num, monthKey } from "./model";
import { assignmentDays, validateVehicleAssignments, type VehicleAssignment } from "./rentalAssignments";

export type RentalAssignmentSegment = Rental & {
  __base_rental: Rental;
  assignment: VehicleAssignment;
  revenueShare: number;
  allocatedRevenueCents: number;
  assignedKilometres: number;
  mileageEstimated: boolean;
  validationError: string | null;
};
export type RentalAssignmentExpansion = {
  segments: RentalAssignmentSegment[];
  validationError: string | null;
  unallocatedRevenueCents: number;
  sourceKilometres: number;
  assignedKilometres: number;
  /** Positive means segment records exceed the rental total; negative means they fall short. */
  mileageDiscrepancyKilometres: number | null;
  hasEstimatedMileage: boolean;
};

export function calculateAccountingProfit(input: {
  revenueCents: number;
  operatingExpensesCents: number;
  interestExpenseCents: number;
  depreciationExpenseCents: number;
}) {
  const operatingProfitCents = input.revenueCents - input.operatingExpensesCents;
  const profitAfterInterestCents = operatingProfitCents - input.interestExpenseCents;
  return {
    operatingProfitCents,
    profitAfterInterestCents,
    netProfitCents: profitAfterInterestCents - input.depreciationExpenseCents,
  };
}

/** Expand a rental on its canonical vehicle timeline; invalid persisted data never falls back. */
export function rentalAssignmentSegments(
  rental: Rental,
  vehicleIds: ReadonlySet<number>,
  totalRevenueCents = 0,
): RentalAssignmentExpansion {
  const sourceKm = Number(rental.manually_entered_total_kilometres) > 0 ? Number(rental.manually_entered_total_kilometres) : Math.max(0, Number(rental.end_km || 0) - Number(rental.start_km || 0));
  const validated = validateVehicleAssignments(rental, rental.vehicle_assignments_json || "[]", vehicleIds);
  if (!validated.valid) return { segments: [], validationError: validated.error, unallocatedRevenueCents: Math.max(0, Math.round(totalRevenueCents)), sourceKilometres: sourceKm, assignedKilometres: 0, mileageDiscrepancyKilometres: null, hasEstimatedMileage: false };
  const assignments = validated.assignments;
  const rentalDays = Math.max(1, Math.round((Date.parse(`${rental.end_date}T00:00:00Z`) - Date.parse(`${rental.start_date}T00:00:00Z`)) / 86_400_000));
  const knownKilometres = assignments.reduce((sum, a) => sum + (a.kilometres != null ? a.kilometres : a.start_km != null && a.end_km != null ? a.end_km - a.start_km : 0), 0);
  const unknownDays = assignments.reduce((sum, a) => sum + (a.kilometres == null && (a.start_km == null || a.end_km == null) ? assignmentDays(a) : 0), 0);
  const estimatedPool = assignments.some((a) => a.kilometres != null || a.start_km != null && a.end_km != null) ? Math.max(0, sourceKm - knownKilometres) : sourceKm;
  let elapsedDays = 0; let elapsedCents = 0; let estimatedDays = 0; let estimatedAllocated = 0;
  const segments = assignments.map((assignment, index) => {
    const days = assignmentDays(assignment); elapsedDays += days;
    const share = days / rentalDays;
    const cumulativeTargetCents = index === assignments.length - 1 ? Math.max(0, Math.round(totalRevenueCents)) : Math.round(Math.round(totalRevenueCents) * elapsedDays / rentalDays);
    const allocatedRevenueCents = cumulativeTargetCents - elapsedCents; elapsedCents += allocatedRevenueCents;
    const mileageEstimated = assignment.kilometres == null && (assignment.start_km == null || assignment.end_km == null);
    if (mileageEstimated) estimatedDays += days;
    const cumulativeKmTarget = !mileageEstimated ? estimatedAllocated : estimatedDays === unknownDays ? estimatedPool : Math.round(estimatedPool * estimatedDays / Math.max(1, unknownDays) * 100) / 100;
    const estimateKm = mileageEstimated ? cumulativeKmTarget - estimatedAllocated : 0;
    estimatedAllocated += estimateKm;
    const assignedKilometres = assignment.kilometres != null ? assignment.kilometres : assignment.start_km != null && assignment.end_km != null ? assignment.end_km - assignment.start_km : estimateKm;
    return { ...rental, vehicle_identification: assignment.vehicle_identification, start_date: assignment.start_date, end_date: assignment.end_date, __base_rental: rental,
      assignment, revenueShare: share, allocatedRevenueCents,
      assignedKilometres, mileageEstimated, validationError: null };
  });
  const assignedKilometres = segments.reduce((sum, segment) => sum + segment.assignedKilometres, 0);
  const mileageDiscrepancyKilometres = Math.round((assignedKilometres - sourceKm) * 100) / 100;
  return { segments, validationError: null, unallocatedRevenueCents: 0, sourceKilometres: sourceKm, assignedKilometres,
    mileageDiscrepancyKilometres, hasEstimatedMileage: segments.some((segment) => segment.mileageEstimated) };
}

export type LoanBreakdown = {
  payment: number;
  principal: number;
  interest: number;
  interestPaid?: number;
};
export type LoanScheduleRow = {
  month: string;
  paymentDate: string;
  payment: number;
  principal: number;
  interest: number;
  interestPaid: number;
  endingBalance: number;
  kind: "projected" | "missed" | "balloon" | "final" | "recorded";
};

const toCents = (value: number) => Math.round((Number.isFinite(value) ? value : 0) * 100);
const fromCents = (value: number) => value / 100;
const monthAt = (month: string, offset: number) => {
  const [year, monthNumber] = month.split("-").map(Number);
  const date = new Date(Date.UTC(year, monthNumber - 1 + offset, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
};
const monthDistance = (first: string, last: string) => {
  const [firstYear, firstMonth] = first.split("-").map(Number);
  const [lastYear, lastMonth] = last.split("-").map(Number);
  return (lastYear - firstYear) * 12 + lastMonth - firstMonth;
};
const paymentDateForMonth = (startDate: string, month: string) => {
  const dueDay = Number(startDate.slice(8, 10)) || 1;
  const [year, monthNumber] = month.split("-").map(Number);
  const lastDay = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  return `${month}-${String(Math.min(dueDay, lastDay)).padStart(2, "0")}`;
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

export const isManualMissedPaymentEntry = (expense: Expense) =>
  isManualFinanceEntry(expense) &&
  String(expense.category || "").toLowerCase().includes("missed");

export const isManualFullPaymentEntry = (expense: Expense) =>
  isManualFinanceEntry(expense) &&
  (() => {
    const category = String(expense.category || "").toLowerCase();
    return (
      category.includes("full payment") ||
      (!category.includes("principal") &&
        !category.includes("interest") &&
        !category.includes("missed") &&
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

export const suggestTreatmentForExpenseCategory = (category: string) => {
  const normalized=String(category||"").toLowerCase();
  if(normalized.includes("reimbursement")&&normalized.includes("insurance")) return "insurance_reimbursement";
  if(normalized.includes("finance payment")&&normalized.includes("full payment")) return "review";
  if(((normalized.includes("finance")||normalized.includes("loan"))&&normalized.includes("principal"))||normalized.includes("extra principal")) return "loan_principal";
  if(normalized.includes("capital")||normalized.includes("improvement")||normalized.includes("asset purchase")||normalized.includes("vehicle purchase")) return "capital";
  return "operating";
};

export const expenseTreatmentIsConsistent=(category:string,treatment:string)=>
  String(treatment||"")===suggestTreatmentForExpenseCategory(category);

export const recurringExpenseAppliesToMonth=(expense:Pick<Expense,"date"|"recurring_start_date"|"recurring_end_date">,month:string)=>{
  const start=expense.recurring_start_date||expense.date,end=expense.recurring_end_date||"9999-12-31";
  return start<=`${month}-31`&&end>=`${month}-01`;
};

export const recurringExpenseMonthCount=(expense:Pick<Expense,"date"|"recurring_start_date"|"recurring_end_date">,throughMonth:string,startOverride?:string)=>{
  const startMonth=monthKey(startOverride||expense.recurring_start_date||expense.date);
  const endMonth=monthKey(expense.recurring_end_date||`${throughMonth}-31`)>throughMonth?throughMonth:monthKey(expense.recurring_end_date||`${throughMonth}-31`);
  if(startMonth>endMonth)return 0;
  return (Number(endMonth.slice(0,4))-Number(startMonth.slice(0,4)))*12+Number(endMonth.slice(5,7))-Number(startMonth.slice(5,7))+1;
};

export const validateRecurringExpenseDates=(startValue:unknown,endValue:unknown,fallbackStart:string)=>{
  const start=String(startValue||fallbackStart),end=String(endValue||"");
  const valid=(value:string)=>/^\d{4}-\d{2}-\d{2}$/.test(value)&&!Number.isNaN(Date.parse(`${value}T00:00:00Z`))&&new Date(`${value}T00:00:00Z`).toISOString().slice(0,10)===value;
  if(!valid(start)||end&&!valid(end))throw new Error("Recurring start and end dates must be valid calendar dates");
  if(end&&end<start)throw new Error("Recurring end date cannot be earlier than its start date");
  return {recurring_start_date:start,recurring_end_date:end||null};
};

export const treatmentForExpenseCategory = (
  category: string,
  previousCategory: string,
  currentTreatment: string,
) => {
  if(currentTreatment==="shareholder_advance")return currentTreatment;
  if(category!==previousCategory)return suggestTreatmentForExpenseCategory(category);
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
): { breakdown: LoanBreakdown; endingBalanceCents: number; actualInterestCents: number; missedPayment: boolean; hasManualRecord: boolean } => {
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
      (expense.recurring_monthly ? (expense.recurring_start_date||expense.date) : expense.date) >= String(car.loan_start_date || "") &&
      (expense.recurring_monthly
        ? recurringExpenseAppliesToMonth(expense,month)
        : monthKey(expense.date) === month) &&
      isManualFinanceEntry(expense),
  );
  const fullPayments = records.filter(isManualFullPaymentEntry);
  const principalRecords = records.filter(
    (expense) => isManualPrincipalEntry(expense) && !isExtraPrincipalEntry(expense),
  );
  const interestRecords = records.filter(isManualInterestEntry);
  const extraRecords = records.filter(isExtraPrincipalEntry);
  const manualSplit = principalRecords.length > 0 || interestRecords.length > 0;
  const missedPayment = records.some(isManualMissedPaymentEntry) &&
    fullPayments.length === 0 && !manualSplit;

  let interestCents = accruedInterest;
  let scheduledPrincipalCents = isMaturityMonth
    ? balance
    : Math.min(balance, Math.max(0, regularPayment - accruedInterest));

  if (fullPayments.length > 0 && !manualSplit) {
    const paid = fullPayments.reduce((sum, expense) => sum + amountCents(expense), 0);
    scheduledPrincipalCents = Math.min(balance, Math.max(0, paid - Math.min(paid, accruedInterest)));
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
      if (principalRecords.length === 0) scheduledPrincipalCents = 0;
    } else if (principalRecords.length > 0) {
      scheduledPrincipalCents = Math.min(
        balance,
        principalRecords.reduce((sum, expense) => sum + amountCents(expense), 0),
      );
    } else if (missedPayment) {
      scheduledPrincipalCents = 0;
    }
  }

  if (missedPayment) {
    interestCents = accruedInterest;
    scheduledPrincipalCents = 0;
  }

  const extraPrincipalCents = Math.min(
    Math.max(0, balance - scheduledPrincipalCents),
    extraRecords.reduce((sum, expense) => sum + amountCents(expense), 0),
  );
  const principalCents = scheduledPrincipalCents + extraPrincipalCents;
  const interestPaidCents = missedPayment
    ? 0
    : fullPayments.length > 0 && !manualSplit
      ? Math.min(fullPayments.reduce((sum, expense) => sum + amountCents(expense), 0), accruedInterest)
      : interestRecords.length > 0
        ? interestRecords.reduce((sum, expense) => sum + amountCents(expense), 0)
        : principalRecords.length > 0 ? 0 : interestCents;
  const actualInterestCents = interestRecords.reduce((sum, expense) => sum + amountCents(expense), 0);
  return {
    breakdown: {
      payment: fromCents(principalCents + interestPaidCents),
      principal: fromCents(principalCents),
      interest: fromCents(interestCents),
      ...(missedPayment ? { interestPaid: 0 } : {}),
    },
    endingBalanceCents: Math.max(0, balance + interestCents - interestPaidCents - principalCents),
    actualInterestCents,
    missedPayment,
    hasManualRecord: records.length > 0,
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
      remainingSchedule: [] as LoanScheduleRow[],
      remainingPaymentCount: 0,
      remainingRegularPaymentCount: 0,
      finalPaymentAmount: 0,
      confirmedBalance: car.loan_balance_effective_date
        ? num(car.loan_current_balance)
        : null,
      balanceEffectiveDate: car.loan_balance_effective_date || null,
      estimatedPayoffMonth: null as string | null,
      estimatedPayoffDate: null as string | null,
      firstScheduledPaymentDate: null as string | null,
      historicalActualInterest: 0,
      historicalScheduledInterest: 0,
      projectedFutureInterest: 0,
      originalScheduledInterest: Math.max(0, num(car.loan_total_interest)),
      interestReconciliationVariance: Math.max(0, num(car.loan_total_interest)),
      unmatchedManualPayments: [] as Expense[],
    };
  }

  const firstPaymentMonth = monthAt(monthKey(car.loan_start_date || ""), 1);
  const firstPaymentDate = paymentDateForMonth(String(car.loan_start_date),firstPaymentMonth);
  const unmatchedManualPayments=expenses.filter((expense)=>
    expense.vehicle_identification===car.identification&&
    expense.date>=String(car.loan_start_date)&&expense.date<`${firstPaymentMonth}-01`&&
    isManualFinanceEntry(expense),
  );
  const originalCents = Math.max(0, toCents(num(car.loan_original_amount)));
  const term = Math.max(1, Math.floor(num(car.loan_term_months)));
  let balanceCents = originalCents;
  const totalCents = { payment: 0, principal: 0, interest: 0 };
  let historicalActualInterestCents = 0;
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
    historicalActualInterestCents += row.actualInterestCents;
  }

  const reportedBalanceCents = hasReconciliation && endMonth === reconciliationMonth
    ? Math.max(0, toCents(num(car.loan_current_balance)))
    : balanceCents;
  let projectedBalanceCents = reportedBalanceCents;
  const maturityMonth = monthAt(firstPaymentMonth, term - 1);
  const remainingSchedule: LoanScheduleRow[] = [];
  const firstRemainingMonth = monthAt(endMonth, 1);
  for (let index = 0; index < 1200 && projectedBalanceCents > 0; index += 1) {
    const month = monthAt(firstRemainingMonth, index);
    const isContractualFinalMonth = month === maturityMonth;
    const row = loanRowsForMonth(car, expenses, month, projectedBalanceCents, isContractualFinalMonth);
    if (row.breakdown.principal === 0 && row.breakdown.payment === 0 && !row.missedPayment) break;
    projectedBalanceCents = row.endingBalanceCents;
    const kind: LoanScheduleRow["kind"] = row.missedPayment
      ? "missed"
      : projectedBalanceCents === 0
        ? isContractualFinalMonth ? "balloon" : "final"
        : row.hasManualRecord ? "recorded" : "projected";
    remainingSchedule.push({
      month,
      paymentDate: paymentDateForMonth(String(car.loan_start_date), month),
      payment: row.breakdown.payment,
      principal: row.breakdown.principal,
      interest: row.breakdown.interest,
      interestPaid: row.breakdown.interestPaid ?? row.breakdown.interest,
      endingBalance: fromCents(projectedBalanceCents),
      kind,
    });
  }
  const remainingPaymentsCents = remainingSchedule.reduce((sum, row) => sum + toCents(row.payment), 0);
  const projectedFutureInterestCents = remainingSchedule.reduce((sum, row) => sum + toCents(row.interest), 0);
  const estimatedPayoffMonth = remainingSchedule.at(-1)?.month || null;
  const estimatedPayoffDate = remainingSchedule.at(-1)?.paymentDate || null;
  const regularPaymentCents = toCents(loanMonthlyPayment(car));
  const finalPaymentCents = remainingSchedule.length ? toCents(remainingSchedule.at(-1)!.payment) : 0;
  const originalScheduledInterestCents = num(car.loan_total_interest) > 0
    ? toCents(num(car.loan_total_interest))
    : totalCents.interest + projectedFutureInterestCents;
  const interestReconciliationVarianceCents = originalScheduledInterestCents - historicalActualInterestCents - projectedFutureInterestCents;

  return {
    byMonth,
    total: {
      payment: fromCents(totalCents.payment),
      principal: fromCents(totalCents.principal),
      interest: fromCents(totalCents.interest),
    },
    balance: fromCents(reportedBalanceCents),
    remainingPayments: fromCents(remainingPaymentsCents),
    remainingSchedule,
    remainingPaymentCount: remainingSchedule.filter((row)=>row.kind!=="missed").length,
    remainingRegularPaymentCount: remainingSchedule.slice(0,-1).filter((row)=>row.kind!=="missed").length,
    regularPaymentAmount: fromCents(regularPaymentCents),
    finalPaymentAmount: fromCents(finalPaymentCents),
    confirmedBalance: hasReconciliation ? num(car.loan_current_balance) : null,
    balanceEffectiveDate: hasReconciliation ? reconciliationDate : null,
    estimatedPayoffMonth,
    estimatedPayoffDate,
    firstScheduledPaymentDate:firstPaymentDate,
    historicalActualInterest: fromCents(historicalActualInterestCents),
    historicalScheduledInterest: fromCents(totalCents.interest),
    projectedFutureInterest: fromCents(projectedFutureInterestCents),
    originalScheduledInterest: fromCents(originalScheduledInterestCents),
    interestReconciliationVariance: fromCents(interestReconciliationVarianceCents),
    unmatchedManualPayments,
  };
};

export const loanContractualSummary = (car: Car) => {
  if (!isLoanConfigured(car)) return { regularPaymentCount: 0, finalPaymentAmount: 0, totalPayments: 0, calculatedInterest: 0, scheduledInterest: Math.max(0,num(car.loan_total_interest)), payoffDate: null as string | null };
  const firstPaymentMonth=monthAt(monthKey(String(car.loan_start_date)),1);
  const term=Math.max(1,Math.floor(num(car.loan_term_months)));
  const maturityMonth=monthAt(firstPaymentMonth,term-1);
  let balanceCents=Math.max(0,toCents(num(car.loan_original_amount)));
  let totalPaymentCents=0,totalInterestCents=0;
  let finalPaymentCents=0;
  for(let index=0;index<term&&balanceCents>0;index++) {
    const month=monthAt(firstPaymentMonth,index);
    const row=loanRowsForMonth(car,[],month,balanceCents,month===maturityMonth);
    balanceCents=row.endingBalanceCents;
    finalPaymentCents=toCents(row.breakdown.payment);
    totalPaymentCents+=finalPaymentCents;
    totalInterestCents+=toCents(row.breakdown.interest);
  }
  return {
    regularPaymentCount:Math.max(0,term-1),
    finalPaymentAmount:fromCents(finalPaymentCents),
    totalPayments:fromCents(totalPaymentCents),
    calculatedInterest:fromCents(totalInterestCents),
    scheduledInterest:num(car.loan_total_interest)>0?num(car.loan_total_interest):fromCents(totalInterestCents),
    payoffDate:paymentDateForMonth(String(car.loan_start_date),maturityMonth),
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

export type MonthlyInsuranceRecord = { vehicle_identification:number; period_start:string; amount_cents:number; responsibility:string };
export const monthlyInsuranceCompanyCost = (records:MonthlyInsuranceRecord[], vehicleId:number, month:string, fallback:number) => {
  const period=records.filter((record)=>Number(record.vehicle_identification)===vehicleId&&String(record.period_start).slice(0,7)===month);
  return period.length ? period.reduce((sum,record)=>sum+(record.responsibility==='renter'?0:Number(record.amount_cents||0)/100),0) : fallback;
};
export type InsuranceReceipt = { vehicle_identification:number; period_start:string; transaction_date:string; amount_cents:number; status:string };
export const insuranceReimbursementsForCoverageMonth = (receipts:InsuranceReceipt[], vehicleIds:number[], month:string, throughDate:string) =>
  receipts.filter((receipt)=>receipt.status==='posted'&&receipt.transaction_date<=throughDate&&vehicleIds.includes(Number(receipt.vehicle_identification))&&(month==='all'?receipt.period_start<=throughDate:String(receipt.period_start).slice(0,7)===month))
    .reduce((sum,receipt)=>sum+Number(receipt.amount_cents||0)/100,0);
export const insuranceReceiptsForCashMonth = (receipts:InsuranceReceipt[], vehicleIds:number[], month:string, throughDate:string) =>
  receipts.filter((receipt)=>receipt.status==='posted'&&vehicleIds.includes(Number(receipt.vehicle_identification))&&(month==='all'?receipt.transaction_date<=throughDate:String(receipt.transaction_date).slice(0,7)===month))
    .reduce((sum,receipt)=>sum+Number(receipt.amount_cents||0)/100,0);
