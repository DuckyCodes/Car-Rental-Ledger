import type { Car, Expense, Rental } from "./model";
import { num, monthKey } from "./model";
import { assignmentDays, validateVehicleAssignments, type VehicleAssignment } from "./rentalAssignments";
import { configuredProcessingDate } from "./vehicleFinancingRules";

export type RentalAssignmentSegment = Rental & {
  __base_rental: Rental;
  assignment: VehicleAssignment;
  revenueShare: number;
  allocatedRevenueCents: number;
  allocatedRevenueByMonthCents?: Record<string, number>;
  assignedKilometres: number;
  mileageEstimated: boolean;
  validationError: string | null;
};

const utcDay = (value: string) => Date.parse(`${value}T00:00:00Z`);
const dateFromUtcDay = (value: number) => new Date(value).toISOString().slice(0, 10);
const daysInCalendarMonth = (month: string) => {
  const [year, number] = month.split("-").map(Number);
  return new Date(Date.UTC(year, number, 0)).getUTCDate();
};
const monthAfter = (month: string) => {
  const [year, number] = month.split("-").map(Number);
  return new Date(Date.UTC(year, number, 1)).toISOString().slice(0, 7);
};
const monthStart = (month: string) => `${month}-01`;
const overlapDays = (start: string, end: string, otherStart: string, otherEnd: string) =>
  Math.max(0, Math.round((Math.min(utcDay(end), utcDay(otherEnd)) - Math.max(utcDay(start), utcDay(otherStart))) / 86_400_000));

/** Revenue earned over a period for an assigned rental segment. Monthly contracts
 * follow calendar-month billing, while an explicit segment amount remains exact. */
export function assignedRentalRevenueForPeriodCents(
  rental: RentalAssignmentSegment,
  startDate: string,
  endDateExclusive: string,
  amountCents = rental.allocatedRevenueCents,
) {
  if (rental.start_date === rental.end_date)
    return amountCents > 0 && startDate <= rental.start_date
      && (rental.start_date < endDateExclusive || startDate === endDateExclusive && startDate === rental.start_date) ? amountCents : 0;
  if (endDateExclusive <= startDate || amountCents <= 0) return 0;
  if (rental.allocatedRevenueByMonthCents) {
    let total = 0;
    for (const [month, rawMonthAmount] of Object.entries(rental.allocatedRevenueByMonthCents)) {
      const first = monthStart(month);
      const next = monthAfter(month) + "-01";
      const segmentDays = overlapDays(rental.start_date, rental.end_date, first, next);
      const periodDays = overlapDays(startDate, endDateExclusive, rental.start_date > first ? rental.start_date : first, rental.end_date < next ? rental.end_date : next);
      if (segmentDays > 0 && periodDays > 0) total += Math.round(Number(rawMonthAmount) * periodDays / segmentDays);
    }
    if (amountCents !== rental.allocatedRevenueCents && rental.allocatedRevenueCents > 0)
      return Math.round(total * amountCents / rental.allocatedRevenueCents);
    return total;
  }
  const segmentDays = Math.max(1, overlapDays(rental.start_date, rental.end_date, rental.start_date, rental.end_date));
  const periodDays = overlapDays(startDate, endDateExclusive, rental.start_date, rental.end_date);
  return Math.round(amountCents * Math.min(1, periodDays / segmentDays));
}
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
  const monthlyRevenue = new Map<string, number>();
  if (rental.rental_type === "monthly" && rental.revenue_allocation_method === "calendar_month" && assignments.length > 0) {
    const monthlyRateCents = Math.max(0, Math.round((Number(rental.monthly_rate || 0)
      + (Number(rental.fsd_monthly_charge_cents || 0) + Number(rental.premium_connectivity_monthly_charge_cents || 0)
        + Number(rental.other_recurring_monthly_charge_cents || 0)
        + (rental.insurance_arrangement === "fixed_contribution" ? Number(rental.insurance_fixed_monthly_contribution_cents || 0) : 0)) / 100) * 100));
    let cursor = rental.start_date.slice(0, 7);
    let previousTarget = 0;
    const lastMonth = dateFromUtcDay(utcDay(rental.end_date) - 1).slice(0, 7);
    const weights: { month: string; weight: number }[] = [];
    while (cursor <= lastMonth) {
      const next = monthAfter(cursor) + "-01";
      const days = overlapDays(rental.start_date, rental.end_date, monthStart(cursor), next);
      if (days > 0) weights.push({ month: cursor, weight: monthlyRateCents * days / daysInCalendarMonth(cursor) });
      cursor = monthAfter(cursor);
    }
    const weightTotal = weights.reduce((sum, item) => sum + item.weight, 0);
    if (weightTotal > 0) {
      let priorDays = 0;
      for (const [index, item] of weights.entries()) {
        priorDays += item.weight;
        const target = index === weights.length - 1 ? Math.max(0, Math.round(totalRevenueCents)) : Math.round(Math.round(totalRevenueCents) * priorDays / weightTotal);
        monthlyRevenue.set(item.month, target - previousTarget);
        previousTarget = target;
      }
    }
  }
  const perSegmentMonthRevenue = assignments.map(() => ({} as Record<string, number>));
  for (const [month, monthCents] of monthlyRevenue) {
    let cumulativeDays = 0;
    let cumulativeCents = 0;
    const next = monthAfter(month) + "-01";
    const monthDays = daysInCalendarMonth(month);
    let finalOverlappingAssignment = assignments.length - 1;
    while (finalOverlappingAssignment > 0 && overlapDays(assignments[finalOverlappingAssignment].start_date, assignments[finalOverlappingAssignment].end_date, monthStart(month), next) === 0)
      finalOverlappingAssignment -= 1;
    for (const [index, assignment] of assignments.entries()) {
      const days = overlapDays(assignment.start_date, assignment.end_date, monthStart(month), next);
      cumulativeDays += days;
      const target = index === finalOverlappingAssignment ? monthCents : Math.round(monthCents * cumulativeDays / monthDays);
      const allocated = target - cumulativeCents;
      cumulativeCents = target;
      if (allocated !== 0) perSegmentMonthRevenue[index][month] = allocated;
    }
  }
  const segments = assignments.map((assignment, index) => {
    const days = assignmentDays(assignment); elapsedDays += days;
    const share = days / rentalDays;
    const cumulativeTargetCents = index === assignments.length - 1 ? Math.max(0, Math.round(totalRevenueCents)) : Math.round(Math.round(totalRevenueCents) * elapsedDays / rentalDays);
    const monthlyAllocation = perSegmentMonthRevenue[index];
    const allocatedRevenueCents = Object.keys(monthlyAllocation).length
      ? Object.values(monthlyAllocation).reduce((sum, value) => sum + value, 0)
      : cumulativeTargetCents - elapsedCents;
    elapsedCents += allocatedRevenueCents;
    const mileageEstimated = assignment.kilometres == null && (assignment.start_km == null || assignment.end_km == null);
    if (mileageEstimated) estimatedDays += days;
    const cumulativeKmTarget = !mileageEstimated ? estimatedAllocated : estimatedDays === unknownDays ? estimatedPool : Math.round(estimatedPool * estimatedDays / Math.max(1, unknownDays) * 100) / 100;
    const estimateKm = mileageEstimated ? cumulativeKmTarget - estimatedAllocated : 0;
    estimatedAllocated += estimateKm;
    const assignedKilometres = assignment.kilometres != null ? assignment.kilometres : assignment.start_km != null && assignment.end_km != null ? assignment.end_km - assignment.start_km : estimateKm;
    return { ...rental, vehicle_identification: assignment.vehicle_identification, start_date: assignment.start_date, end_date: assignment.end_date, __base_rental: rental,
      assignment, revenueShare: totalRevenueCents > 0 ? allocatedRevenueCents / totalRevenueCents : share, allocatedRevenueCents,
      ...(Object.keys(monthlyAllocation).length ? { allocatedRevenueByMonthCents: monthlyAllocation } : {}),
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
  contractualDate?: string;
  processingStatus?: "configured" | "unresolved";
  payment: number;
  principal: number;
  extraPrincipal?: number;
  interest: number;
  interestPaid: number;
  endingBalance: number;
  kind: "projected" | "missed" | "balloon" | "final" | "recorded";
};
export type LoanActualTransaction = {
  transaction_date: string;
  type: "scheduled_payment" | "extra_principal" | "payoff" | "adjustment";
  principal_cents: number;
  interest_cents: number;
  fees_cents: number;
  status: "pending" | "posted" | "void";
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
const firstScheduledPaymentDate = (car: Car) => {
  if (car.loan_first_payment_date) return car.loan_first_payment_date;
  const startDate=String(car.loan_start_date||"");
  return paymentDateForMonth(startDate,monthAt(monthKey(startDate),1));
};
const loanPaymentDate = (car: Car, month: string) => {
  const contractualDate=paymentDateForMonth(firstScheduledPaymentDate(car),month);
  const processing=configuredProcessingDate({
    contractualDate,lender:String(car.loan_lender||""),
    rule:car.loan_processing_delay_rule,holidays:car.loan_bank_holidays_json,
  });
  return {contractualDate,paymentDate:processing.processingDate||contractualDate,processingStatus:processing.status};
};
const scheduledInterestCents = (car: Car, balanceCents: number, month: string, principalAdjustments: readonly { transaction_date: string; principal_cents: number }[] = [], accrualStartDate?:string) => {
  const storedMethod=String(car.loan_interest_method||"").trim().toLowerCase();
  const method=storedMethod.includes("daily")&&storedMethod.includes("actual/365")&&storedMethod.includes("366")
    ? "daily_actual_actual"
    : storedMethod.includes("daily")&&storedMethod.includes("actual/365")
      ? "daily_actual_365"
      : storedMethod;
  if(method!=="daily_actual_365"&&method!=="daily_actual_actual") return Math.max(0,Math.round(balanceCents*loanMonthlyRate(car)));
  const firstDate=firstScheduledPaymentDate(car);
  const dueDate=loanPaymentDate(car,month).paymentDate;
  const previousMonth=monthAt(month,-1);
  const startDate=accrualStartDate||(month===monthKey(firstDate)?String(car.loan_start_date||firstDate):loanPaymentDate(car,previousMonth).paymentDate);
  let cursor=new Date(`${startDate}T00:00:00Z`);
  const end=new Date(`${dueDate}T00:00:00Z`);
  let accrued=0;
  let adjustedBalance=balanceCents;
  const adjustments=new Map<string,number>();
  for(const item of principalAdjustments) adjustments.set(item.transaction_date,(adjustments.get(item.transaction_date)||0)+item.principal_cents);
  const annualRate=Math.max(0,num(car.loan_annual_interest_rate))/100;
  while(cursor<end){
    adjustedBalance=Math.max(0,adjustedBalance-(adjustments.get(cursor.toISOString().slice(0,10))||0));
    const denominator=method==="daily_actual_365"?365:(new Date(Date.UTC(cursor.getUTCFullYear(),1,29)).getUTCMonth()===1?366:365);
    accrued+=adjustedBalance*annualRate/denominator;
    cursor=new Date(cursor.getTime()+86400000);
  }
  return Math.max(0,Math.round(accrued));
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
  const balance = startingBalanceCents;
  const accruedInterest = Math.min(balance,scheduledInterestCents(car,startingBalanceCents,month));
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
  // Legacy recurring rows sometimes label the full configured payment as
  // principal. When the description identifies a monthly finance payment and
  // the amount exactly matches the contract payment, use it as a scheduled
  // full-payment input so estimated principal and interest still reconcile.
  // This remains a schedule estimate and does not establish a paid transaction.
  const recurringFullPaymentSource = (expense: Expense) => expense.recurring_monthly
    && isManualPrincipalEntry(expense)
    && /monthly\s+(?:finance|loan)\s+payment/i.test(String(expense.description || ""))
    && Math.abs(amountCents(expense) - regularPayment) <= 1;
  const firstPaymentMonth = String(car.loan_first_payment_date || car.loan_start_date || "").slice(0, 7);
  const fullPaymentMisclassifiedAsPrincipal = (expense: Expense) => recurringFullPaymentSource(expense)
    && (!firstPaymentMonth || month >= firstPaymentMonth);
  const fullPayments = records.filter((expense) => isManualFullPaymentEntry(expense) || fullPaymentMisclassifiedAsPrincipal(expense));
  const principalRecords = records.filter(
    (expense) => isManualPrincipalEntry(expense) && !isExtraPrincipalEntry(expense) && !recurringFullPaymentSource(expense),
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
  statementReconciliation?: { effective_date: string; balance_cents: number } | null,
) => {
  const legacyDate = car.loan_balance_effective_date || "";
  const legacyBalance = legacyDate ? { effective_date: legacyDate, balance_cents: toCents(num(car.loan_current_balance)), source: "legacy" as const } : null;
  const formalBalance = statementReconciliation ? { ...statementReconciliation, source: "reconciled" as const } : null;
  const balanceAnchor = formalBalance && (!legacyBalance || formalBalance.effective_date >= legacyBalance.effective_date) ? formalBalance : legacyBalance;
  const byMonth = new Map<string, LoanBreakdown>();
  if (!isLoanConfigured(car)) {
    const hasReconciliation = Boolean(formalBalance);
    const balance = balanceAnchor
      ? Math.max(0, balanceAnchor.balance_cents / 100)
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
      confirmedBalance: formalBalance ? formalBalance.balance_cents / 100 : null,
      balanceEffectiveDate: formalBalance?.effective_date || null,
      recordedBalance: balanceAnchor ? balanceAnchor.balance_cents / 100 : null,
      recordedBalanceEffectiveDate: balanceAnchor?.effective_date || null,
      recordedBalanceSource: balanceAnchor?.source || "estimate",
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

  const firstPaymentDate = firstScheduledPaymentDate(car);
  const firstPaymentMonth = monthKey(firstPaymentDate);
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
  const reconciliationDate = balanceAnchor?.effective_date || "";
  const reconciliationMonth = monthKey(reconciliationDate);
  const hasReconciliation = Boolean(balanceAnchor) && balanceAnchor!.balance_cents >= 0;
  let reconciliationApplied = false;

  for (let index = 0; index < 1200; index += 1) {
    const month = monthAt(firstPaymentMonth, index);
    if (hasReconciliation && !reconciliationApplied && month > reconciliationMonth) {
      balanceCents = Math.max(0, balanceAnchor!.balance_cents);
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
    ? Math.max(0, balanceAnchor!.balance_cents)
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
    const scheduledDate=loanPaymentDate(car,month);
    remainingSchedule.push({
      month,
      paymentDate: scheduledDate.paymentDate,
      contractualDate: scheduledDate.contractualDate,
      processingStatus: scheduledDate.processingStatus,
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
    confirmedBalance: formalBalance ? formalBalance.balance_cents / 100 : null,
    balanceEffectiveDate: formalBalance?.effective_date || null,
    recordedBalance: balanceAnchor ? balanceAnchor.balance_cents / 100 : null,
    recordedBalanceEffectiveDate: balanceAnchor?.effective_date || null,
    recordedBalanceSource: balanceAnchor?.source || "estimate",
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
  const firstPaymentDate=firstScheduledPaymentDate(car);
  const firstPaymentMonth=monthKey(firstPaymentDate);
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
    payoffDate:paymentDateForMonth(firstPaymentDate,maturityMonth),
  };
};

export type LoanScheduleStatusRow = LoanScheduleRow & {
  status: "paid" | "pending" | "overdue" | "upcoming" | "scheduled";
  actualPayment: number;
};

export function contractualLoanPaymentSchedule(
  car: Car,
  transactions: readonly LoanActualTransaction[],
  asOfDate: string,
  upcomingWithinDays = 30,
  reconciliation?: { effective_date: string; balance_cents: number } | null,
): LoanScheduleStatusRow[] {
  if (!isLoanConfigured(car)) return [];
  const firstDate=firstScheduledPaymentDate(car);
  const firstMonth=monthKey(firstDate);
  const term=Math.max(1,Math.floor(num(car.loan_term_months)));
  let balanceCents=reconciliation
    ? Math.max(0,Math.round(reconciliation.balance_cents))
    : Math.max(0,toCents(num(car.loan_original_amount)));
  const dueDates=Array.from({length:term},(_,index)=>loanPaymentDate(car,monthAt(firstMonth,index)).paymentDate);
  const todayTimestamp=Date.parse(`${asOfDate}T00:00:00Z`);
  const transactionsThroughAsOf=transactions.filter((tx)=>tx.transaction_date<=asOfDate);
  const payoff=transactionsThroughAsOf.filter((tx)=>tx.type==="payoff"&&tx.status==="posted"&&(!reconciliation||tx.transaction_date>reconciliation.effective_date)).sort((a,b)=>a.transaction_date.localeCompare(b.transaction_date))[0];
  const rows:LoanScheduleStatusRow[]=[];
  const matchesDate=(transactionDate:string,dueDate:string)=>Math.abs(Date.parse(`${transactionDate}T00:00:00Z`)-Date.parse(`${dueDate}T00:00:00Z`))/86400000<=15;
  for(let index=0;index<term&&balanceCents>0;index++){
    const month=monthAt(firstMonth,index);
    const date=loanPaymentDate(car,month);
    if(reconciliation&&date.paymentDate<=reconciliation.effective_date) continue;
    const previousPaymentDate=index===0?String(car.loan_start_date||firstDate):loanPaymentDate(car,monthAt(month,-1)).paymentDate;
    const transactionWindow=transactionsThroughAsOf.filter((tx)=>!reconciliation||tx.transaction_date>reconciliation.effective_date);
    const periodExtras=date.paymentDate<=String(reconciliation?.effective_date||"")?[]:transactionWindow.filter((tx)=>tx.type==="extra_principal"&&tx.status==="posted"&&tx.transaction_date>previousPaymentDate&&tx.transaction_date<=date.paymentDate);
    const extraPrincipalCents=periodExtras.reduce((sum,tx)=>sum+Math.max(0,tx.principal_cents),0);
    const dueIndex=dueDates.indexOf(date.paymentDate);
    const matching=transactionsThroughAsOf.filter((tx)=>{
      if(tx.type!=="scheduled_payment"||tx.status==="void"||!matchesDate(tx.transaction_date,date.paymentDate)) return false;
      const eligible=dueDates.map((due,idx)=>({idx,days:Math.abs(Date.parse(`${tx.transaction_date}T00:00:00Z`)-Date.parse(`${due}T00:00:00Z`))/86400000})).filter((candidate)=>candidate.days<=15).sort((a,b)=>a.days-b.days||a.idx-b.idx);
      return eligible[0]?.idx===dueIndex;
    });
    const postedMatching=matching.filter((tx)=>tx.status==="posted");
    const balancePostedMatching=postedMatching.filter((tx)=>!reconciliation||tx.transaction_date>reconciliation.effective_date);
    const postedIncludedInReconciliation=Boolean(reconciliation&&postedMatching.some((tx)=>tx.transaction_date<=reconciliation.effective_date));
    const balanceBeforeScheduled=Math.max(0,balanceCents-extraPrincipalCents);
    const interestStartDate=reconciliation&&previousPaymentDate<reconciliation.effective_date&&date.paymentDate>reconciliation.effective_date
      ? reconciliation.effective_date : undefined;
    const interestCents=scheduledInterestCents(car,balanceCents,month,periodExtras,interestStartDate);
    const final=index===term-1;
    const scheduledPrincipalCents=final?balanceBeforeScheduled:Math.min(balanceBeforeScheduled,Math.max(0,toCents(loanMonthlyPayment(car))-interestCents));
    const daysUntil=(Date.parse(`${date.paymentDate}T00:00:00Z`)-todayTimestamp)/86400000;
    const posted=postedMatching.length>0||Boolean(payoff?.transaction_date.slice(0,7)===month);
    const pending=matching.some((tx)=>tx.status==="pending");
    const applyProjectedPayment=!posted&&!pending&&(daysUntil>=0||Boolean(reconciliation));
    const postedScheduledPrincipal=balancePostedMatching.reduce((sum,tx)=>sum+tx.principal_cents,0);
    const principalCents=(posted?Math.min(balanceBeforeScheduled,postedScheduledPrincipal):applyProjectedPayment?scheduledPrincipalCents:0)+extraPrincipalCents;
    const interestPaidCents=posted?balancePostedMatching.reduce((sum,tx)=>sum+tx.interest_cents,0):applyProjectedPayment?interestCents:0;
    const paymentCents=scheduledPrincipalCents+interestCents;
    const payoffInPeriod=payoff?.transaction_date.slice(0,7)===month;
    const status:LoanScheduleStatusRow["status"]=posted?"paid":pending?"pending":daysUntil<0?"overdue":daysUntil<=upcomingWithinDays?"upcoming":"scheduled";
    const actualPayment=transactionsThroughAsOf.filter((tx)=>tx.status==="posted"&&(tx.type==="scheduled_payment"&&matching.includes(tx)||tx.type==="payoff"&&monthKey(tx.transaction_date)===month))
      .reduce((sum,tx)=>sum+tx.principal_cents+tx.interest_cents+tx.fees_cents,0)/100;
    const beforeOrAtReconciliation=Boolean(reconciliation&&(date.paymentDate<=reconciliation.effective_date||(postedIncludedInReconciliation&&balancePostedMatching.length===0)));
    const endingBalanceCents=beforeOrAtReconciliation?balanceCents:Math.max(0,balanceCents+interestCents-interestPaidCents-principalCents);
    rows.push({month,paymentDate:date.paymentDate,contractualDate:date.contractualDate,processingStatus:date.processingStatus,
      payment:paymentCents/100,principal:principalCents/100,extraPrincipal:extraPrincipalCents/100,interest:interestCents/100,interestPaid:interestCents/100,
      endingBalance:endingBalanceCents/100,kind:final?"final":"projected",status,actualPayment});
    balanceCents=endingBalanceCents;
    if(payoffInPeriod) break;
  }
  const finalContractualPaymentDate=dueDates.at(-1);
  if(reconciliation&&rows.length===0&&finalContractualPaymentDate&&finalContractualPaymentDate<=asOfDate&&balanceCents>0) {
    const month=monthAt(firstMonth,term-1);
    const date=loanPaymentDate(car,month);
    rows.push({month,paymentDate:date.paymentDate,contractualDate:date.contractualDate,processingStatus:date.processingStatus,
      payment:balanceCents/100,principal:balanceCents/100,extraPrincipal:0,interest:0,interestPaid:0,
      endingBalance:0,kind:"final",status:"overdue",actualPayment:0});
  }
  return rows;
}

export function principalEstimateFromTransactions(
  car: Car,
  transactions: readonly LoanActualTransaction[],
  reconciliation?: { effective_date: string; balance_cents: number } | null,
  asOfDate = "9999-12-31",
) {
  const openingBalanceCents=reconciliation
    ? Math.max(0,Math.round(reconciliation.balance_cents))
    : Math.max(0,toCents(num(car.loan_original_amount)));
  const openingDate=reconciliation?.effective_date||String(car.loan_start_date||"");
  const principalChanges=transactions.filter((tx)=>tx.status==="posted"&&tx.transaction_date>openingDate&&tx.transaction_date<=asOfDate)
    .reduce((sum,tx)=>sum+tx.principal_cents,0);
  return Math.max(0,openingBalanceCents-principalChanges)/100;
}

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
