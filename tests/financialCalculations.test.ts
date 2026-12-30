import assert from "node:assert/strict";
import test from "node:test";
import type { Car, Expense } from "../src/model";
import { blankRental } from "../src/model";
import {
  calculateAccountingProfit,
  allocateAmountByDays,
  insuranceCostForPeriod,
  monthlyInsuranceCompanyCost,
  insuranceReimbursementsForCoverageMonth,
  insuranceReceiptsForCashMonth,
  insuranceReimbursementsForPeriod,
  isInsuranceReimbursement,
  loanBreakdownThroughMonth,
  loanContractualSummary,
  loanMonthlyPayment,
  netInsuranceCost,
  rentalDaysWithinMonth,
  treatmentForExpenseCategory,
  suggestTreatmentForExpenseCategory,
  expenseTreatmentIsConsistent,
  recurringExpenseAppliesToMonth,
  recurringExpenseMonthCount,
  validateRecurringExpenseDates,
  rentalAssignmentSegments,
  assignedRentalRevenueForPeriodCents,
} from "../src/financialCalculations";

test("accounting operating profit excludes interest while net profit includes interest and depreciation", () => {
  const result = calculateAccountingProfit({ revenueCents: 200_000, operatingExpensesCents: 80_000, interestExpenseCents: 10_000, depreciationExpenseCents: 30_000 });
  assert.equal(result.operatingProfitCents, 120_000);
  assert.equal(result.profitAfterInterestCents, 110_000);
  assert.equal(result.netProfitCents, 80_000);
});

const loanCar = (identification = 1, overrides: Partial<Car> = {}): Car => ({
  identification,
  name: `Vehicle ${identification}`,
  make_model: "Test",
  trim: "",
  province: "BC",
  postal_code: "",
  year: 2025,
  purchase_date: "2025-01-01",
  purchase_price: 40000,
  current_value: 40000,
  odometer_km: 0,
  depreciation_per_km: 0,
  depreciation_model: "mileage",
  annual_decline_rate: 0.2,
  residual_value: 0,
  personal_insurance_monthly: 0,
  commercial_insurance_daily: 0,
  loan_original_amount: 40000,
  loan_annual_interest_rate: 6,
  loan_term_months: 60,
  loan_start_date: "2025-01-15",
  loan_current_balance: 40000,
  loan_monthly_payment: 0,
  loan_total_interest: 0,
  notes: "",
  ...overrides,
});

const entry = (
  identification: number,
  vehicleIdentification: number,
  date: string,
  category: string,
  amount: number,
  treatment = "operating",
): Expense => ({
  identification,
  vehicle_identification: vehicleIdentification,
  rental_identification: null,
  date,
  category,
  description: category,
  amount,
  treatment,
  recurring_monthly: 0,
  receipt_path: "",
  notes: "",
});

test("normal amortization uses cent rounding and reconciles principal", () => {
  const car = loanCar();
  const beforeFirstPayment = loanBreakdownThroughMonth(car, [], "2025-01");
  assert.equal(beforeFirstPayment.byMonth.size, 0);
  assert.equal(beforeFirstPayment.balance, 40000);
  const result = loanBreakdownThroughMonth(car, [], "2025-02");
  assert.equal(Math.round(loanMonthlyPayment(car) * 100) / 100, 773.31);
  assert.deepEqual(result.byMonth.get("2025-02"), {
    payment: 773.31,
    principal: 573.31,
    interest: 200,
  });
  assert.equal(result.balance, 39426.69);
  assert.equal(result.total.principal + result.balance, 40000);
});

test("canonical assignment segments allocate revenue and estimated kilometres once with exact residuals", () => {
  const rental = { ...blankRental, identification: 41, vehicle_identification: 1,
    start_date: "2026-12-01", end_date: "2026-12-11", manually_entered_total_kilometres: 1000,
    vehicle_assignments_json: JSON.stringify([
      { vehicle_identification: 1, start_date: "2026-12-01", end_date: "2026-12-05" },
      { vehicle_identification: 2, start_date: "2026-12-05", end_date: "2026-12-08" },
      { vehicle_identification: 3, start_date: "2026-12-08", end_date: "2026-12-11" },
    ]) } as any;
  const result = rentalAssignmentSegments(rental, new Set([1, 2, 3]), 10001);
  assert.equal(result.validationError, null);
  assert.deepEqual(result.segments.map((segment) => segment.allocatedRevenueCents), [4000, 3001, 3000]);
  assert.deepEqual(result.segments.map((segment) => segment.assignedKilometres), [400, 300, 300]);
  assert.equal(result.segments.reduce((sum, segment) => sum + segment.allocatedRevenueCents, 0), 10001);
  assert.equal(result.segments.reduce((sum, segment) => sum + segment.assignedKilometres, 0), 1000);
  assert.ok(result.segments.every((segment) => segment.mileageEstimated && segment.validationError === null));
  assert.equal(result.sourceKilometres, 1000);
  assert.equal(result.mileageDiscrepancyKilometres, 0);
  assert.equal(result.hasEstimatedMileage, true);
});

test("synthetic monthly contract revenue follows calendar billing periods across vehicle switches", () => {
  const rental = { ...blankRental, identification: 43, rental_type: "monthly" as const, vehicle_identification: 1,
    start_date: "2025-12-01", end_date: "2026-03-01", monthly_rate: 1600, contract_amount_cents: 480000, revenue_allocation_method: "calendar_month",
    vehicle_assignments_json: JSON.stringify([
      { vehicle_identification: 1, start_date: "2025-12-01", end_date: "2025-12-18" },
      { vehicle_identification: 4, start_date: "2025-12-18", end_date: "2026-03-01" },
    ]) } as any;
  const result = rentalAssignmentSegments(rental, new Set([1, 4]), 480000);
  assert.deepEqual(result.segments.map((segment) => segment.allocatedRevenueCents), [87742, 392258]);
  const replacement = result.segments[1];
  assert.equal(assignedRentalRevenueForPeriodCents(replacement, "2025-12-01", "2026-01-01"), 72258);
  assert.equal(assignedRentalRevenueForPeriodCents(replacement, "2026-01-01", "2026-02-01"), 160000);
  assert.equal(assignedRentalRevenueForPeriodCents(replacement, "2026-02-01", "2026-03-01"), 160000);
  assert.equal(result.segments.reduce((sum, segment) => sum + segment.allocatedRevenueCents, 0), 480000);
});

test("canonical assignment segments use actual odometers per vehicle and preserve invalid history for review", () => {
  const rental = { ...blankRental, identification: 42, vehicle_identification: 1,
    start_date: "2026-12-01", end_date: "2026-12-11", manually_entered_total_kilometres: 1000,
    vehicle_assignments_json: JSON.stringify([
      { vehicle_identification: 1, start_date: "2026-12-01", end_date: "2026-12-05", start_km: 5000, end_km: 5400 },
      { vehicle_identification: 2, start_date: "2026-12-05", end_date: "2026-12-11", start_km: 20000, end_km: 20600 },
    ]) } as any;
  const result = rentalAssignmentSegments(rental, new Set([1, 2]), 100000);
  assert.deepEqual(result.segments.map((segment) => segment.assignedKilometres), [400, 600]);
  assert.ok(result.segments.every((segment) => !segment.mileageEstimated));
  assert.equal(result.mileageDiscrepancyKilometres, 0);
  assert.equal(result.hasEstimatedMileage, false);
  const mismatch = rentalAssignmentSegments({ ...rental, manually_entered_total_kilometres: 950 }, new Set([1, 2]), 100000);
  assert.equal(mismatch.assignedKilometres, 1000);
  assert.equal(mismatch.sourceKilometres, 950);
  assert.equal(mismatch.mileageDiscrepancyKilometres, 50);
  assert.equal(mismatch.hasEstimatedMileage, false);
  assert.deepEqual(mismatch.segments.map((segment) => segment.assignedKilometres), [400, 600]);
  const mixed = rentalAssignmentSegments({ ...rental, manually_entered_total_kilometres: 950,
    vehicle_assignments_json: JSON.stringify([
      { vehicle_identification: 1, start_date: "2026-12-01", end_date: "2026-12-05", start_km: 5000, end_km: 5400 },
      { vehicle_identification: 2, start_date: "2026-12-05", end_date: "2026-12-11" },
    ]) }, new Set([1, 2]), 100000);
  assert.deepEqual(mixed.segments.map((segment) => segment.assignedKilometres), [400, 550]);
  assert.equal(mixed.assignedKilometres, 950);
  assert.equal(mixed.mileageDiscrepancyKilometres, 0);
  assert.equal(mixed.hasEstimatedMileage, true);
  const invalid = rentalAssignmentSegments({ ...rental, vehicle_assignments_json: "[bad" }, new Set([1, 2]), 100000);
  assert.equal(invalid.segments.length, 0);
  assert.ok(invalid.validationError);
  assert.equal(invalid.unallocatedRevenueCents, 100000);
  assert.equal(invalid.mileageDiscrepancyKilometres, null);
});

test("full 60-payment schedule reconciles paid principal, interest, and zero balance", () => {
  const car = loanCar();
  const state = loanBreakdownThroughMonth(car, [], "2030-01");
  let expectedBalanceCents = 4_000_000;
  let expectedInterestCents = 0;
  const paymentCents = 77_331;
  for (let month = 0; month < 60; month += 1) {
    const interest = Math.round(expectedBalanceCents * 0.005);
    const principal = month === 59
      ? expectedBalanceCents
      : Math.min(expectedBalanceCents, Math.max(0, paymentCents - interest));
    expectedInterestCents += interest;
    expectedBalanceCents -= principal;
  }
  assert.equal(state.balance, 0);
  assert.equal(state.total.principal, 40000);
  assert.equal(state.total.interest, expectedInterestCents / 100);
  assert.equal(state.total.payment, 40000 + expectedInterestCents / 100);
});

test("lender total interest determines the rate when no monthly payment is entered", () => {
  const car = loanCar(1, { loan_total_interest: 6000 });
  assert.equal(Math.round(loanMonthlyPayment(car) * 100) / 100, 766.67);
  const state = loanBreakdownThroughMonth(car, [], "2030-01");
  assert.equal(state.balance, 0);
  assert.equal(state.total.principal, 40000);
  assert.ok(Math.abs(state.total.interest - 6000) <= 1);
});

test("rental revenue allocation across month boundaries does not duplicate the booking", () => {
  const firstMonthDays = rentalDaysWithinMonth("2025-01-31", "2025-02-02", "2025-01");
  const secondMonthDays = rentalDaysWithinMonth("2025-01-31", "2025-02-02", "2025-02");
  assert.equal(firstMonthDays, 1);
  assert.equal(secondMonthDays, 1);
  const firstMonth = allocateAmountByDays(1000, firstMonthDays, 2);
  const secondMonth = allocateAmountByDays(1000, secondMonthDays, 2);
  assert.equal(firstMonth + secondMonth, 1000);
  assert.equal(rentalDaysWithinMonth("2025-01-31", "2025-02-01", "2025-02"), 0);
  assert.equal(rentalDaysWithinMonth("2025-02-12", "2025-02-12", "2025-02"), 1);
  assert.equal(allocateAmountByDays(1000, 0, 31), 0);
});

test("extra principal is additive, reduces balance immediately, and lowers later interest", () => {
  const car = loanCar();
  const extra = entry(1, 1, "2025-02-15", "Extra finance payment — principal", 2000, "loan_principal");
  const withExtra = loanBreakdownThroughMonth(car, [extra], "2025-03");
  const scheduledOnly = loanBreakdownThroughMonth(car, [], "2025-03");
  assert.equal(withExtra.byMonth.get("2025-02")?.payment, 2773.31);
  assert.equal(withExtra.byMonth.get("2025-02")!.payment - scheduledOnly.byMonth.get("2025-02")!.payment, 2000);
  assert.equal(withExtra.byMonth.get("2025-02")?.principal, 2573.31);
  assert.equal(withExtra.balance, 36840.51);
  assert.equal(withExtra.byMonth.get("2025-03")?.interest, 187.13);
  assert.ok(withExtra.byMonth.get("2025-03")!.interest < scheduledOnly.byMonth.get("2025-03")!.interest);
  assert.equal(withExtra.total.principal + withExtra.balance, 40000);
});

test("multiple extra principal payments reduce balance in their own months", () => {
  const car = loanCar();
  const extras = [
    entry(1, 1, "2025-03-10", "Extra finance payment — principal", 1000, "loan_principal"),
    entry(2, 1, "2025-05-20", "Extra finance payment — principal", 1500, "loan_principal"),
  ];
  const state = loanBreakdownThroughMonth(car, extras, "2025-05");
  assert.ok(state.balance < loanBreakdownThroughMonth(car, [], "2025-05").balance - 2499);
  assert.equal(state.total.principal + state.balance, 40000);
  assert.ok(state.remainingPayments < loanBreakdownThroughMonth(car, [], "2025-05").remainingPayments);
});

test("a statement reconciliation above the app estimate becomes the future opening balance", () => {
  const original = loanCar();
  const before = loanBreakdownThroughMonth(original, [], "2025-04");
  const reconciled = loanCar(1, {
    loan_current_balance: before.balance + 1000,
    loan_balance_effective_date: "2025-04-30",
  });
  const state = loanBreakdownThroughMonth(reconciled, [], "2025-05", { effective_date: "2025-04-30", balance_cents: Math.round((before.balance + 1000) * 100) });
  assert.equal(state.byMonth.get("2025-05")?.interest, Math.round((before.balance + 1000) * 0.005 * 100) / 100);
  assert.equal(state.balance, Math.round((before.balance + 1000 - state.byMonth.get("2025-05")!.principal) * 100) / 100);
  assert.equal(state.confirmedBalance, before.balance + 1000);
  assert.equal(state.balanceEffectiveDate, "2025-04-30");
});

test("a statement reconciliation below the app estimate lowers future interest and remaining payments", () => {
  const original = loanCar();
  const before = loanBreakdownThroughMonth(original, [], "2025-04");
  const reconciled = loanCar(1, {
    loan_current_balance: before.balance - 1000,
    loan_balance_effective_date: "2025-04-30",
  });
  const state = loanBreakdownThroughMonth(reconciled, [], "2025-05", { effective_date: "2025-04-30", balance_cents: Math.round((before.balance - 1000) * 100) });
  const appOnly = loanBreakdownThroughMonth(original, [], "2025-05");
  assert.equal(state.byMonth.get("2025-05")?.interest, Math.round((before.balance - 1000) * 0.005 * 100) / 100);
  assert.ok(state.remainingPayments < appOnly.remainingPayments);
  assert.ok(state.estimatedPayoffMonth);
});

test("updating a reconciled balance after several payments changes only later periods", () => {
  const original = loanCar();
  const confirmed = loanCar(1, {
    loan_current_balance: 32000,
    loan_balance_effective_date: "2025-06-15",
  });
  const historyOriginal = loanBreakdownThroughMonth(original, [], "2025-06");
  const historyConfirmed = loanBreakdownThroughMonth(confirmed, [], "2025-06", { effective_date: "2025-06-15", balance_cents: 3_200_000 });
  assert.deepEqual([...historyConfirmed.byMonth], [...historyOriginal.byMonth]);
  const future = loanBreakdownThroughMonth(confirmed, [], "2025-07", { effective_date: "2025-06-15", balance_cents: 3_200_000 });
  assert.equal(future.byMonth.get("2025-07")?.interest, 160);
  assert.equal(future.confirmedBalance, 32000);
});

test("extra principal after reconciliation reduces the confirmed balance and later interest", () => {
  const car = loanCar(1, {
    loan_current_balance: 32000,
    loan_balance_effective_date: "2025-04-30",
  });
  const extra = entry(1, 1, "2025-05-15", "Extra finance payment — principal", 2000, "loan_principal");
  const reconciliation = { effective_date: "2025-04-30", balance_cents: 3_200_000 };
  const state = loanBreakdownThroughMonth(car, [extra], "2025-06", reconciliation);
  const noExtra = loanBreakdownThroughMonth(car, [], "2025-06", reconciliation);
  assert.equal(state.byMonth.get("2025-05")?.payment, noExtra.byMonth.get("2025-05")!.payment + 2000);
  assert.equal(state.byMonth.get("2025-06")?.interest, Math.round((32000 - state.byMonth.get("2025-05")!.principal) * 0.005 * 100) / 100);
  assert.ok(state.balance < noExtra.balance);
});

test("actual principal and interest portions remain represented as separate historical entries", () => {
  const car = loanCar();
  const actual = [
    entry(1, 1, "2025-02-15", "Finance payment — principal", 600, "loan_principal"),
    entry(2, 1, "2025-02-15", "Finance payment — interest", 210),
  ];
  const before = loanBreakdownThroughMonth(car, actual, "2025-02");
  const updated = loanCar(1, {
    loan_current_balance: 38000,
    loan_balance_effective_date: "2025-03-31",
  });
  const after = loanBreakdownThroughMonth(updated, actual, "2025-02");
  assert.deepEqual([...after.byMonth], [...before.byMonth]);
  assert.deepEqual(after.byMonth.get("2025-02"), { payment: 810, principal: 600, interest: 210 });
});

test("a recurring principal-labeled row matching the configured full loan payment reconciles the split as an estimate", () => {
  const car = loanCar(1, {
    loan_original_amount: 52726.42,
    loan_annual_interest_rate: 4.74,
    loan_term_months: 96,
    loan_start_date: "2026-04-05",
    loan_first_payment_date: "2026-05-05",
    loan_current_balance: 50240,
    loan_balance_effective_date: "2026-11-30",
    loan_monthly_payment: 661,
    loan_interest_method: "daily_actual_actual",
  });
  const scheduledEntry = {
    ...entry(1, 1, "2026-04-05", "Finance payment — principal", 661, "loan_principal"),
    description: "monthly finance payment",
    recurring_monthly: 1,
    recurring_start_date: "2026-04-05",
  };
  const state = loanBreakdownThroughMonth(car, [scheduledEntry], "2026-12");
  assert.equal(state.byMonth.has("2026-04"), false);
  assert.ok(state.unmatchedManualPayments.some((expense) => expense.identification === scheduledEntry.identification));
  assert.deepEqual(state.byMonth.get("2026-12"), {
    payment: 661,
    principal: 465.27,
    interest: 195.73,
  });
});

test("manual full payment replaces only that month's scheduled payment", () => {
  const car = loanCar();
  const payment = entry(1, 1, "2025-02-25", "Finance payment — full payment", 800);
  const state = loanBreakdownThroughMonth(car, [payment], "2025-03");
  assert.deepEqual(state.byMonth.get("2025-02"), {
    payment: 800,
    principal: 600,
    interest: 200,
  });
  assert.equal(state.byMonth.get("2025-03")?.interest, 197);
  assert.ok(state.byMonth.get("2025-03")!.payment > 0);
});

test("remaining schedule uses an entered full payment instead of also adding the scheduled payment",()=>{
  const car=loanCar();
  const payment=entry(1,1,"2025-02-25","Finance payment — full payment",800);
  const state=loanBreakdownThroughMonth(car,[payment],"2025-01");
  assert.deepEqual(state.remainingSchedule[0],{
    month:"2025-02",paymentDate:"2025-02-15",contractualDate:"2025-02-15",processingStatus:"configured",payment:800,principal:600,interest:200,interestPaid:200,endingBalance:39400,kind:"recorded",
  });
  assert.equal(state.remainingSchedule[1].payment,773.31);
});

test("extra principal entered after lender reconciliation changes the remaining schedule only once",()=>{
  const car=loanCar(1,{loan_current_balance:32000,loan_balance_effective_date:"2025-04-30"});
  const extra=entry(1,1,"2025-05-15","Extra finance payment — principal",2000,"loan_principal");
  const state=loanBreakdownThroughMonth(car,[extra],"2025-04",{effective_date:"2025-04-30",balance_cents:3_200_000});
  assert.equal(state.remainingSchedule[0].payment,2773.31);
  assert.equal(state.remainingSchedule[0].principal,2613.31);
  assert.equal(state.remainingSchedule[0].endingBalance,29386.69);
  assert.equal(state.remainingSchedule[1].interest,146.93);
});

test("recurring manual scheduled payments apply monthly and do not duplicate the schedule", () => {
  const car = loanCar();
  const recurring = {
    ...entry(1, 1, "2025-02-01", "Finance payment — full payment", 800),
    recurring_monthly: 1,
  };
  const state = loanBreakdownThroughMonth(car, [recurring], "2025-03");
  assert.equal(state.byMonth.get("2025-02")?.payment, 800);
  assert.equal(state.byMonth.get("2025-03")?.payment, 800);
});

test("interest-only record counts only actual paid interest and does not invent a principal payment", () => {
  const car = loanCar();
  const payment = entry(1, 1, "2025-02-25", "Finance payment — interest", 250);
  const state = loanBreakdownThroughMonth(car, [payment], "2025-02");
  assert.deepEqual(state.byMonth.get("2025-02"), {
    payment: 250,
    principal: 0,
    interest: 250,
  });
  assert.equal(state.balance,40000);
});

test("principal-only actual payment applies only recorded principal and accrues unpaid interest",()=>{
  const car=loanCar();
  const principal=entry(1,1,"2025-02-15","Finance payment — principal",600,"loan_principal");
  const state=loanBreakdownThroughMonth(car,[principal],"2025-02");
  assert.deepEqual(state.byMonth.get("2025-02"),{payment:600,principal:600,interest:200});
  assert.equal(state.balance,39600);
});

test("missed payment capitalizes unpaid interest and never counts a scheduled cash payment", () => {
  const car=loanCar();
  const missed=entry(1,1,"2025-02-10","Finance payment — missed / deferment",0);
  const state=loanBreakdownThroughMonth(car,[missed],"2025-03");
  assert.deepEqual(state.byMonth.get("2025-02"),{payment:0,principal:0,interest:200,interestPaid:0});
  assert.equal(state.balance,39627.69); // March interest uses the balance including February's unpaid interest.
  assert.equal(state.byMonth.get("2025-03")?.interest,201);
});

test("current vehicle figures expose 88 regular payments and the 1684.89 balloon on April 5 2034",()=>{
  const car=loanCar(1,{
    loan_original_amount:52726.42,
    loan_annual_interest_rate:4.74,
    loan_term_months:96,
    loan_start_date:"2026-04-05",
    loan_current_balance:50240,
    loan_balance_effective_date:"2026-11-30",
    loan_monthly_payment:661,
    loan_total_interest:10729.58,
  });
  const preScheduleRecords=[
    {...entry(1,1,"2026-04-05","Finance payment — principal",661,"loan_principal"),description:"monthly finance payment"},
    {...entry(2,1,"2026-04-05","Finance payment — principal",78.05),description:"pd protect first loan"},
  ];
  const state=loanBreakdownThroughMonth(car,preScheduleRecords,"2026-11");
  assert.equal(state.confirmedBalance,null,"a legacy date alone is not explicit reconciliation evidence");
  assert.equal(state.recordedBalance,50240);
  assert.equal(state.recordedBalanceSource,"legacy");
  assert.equal(state.remainingPaymentCount,89);
  assert.equal(state.remainingRegularPaymentCount,88);
  assert.equal(state.regularPaymentAmount,661);
  assert.equal(state.finalPaymentAmount,1684.89);
  assert.equal(state.remainingPayments,59852.89);
  assert.equal(state.projectedFutureInterest,9612.89);
  assert.equal(state.historicalActualInterest,0);
  assert.equal(state.interestReconciliationVariance,1116.69);
  assert.deepEqual(state.unmatchedManualPayments.map((record)=>record.amount),[661,78.05]);
  assert.equal(state.estimatedPayoffDate,"2034-04-05");
  assert.equal(state.remainingSchedule[0].paymentDate,"2026-12-05");
  assert.equal(state.remainingSchedule.at(-1)?.endingBalance,0);
  assert.equal(state.remainingSchedule.reduce((sum,row)=>sum+Math.round(row.payment*100),0),5_985_289);
  assert.equal(state.remainingSchedule.reduce((sum,row)=>sum+Math.round(row.principal*100),0),5_024_000);
  assert.equal(state.remainingSchedule.reduce((sum,row)=>sum+Math.round(row.interest*100),0),961_289);
  const contractual=loanContractualSummary(car);
  assert.equal(contractual.scheduledInterest,10729.58);
  assert.equal(contractual.calculatedInterest,10730.1);
  assert.equal(Math.round((contractual.calculatedInterest-contractual.scheduledInterest)*100),52);
  assert.equal(contractual.finalPaymentAmount,661.52);
  assert.equal(contractual.totalPayments,63456.52);
});

test("legacy balance entries remain usable but are not reported as statement reconciliations",()=>{
  const car=loanCar(1,{loan_current_balance:50240,loan_balance_effective_date:"2026-11-30"});
  const legacy=loanBreakdownThroughMonth(car,[],"2026-11");
  assert.equal(legacy.balance,50240);
  assert.equal(legacy.recordedBalance,50240);
  assert.equal(legacy.recordedBalanceEffectiveDate,"2026-11-30");
  assert.equal(legacy.recordedBalanceSource,"legacy");
  assert.equal(legacy.confirmedBalance,null);
  assert.equal(legacy.balanceEffectiveDate,null);
  const formal=loanBreakdownThroughMonth(car,[],"2026-11",{effective_date:"2026-11-30",balance_cents:5_024_000});
  assert.equal(formal.confirmedBalance,50240);
  assert.equal(formal.balanceEffectiveDate,"2026-11-30");
  assert.equal(formal.recordedBalanceSource,"reconciled");
});

test("insurance reimbursements offset cost but remain separate from rental revenue", () => {
  const partial = entry(1, 1, "2025-02-05", "Reimbursement — insurance received", -600);
  const full = entry(2, 1, "2025-03-05", "Reimbursement — insurance received", 1000);
  assert.equal(isInsuranceReimbursement(partial), true);
  const amount = (expense: Expense) => Math.abs(expense.amount);
  assert.equal(insuranceReimbursementsForPeriod([partial, full], "2025-02", amount, "2025-02"), 600);
  assert.equal(insuranceReimbursementsForPeriod([partial, full], "2025-03", amount, "2025-03"), 1000);
  assert.equal(netInsuranceCost(1000, 600), 400);
  assert.equal(netInsuranceCost(1000, 1000), 0);
  assert.equal(netInsuranceCost(1000, 1200), -200);
});

test("monthly insurance periods use their own amount and exclude renter-direct coverage from company cost",()=>{
  const rows=[
    {vehicle_identification:1,period_start:"2027-01-15",amount_cents:150000,responsibility:"company"},
    {vehicle_identification:1,period_start:"2027-02-15",amount_cents:165000,responsibility:"renter"},
  ];
  assert.equal(monthlyInsuranceCompanyCost(rows,1,"2027-01",1200),1500);
  assert.equal(monthlyInsuranceCompanyCost(rows,1,"2027-02",1200),0);
  assert.equal(monthlyInsuranceCompanyCost(rows,2,"2027-02",700),700);
});

test("late reimbursement offsets its coverage month while cash flow records its receipt month",()=>{
  const receipt={vehicle_identification:1,period_start:"2027-01-15",transaction_date:"2027-03-08",amount_cents:75000,status:"posted"};
  assert.equal(insuranceReimbursementsForCoverageMonth([receipt],[1],"2027-01","2027-03-31"),750);
  assert.equal(insuranceReceiptsForCashMonth([receipt],[1],"2027-01","2027-03-31"),0);
  assert.equal(insuranceReceiptsForCashMonth([receipt],[1],"2027-03","2027-03-31"),750);
  assert.equal(insuranceReimbursementsForCoverageMonth([{...receipt,status:"void"}],[1],"2027-01","2027-03-31"),0);
  const cashFlow=3000+insuranceReceiptsForCashMonth([receipt],[1],"2027-03","2027-03-31")-1500;
  assert.equal(cashFlow,2250);
});

test("recorded insurance replaces configured automatic cost for that month", () => {
  const car = loanCar();
  const recorded = entry(1, 1, "2025-02-08", "Insurance — fixed", 1000);
  const applies = (expense: Expense, month: string) => expense.date.slice(0, 7) === month;
  const amount = (expense: Expense) => expense.amount;
  assert.equal(insuranceCostForPeriod([recorded], car, "2025-02", 1000, applies, amount, "2025-02"), 1000);
  assert.equal(insuranceCostForPeriod([], car, "2025-02", 1000, applies, amount, "2025-02"), 1000);
  assert.equal(insuranceCostForPeriod([recorded], car, "2025-03", 1200, applies, amount, "2025-03"), 1200);
});

test("different vehicles retain independent schedules and combined totals add", () => {
  const first = loanCar(1);
  const second = loanCar(2, {
    loan_original_amount: 25000,
    loan_annual_interest_rate: 8,
    loan_term_months: 48,
    purchase_price: 25000,
  });
  const entries = [
    entry(1, 1, "2025-02-10", "Extra finance payment — principal", 500, "loan_principal"),
    entry(2, 2, "2025-02-12", "Finance payment — full payment", 700),
  ];
  const firstState = loanBreakdownThroughMonth(first, entries, "2025-02");
  const secondState = loanBreakdownThroughMonth(second, entries, "2025-02");
  assert.equal(firstState.byMonth.get("2025-02")?.payment, 1273.31);
  assert.equal(secondState.byMonth.get("2025-02")?.payment, 700);
  assert.equal(firstState.total.payment + secondState.total.payment, 1973.31);
  assert.equal(firstState.total.principal + secondState.total.principal + firstState.balance + secondState.balance, 65000);
  const insuranceOne = entry(3, 1, "2025-02-14", "Insurance — fixed", 1000);
  const insuranceTwo = entry(4, 2, "2025-02-14", "Insurance — fixed", 700);
  const applies = (expense: Expense, month: string) => expense.date.slice(0, 7) === month;
  const amount = (expense: Expense) => expense.amount;
  assert.equal(insuranceCostForPeriod([insuranceOne, insuranceTwo], first, "2025-02", 0, applies, amount, "2025-02"), 1000);
  assert.equal(insuranceCostForPeriod([insuranceOne, insuranceTwo], second, "2025-02", 0, applies, amount, "2025-02"), 700);
});

test("changing expense categories resets reimbursement and principal treatments", () => {
  assert.equal(
    treatmentForExpenseCategory("Reimbursement — insurance received", "Maintenance & repairs", "operating"),
    "insurance_reimbursement",
  );
  assert.equal(
    treatmentForExpenseCategory("Maintenance & repairs", "Reimbursement — insurance received", "insurance_reimbursement"),
    "operating",
  );
  assert.equal(
    treatmentForExpenseCategory("Maintenance & repairs", "Finance payment — principal", "loan_principal"),
    "operating",
  );
});

test("expense category suggestions distinguish operating, principal, interest, capital and reimbursement",()=>{
  assert.equal(suggestTreatmentForExpenseCategory("Insurance — fixed"),"operating");
  assert.equal(suggestTreatmentForExpenseCategory("Finance payment — principal"),"loan_principal");
  assert.equal(suggestTreatmentForExpenseCategory("Extra finance payment — principal"),"loan_principal");
  assert.equal(suggestTreatmentForExpenseCategory("Finance payment — interest"),"operating");
  assert.equal(suggestTreatmentForExpenseCategory("Capital purchase / improvement"),"capital");
  assert.equal(suggestTreatmentForExpenseCategory("Reimbursement — insurance received"),"insurance_reimbursement");
  assert.equal(suggestTreatmentForExpenseCategory("Maintenance & repairs"),"operating");
  assert.equal(suggestTreatmentForExpenseCategory("Finance payment — full payment"),"review");
  for (const category of ["Registration & licensing — fixed", "Parking / storage — fixed", "Charging / fuel", "Tires", "Cleaning / detailing", "Supplies", "Admin / service costs", "Other monthly expense"])
    assert.equal(suggestTreatmentForExpenseCategory(category), "operating", category);
});

test("insurance with loan-principal treatment is inconsistent and suggests operating",()=>{
  const suggestion=suggestTreatmentForExpenseCategory("Insurance — fixed");
  assert.equal(suggestion,"operating");
  assert.equal(expenseTreatmentIsConsistent("Insurance — fixed","loan_principal"),false);
  assert.equal(expenseTreatmentIsConsistent("Insurance — fixed",suggestion),true);
  assert.equal(treatmentForExpenseCategory("Insurance — fixed","Insurance — fixed","shareholder_advance"),"shareholder_advance");
});

test("recurring expense dates bound forecast months without generating occurrences",()=>{
  const recurring={date:"2026-01-10",recurring_start_date:"2026-02-15",recurring_end_date:"2026-04-05"};
  assert.equal(recurringExpenseAppliesToMonth(recurring,"2026-01"),false);
  assert.equal(recurringExpenseAppliesToMonth(recurring,"2026-02"),true);
  assert.equal(recurringExpenseAppliesToMonth(recurring,"2026-04"),true);
  assert.equal(recurringExpenseAppliesToMonth(recurring,"2026-05"),false);
  assert.equal(recurringExpenseMonthCount(recurring,"2026-12"),3);
  assert.equal(recurringExpenseMonthCount({...recurring,recurring_end_date:"2026-01-31"},"2026-12"),0);
  assert.deepEqual(validateRecurringExpenseDates("","", "2026-01-10"),{recurring_start_date:"2026-01-10",recurring_end_date:null});
  assert.throws(()=>validateRecurringExpenseDates("2026-04-01","2026-03-31","2026-01-01"),/cannot be earlier/);
  assert.throws(()=>validateRecurringExpenseDates("2026-02-30",null,"2026-01-01"),/valid calendar dates/);
});
