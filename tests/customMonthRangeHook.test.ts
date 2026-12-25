import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { useLedgerCalculations } from "../src/hooks/useLedgerCalculations";
import type { Car, Expense, Rental, VehicleFinancingLedger } from "../src/model";

const car = {
  identification: 1, name: "Range test car", make_model: "Test", year: 2022,
  purchase_date: "2026-01-01", purchase_price: 20000, current_value: 14000,
  odometer_km: 40000, depreciation_per_km: 0.1, depreciation_model: "mileage",
  annual_decline_rate: 0, residual_value: 0, personal_insurance_monthly: 100,
  commercial_insurance_daily: 0, loan_original_amount: 12000,
  loan_annual_interest_rate: 0.12, loan_term_months: 12,
  loan_start_date: "2027-01-01", loan_current_balance: 0,
  loan_lender: "Test lender",
  loan_balance_effective_date: null, loan_monthly_payment: 1066.19,
  loan_total_interest: 794.28,
} as unknown as Car;
const switchedCar = { ...car, identification: 2, name: "Second assignment car", personal_insurance_monthly: 0,
  loan_original_amount: 0, loan_annual_interest_rate: 0, loan_term_months: 0, loan_start_date: null,
  loan_lender: "", loan_agreement_reference: "", loan_first_payment_date: null,
  loan_monthly_payment: 0, loan_total_interest: 0 } as unknown as Car;

const rental = {
  identification: 1, rental_type: "short_term", vehicle_identification: 1,
  booking_source: "Direct", start_date: "2027-01-25", end_date: "2027-02-05",
  start_km: 1000, end_km: 1240, manually_entered_total_kilometres: 0,
  vehicle_assignments_json: JSON.stringify([
    { vehicle_identification: 1, start_date: "2027-01-25", end_date: "2027-02-01" },
    { vehicle_identification: 2, start_date: "2027-02-01", end_date: "2027-02-05" },
  ]),
  direct_total_income: 1200, daily_rate: 100, weekly_rate: 0, use_weekly_package: 0,
  weekly_discount_percent: 0, extra_km_revenue: 0, turo_gross_income: 0, turo_fee: 0,
  turo_provincial_sales_tax: 0, turo_goods_services_tax: 0,
  on_trip_charging_fee: 0, post_trip_charging_fee: 0, ticket_fee: 0,
  included_km_per_day: 0, extra_km_rate: 0, deposit_collected: 0,
  deposit_returned: 0, other_revenue: 0,
} as unknown as Rental;

const recurringExpense = {
  identification: 1, vehicle_identification: 1, rental_identification: null,
  date: "2027-01-01", category: "Maintenance", description: "Monthly service",
  amount: 40, treatment: "expense", recurring_monthly: 1, receipt_path: "", notes: "",
  recurring_start_date: "2027-01-01", recurring_end_date: null,
} as unknown as Expense;

type Snapshot = ReturnType<typeof useLedgerCalculations>;
function calculate(month: string, customMonthRange?: { startMonth: string; endMonth: string }, vehicleLoanLedgers: Record<number, VehicleFinancingLedger> = {}, cars: Car[] = [car, switchedCar]): Snapshot {
  let result: Snapshot | undefined;
  function Probe() {
    result = useLedgerCalculations({
      cars, vehicleLoanLedgers, rentals: [rental], expenses: [recurringExpense], insuranceRecords: [],
      insuranceReimbursementTransactions: [], insuranceCashPayments: [], valuations: [],
      month, customMonthRange, allTimeBasis: "full-month", search: "", carFilter: "all",
      vehicleFilter: "all", depreciationCarIdentification: 1,
    });
    return React.createElement("span");
  }
  renderToStaticMarkup(React.createElement(Probe));
  assert.ok(result);
  return result;
}

test("whole-month range reconciles service allocation, recurring costs, insurance and loan flows", () => {
  const january = calculate("2027-01");
  const february = calculate("2027-02");
  const range = calculate("2027-01", { startMonth: "2027-01", endMonth: "2027-02" });

  assert.equal(range.revenue, january.revenue + february.revenue);
  assert.equal(range.monthKm, january.monthKm + february.monthKm);
  assert.equal(range.revenue, range.vehiclePerformanceFor(car).revenue + range.vehiclePerformanceFor(switchedCar).revenue);
  assert.equal(range.monthKm, range.vehiclePerformanceFor(car).rentalKm + range.vehiclePerformanceFor(switchedCar).rentalKm);
  assert.equal(Math.round(range.monthExpenses * 100), Math.round((
    range.vehiclePerformanceFor(car).operatingCosts + range.vehiclePerformanceFor(switchedCar).operatingCosts
      + range.vehiclePerformanceFor(car).financingInterest + range.vehiclePerformanceFor(switchedCar).financingInterest) * 100));
  assert.equal(Math.round(range.operatingProfit * 100), Math.round((range.vehiclePerformanceFor(car).operatingProfit + range.vehiclePerformanceFor(switchedCar).operatingProfit) * 100));
  assert.equal(Math.round(range.estimatedDep * 100), Math.round((range.vehiclePerformanceFor(car).depreciation + range.vehiclePerformanceFor(switchedCar).depreciation) * 100));
  assert.equal(Math.round(range.profit * 100), Math.round((range.vehiclePerformanceFor(car).estimatedProfit + range.vehiclePerformanceFor(switchedCar).estimatedProfit) * 100));
  assert.equal(range.vehiclePerformanceFor(car).estimatedRentalKm,
    january.vehiclePerformanceFor(car).estimatedRentalKm + february.vehiclePerformanceFor(car).estimatedRentalKm);
  assert.equal(range.vehiclePerformanceFor(switchedCar).estimatedRentalKm,
    january.vehiclePerformanceFor(switchedCar).estimatedRentalKm + february.vehiclePerformanceFor(switchedCar).estimatedRentalKm);
  assert.equal(range.automaticInsurance, january.automaticInsurance + february.automaticInsurance);
  assert.equal(range.automaticFinance, january.automaticFinance + february.automaticFinance);
  assert.equal(range.automaticPrincipal, january.automaticPrincipal + february.automaticPrincipal);
  assert.equal(range.automaticInterest, january.automaticInterest + february.automaticInterest);
  assert.equal(range.monthExpenses, january.monthExpenses + february.monthExpenses);
  assert.equal(range.totalLoanBalance, 12000, "forecast installments do not lower the actual outstanding balance");
  assert.notEqual(range.totalLoanBalance, january.totalLoanBalance + february.totalLoanBalance);
});

test("vehicle-owned loan, insurance, and recurring costs stay with their vehicle after a rental swap", () => {
  const february = calculate("2027-02");
  const originalVehicle = february.vehiclePerformanceFor(car);
  const rentalVehicle = february.vehiclePerformanceFor(switchedCar);

  assert.equal(originalVehicle.revenue, 0);
  assert.ok(rentalVehicle.revenue > 0);
  assert.ok(originalVehicle.loanBalance > 0);
  assert.equal(originalVehicle.principal, 0, "projected principal is not reported as paid cash");
  assert.equal(rentalVehicle.loanBalance, 0);
  assert.equal(rentalVehicle.principal, 0);
  assert.ok(originalVehicle.operatingCosts >= 140, "car 1 retains its monthly insurance and assigned recurring cost");
  assert.equal(rentalVehicle.operatingCosts, 415.87, "car 2 retains only its own fleet-default insurance after the rental swap");
});

test("future first installments do not show repaid principal or lower the dashboard balance", () => {
  const december = calculate("2026-12");
  const performance = december.vehiclePerformanceFor(car);
  assert.equal(december.automaticFinance, 0);
  assert.equal(december.automaticPrincipal, 0);
  assert.equal(performance.principalPaid, 0);
  assert.equal(performance.loanBalance, 12000);
  const costSummary = december.vehicleCostSummary(car);
  assert.equal(costSummary.principalPaid, 0);
  assert.equal(costSummary.loanBalance, 12000);

  const afterContractualDueDate = calculate("2027-02");
  const futurePerformance = afterContractualDueDate.vehiclePerformanceFor(car);
  assert.equal(futurePerformance.principalPaid, 0, "elapsed schedule dates are not payment evidence");
  assert.equal(futurePerformance.loanBalance, 12000, "no posted principal keeps the estimate at original principal");
  assert.equal(afterContractualDueDate.totalLoanPrincipalPaid, 0);
  assert.ok(futurePerformance.remainingLoanPayments > 0, "future schedule remains forecast separately from paid principal");
});

test("placeholder loan start date and pending or void rows do not establish an actual balance", () => {
  const placeholder = { ...car, loan_lender: "", loan_agreement_reference: "", loan_first_payment_date: null, loan_start_date: "2026-12-18" } as Car;
  const ledger: VehicleFinancingLedger = { transactions: [
    { identification: 1, vehicle_identification: 1, transaction_date: "2026-12-19", transaction_type: "scheduled_payment", principal_cents: 10000, interest_cents: 1000, fees_cents: 0, expense_identification: null, status: "pending", payment_reference: "", notes: "", idempotency_key: "pending" },
    { identification: 2, vehicle_identification: 1, transaction_date: "2026-12-20", transaction_type: "scheduled_payment", principal_cents: 10000, interest_cents: 1000, fees_cents: 0, expense_identification: null, status: "void", payment_reference: "", notes: "", idempotency_key: "void" },
  ], legacy_expenses: [], reconciliations: [], documents: [], revisions: [] };
  const result = calculate("2026-12", undefined, { 1: ledger }, [placeholder]);
  const performance = result.vehiclePerformanceFor(placeholder);
  assert.equal(performance.loanBalance, null);
  assert.match(performance.loanBalanceSource || "", /Unavailable/);
});

test("posted lender transaction plus positive original principal establishes an estimate without a lender field", () => {
  const vehicle = { ...car, loan_lender: "", loan_agreement_reference: "", loan_first_payment_date: null, loan_start_date: "2026-12-18" } as Car;
  const ledger: VehicleFinancingLedger = { transactions: [
    { identification: 3, vehicle_identification: 1, transaction_date: "2026-12-20", transaction_type: "scheduled_payment", principal_cents: 10000, interest_cents: 1000, fees_cents: 0, expense_identification: null, status: "posted", payment_reference: "statement ref", notes: "", idempotency_key: "posted" },
  ], legacy_expenses: [], reconciliations: [], documents: [], revisions: [] };
  const result = calculate("2026-12", undefined, { 1: ledger }, [vehicle]);
  const performance = result.vehiclePerformanceFor(vehicle);
  assert.equal(performance.loanBalance, 11900);
  assert.match(performance.loanBalanceSource || "", /Estimate from original principal and posted principal/);
  assert.equal(performance.principalPaid, 100);
});

test("RBC and TD vehicles keep full estimated principal after first-payment dates without posted transactions", () => {
  const rbc = { ...car, identification: 3, name: "RBC vehicle", loan_original_amount: 50913.72,
    loan_monthly_payment: 653.54, loan_start_date: "2026-12-17", loan_first_payment_date: "2027-01-16" } as Car;
  const td = { ...car, identification: 4, name: "TD vehicle", loan_original_amount: 50219.15,
    loan_monthly_payment: 643.69, loan_start_date: "2026-12-18", loan_first_payment_date: "2027-01-17",
    loan_lender: "TD Auto Finance", loan_processing_delay_rule: "unresolved" } as Car;
  const report = calculate("2027-02", undefined, {}, [rbc, td]);
  for (const vehicle of [rbc, td]) {
    const performance = report.vehiclePerformanceFor(vehicle);
    assert.equal(performance.principalPaid, 0);
    assert.equal(performance.principal, 0);
    assert.equal(performance.loanBalance, vehicle.loan_original_amount);
    assert.ok(performance.remainingLoanPayments > 0);
  }
  assert.equal(report.totalLoanPrincipalPaid, 0);
  assert.equal(report.totalLoanBalance, rbc.loan_original_amount + td.loan_original_amount);
});

test("balance provenance distinguishes a dated legacy value from a formal statement reconciliation", () => {
  const legacy = { ...car, loan_current_balance: 50240, loan_balance_effective_date: "2026-11-30" } as Car;
  const legacyPerformance = calculate("2026-12", undefined, {}, [legacy, switchedCar]).vehiclePerformanceFor(legacy);
  assert.equal(legacyPerformance.loanBalance, 50240, "the legacy amount remains usable");
  assert.match(legacyPerformance.loanBalanceSource || "", /Unverified legacy balance · 2026-11-30/);

  const reconciledLedger: VehicleFinancingLedger = { transactions: [], legacy_expenses: [], documents: [], revisions: [],
    reconciliations: [{ identification: 1, vehicle_identification: 1, effective_date: "2026-11-30", balance_cents: 5_024_000, source_reference: "Statement 2026-11", notes: "", actor_name: "Test", created_at: "2026-12-01" }] };
  const reconciledPerformance = calculate("2026-12", undefined, { 1: reconciledLedger }, [legacy, switchedCar]).vehiclePerformanceFor(legacy);
  assert.equal(reconciledPerformance.loanBalance, 50240);
  assert.match(reconciledPerformance.loanBalanceSource || "", /Statement reconciled · 2026-11-30/);
});

test("formal and dated balance evidence remain visible when original principal is missing", () => {
  const incomplete = { ...car, identification: 7, loan_original_amount: 0, loan_lender: "", loan_agreement_reference: "",
    loan_first_payment_date: null, loan_current_balance: 0, loan_balance_effective_date: null } as Car;
  const statement: VehicleFinancingLedger = { transactions: [], legacy_expenses: [], documents: [], revisions: [],
    reconciliations: [{ identification: 2, vehicle_identification: 7, effective_date: "2026-11-30", balance_cents: 450_000, source_reference: "Statement", notes: "", actor_name: "Test", created_at: "2026-12-01" }] };
  const report = calculate("2026-12", undefined, { 7: statement }, [incomplete]);
  const performance = report.vehiclePerformanceFor(incomplete);
  assert.equal(performance.loanBalance, 4500);
  assert.match(performance.loanBalanceSource || "", /Statement reconciled · 2026-11-30/);
  assert.equal(report.vehicleCostSummary(incomplete).loanBalance, 4500);

  const legacy = { ...incomplete, loan_current_balance: 3800, loan_balance_effective_date: "2026-11-30" } as Car;
  const legacyReport = calculate("2026-12", undefined, {}, [legacy]);
  assert.equal(legacyReport.vehiclePerformanceFor(legacy).loanBalance, 3800);
  assert.match(legacyReport.vehiclePerformanceFor(legacy).loanBalanceSource || "", /Unverified legacy balance/);
  assert.equal(legacyReport.vehicleCostSummary(legacy).loanBalance, 3800);

  const undatedLegacy = { ...incomplete, loan_current_balance: 3800 } as Car;
  const undatedReport = calculate("2026-12", undefined, {}, [undatedLegacy]);
  assert.equal(undatedReport.vehiclePerformanceFor(undatedLegacy).loanBalance, 3800);
  assert.match(undatedReport.vehiclePerformanceFor(undatedLegacy).loanBalanceSource || "", /without effective date/);

  const identifiedWithoutBalance = { ...incomplete, loan_lender: "Synthetic lender", loan_first_payment_date: "2026-12-18" } as Car;
  const unknownReport = calculate("2026-12", undefined, {}, [identifiedWithoutBalance]);
  assert.equal(unknownReport.vehiclePerformanceFor(identifiedWithoutBalance).loanBalance, null,
    "a lender and payment date identify a loan but do not prove a zero balance without principal or dated statement");
});

test("posted actual loan transactions reduce balance and drive paid principal without double counting forecasts", () => {
  const actualCar = { ...car, loan_start_date: "2026-01-01", loan_first_payment_date: "2026-02-01" } as Car;
  const ledgers: Record<number, VehicleFinancingLedger> = { 1: {
    transactions: [{ identification: 1, vehicle_identification: 1, transaction_date: "2026-02-01", transaction_type: "scheduled_payment",
      principal_cents: 96619, interest_cents: 10000, fees_cents: 0, expense_identification: null, status: "posted",
      payment_reference: "Statement line", notes: "", idempotency_key: "test-posted", created_at: "2026-02-01" }],
    legacy_expenses: [], reconciliations: [], documents: [], revisions: [],
  } };
  const february = calculate("2026-02", undefined, ledgers, [actualCar, switchedCar]);
  const performance = february.vehiclePerformanceFor(actualCar);
  const withoutPayment = calculate("2026-02", undefined, { 1: { ...ledgers[1], transactions: [] } }, [actualCar, switchedCar]).vehiclePerformanceFor(actualCar);
  assert.equal(performance.loanBalance, 11033.81);
  assert.equal(performance.principalPaid, 966.19);
  assert.equal(performance.principal, 966.19);
  assert.equal(performance.interestPaid, 100);
  assert.equal(performance.cashExpenses, withoutPayment.cashExpenses + performance.principal + performance.interestPaid + performance.feesPaid,
    "posted loan cash is added once alongside the same modeled insurance baseline");
});
