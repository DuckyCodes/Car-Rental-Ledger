import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { useLedgerCalculations } from "../src/hooks/useLedgerCalculations";
import type { Car, Rental } from "../src/model";
import { timeBasedVehicleDepreciationCents } from "../src/vehicleDepreciation";

const car = {
  identification: 1,
  name: "Synthetic sedan",
  make_model: "Test model",
  year: 2024,
  purchase_date: "2024-01-01",
  purchase_price: 20000,
  current_value: 15000,
  odometer_km: 10000,
  depreciation_per_km: 0.1,
  depreciation_model: "mileage",
  annual_decline_rate: 0,
  residual_value: 0,
  personal_insurance_monthly: 0,
  commercial_insurance_daily: 0,
  loan_original_amount: 0,
  loan_annual_interest_rate: 0,
  loan_term_months: 0,
  loan_start_date: null,
  loan_current_balance: 0,
  loan_balance_effective_date: null,
  loan_monthly_payment: 0,
  loan_total_interest: 0,
} as unknown as Car;

const rental = {
  identification: 1,
  rental_type: "short_term",
  vehicle_identification: 1,
  booking_source: "Direct",
  start_date: "2026-12-10",
  end_date: "2026-12-15",
  start_km: 1000,
  end_km: 1250,
  manually_entered_total_kilometres: 0,
  direct_total_income: 500,
  daily_rate: 100,
  weekly_rate: 0,
  use_weekly_package: 0,
  weekly_discount_percent: 0,
  extra_km_revenue: 0,
  turo_gross_income: 0,
  turo_fee: 0,
  turo_provincial_sales_tax: 0,
  turo_goods_services_tax: 0,
  on_trip_charging_fee: 0,
  post_trip_charging_fee: 0,
  ticket_fee: 0,
  included_km_per_day: 0,
  extra_km_rate: 0,
  deposit_collected: 0,
  deposit_returned: 0,
  other_revenue: 0,
} as unknown as Rental;

function Probe() {
  useLedgerCalculations({
    cars: [car], rentals: [rental], expenses: [], insuranceRecords: [],
    insuranceReimbursementTransactions: [], insuranceCashPayments: [], valuations: [],
    month: "2026-12", allTimeBasis: "full-month", search: "", carFilter: "all",
    vehicleFilter: "all", depreciationCarIdentification: 0,
  });
  return React.createElement("span", null, "rendered");
}

let probePerformance: ReturnType<typeof useLedgerCalculations>["vehiclePerformanceFor"] extends (car: Car) => infer Result ? Result : never;
let probeOtherRentalIncome = 0;
let probeCashFlow = 0;
let probeTimeBasedDepreciation: ReturnType<typeof useLedgerCalculations>["vehicleDepreciationForSelectedPeriod"] extends (car: Car) => infer Result ? Result : never;
function DepreciationProbe() {
  const declining = { ...car, depreciation_model: "declining_balance", annual_decline_rate: 0.2, residual_value: 1000 } as Car;
  const result = useLedgerCalculations({
    cars: [declining], rentals: [rental], expenses: [], insuranceRecords: [], insuranceReimbursementTransactions: [],
    insuranceCashPayments: [], valuations: [], month: "2026-12", allTimeBasis: "full-month", search: "", carFilter: "all",
    vehicleFilter: "all", depreciationCarIdentification: 1,
  });
  probeTimeBasedDepreciation = result.vehicleDepreciationForSelectedPeriod(declining);
  return React.createElement("span", null, "depreciation probe");
}

function FinanceProbe({ transactions }: { transactions: any[] }) {
  const result = useLedgerCalculations({
    cars: [car], rentals: [rental], expenses: [{ identification: 100, vehicle_identification: 1, rental_identification: null,
      date: "2026-12-20", category: "Finance payment — principal", description: "legacy principal row", amount: 661,
      treatment: "loan_principal", recurring_monthly: 0, receipt_path: "", notes: "" }], insuranceRecords: [],
    insuranceReimbursementTransactions: [], insuranceCashPayments: [], valuations: [], dashboardTransactions: transactions,
    month: "2026-12", allTimeBasis: "full-month", search: "", carFilter: "all", vehicleFilter: "all", depreciationCarIdentification: 0,
  });
  probePerformance = result.vehiclePerformanceFor(car);
  return React.createElement("span", null, "finance probe");
}

test("short-term rental assignment expansion can calculate revenue without Turo income", () => {
  assert.equal(renderToStaticMarkup(React.createElement(Probe)), "<span>rendered</span>");
});

test("vehicle report period helper agrees with canonical declining-balance depreciation", () => {
  renderToStaticMarkup(React.createElement(DepreciationProbe));
  const declining = { ...car, depreciation_model: "declining_balance" as const, annual_decline_rate: 0.2, residual_value: 1000 };
  assert.equal(probeTimeBasedDepreciation, timeBasedVehicleDepreciationCents(declining, "2026-12-01", "2027-01-01")! / 100);
});

test("legacy principal expenses affect per-vehicle cash only after a posted payment exists", () => {
  renderToStaticMarkup(React.createElement(FinanceProbe, { transactions: [] }));
  assert.equal(probePerformance.principal, 0);
  const cashExpensesWithoutPrincipalPayment = probePerformance.cashExpenses;
  assert.ok(cashExpensesWithoutPrincipalPayment >= 0, "modeled insurance cash remains visible without a loan payment");
  renderToStaticMarkup(React.createElement(FinanceProbe, { transactions: [{ transaction_date: "2026-12-20", type: "expense_payment",
    amount_cents: 66_100, source_type: "expense", source_id: 100, vehicle_identification: 1, status: "posted", funding_source: "business_account",
    expense_category: "Finance payment — principal", expense_treatment: "loan_principal" }] }));
  assert.equal(probePerformance.principal, 661);
  assert.equal(probePerformance.cashExpenses, cashExpensesWithoutPrincipalPayment + 661);
});

function DepositRevenueProbe({ depositCollected, depositReturned, otherRevenue = 0, fees = {} }: { depositCollected: number; depositReturned: number; otherRevenue?: number; fees?: Partial<Rental> }) {
  const depositRental = { ...rental, deposit_collected: depositCollected, deposit_returned: depositReturned, other_revenue: otherRevenue, ...fees } as Rental;
  const result = useLedgerCalculations({
    cars: [car], rentals: [depositRental], expenses: [], insuranceRecords: [], insuranceReimbursementTransactions: [],
    insuranceCashPayments: [], valuations: [], month: "2026-12", allTimeBasis: "full-month", search: "", carFilter: "all",
    vehicleFilter: "all", depreciationCarIdentification: 0,
  });
  probePerformance = result.vehiclePerformanceFor(car);
  return React.createElement("span", null, "deposit probe");
}

function MonthlyFallbackProbe({ explicit = false }: { explicit?: boolean }) {
  const monthlyRental = {
    ...rental, rental_type: "monthly", start_date: "2026-12-01", end_date: "2027-01-01", contract_amount_cents: explicit ? 100000 : null,
    monthly_rate: 1000, fsd_monthly_charge_cents: 1000, premium_connectivity_monthly_charge_cents: 500,
    other_recurring_monthly_charge_cents: 2500, insurance_arrangement: "fixed_contribution", insurance_fixed_monthly_contribution_cents: 3500,
  } as Rental;
  const result = useLedgerCalculations({
    cars: [car], rentals: [monthlyRental], expenses: [], insuranceRecords: [], insuranceReimbursementTransactions: [],
    insuranceCashPayments: [], valuations: [], month: "2026-12", allTimeBasis: "full-month", search: "", carFilter: "all",
    vehicleFilter: "all", depreciationCarIdentification: 0,
  });
  probePerformance = result.vehiclePerformanceFor(car);
  return React.createElement("span", null, "monthly fallback probe");
}

function RetainedDepositProbe({ vehicleFilter, transactions, month = "2026-12" }: { vehicleFilter: string; transactions: any[]; month?: string }) {
  const result = useLedgerCalculations({
    cars: [car], rentals: [rental], expenses: [], insuranceRecords: [], insuranceReimbursementTransactions: [],
    insuranceCashPayments: [], valuations: [], dashboardTransactions: transactions,
    month, allTimeBasis: "full-month", search: "", carFilter: "all", vehicleFilter, depreciationCarIdentification: 0,
  });
  probePerformance = result.vehiclePerformanceFor(car);
  probeOtherRentalIncome = result.otherRentalIncome;
  probeCashFlow = result.cashFlow;
  return React.createElement("span", null, "retained deposit probe");
}

test("refundable deposits do not become rental revenue when not returned or explicitly retained", () => {
  renderToStaticMarkup(React.createElement(DepositRevenueProbe, { depositCollected: 500, depositReturned: 0 }));
  assert.equal(probePerformance.revenue, 500);
  renderToStaticMarkup(React.createElement(DepositRevenueProbe, { depositCollected: 500, depositReturned: 500 }));
  assert.equal(probePerformance.revenue, 500, "a recorded refund does not alter earned rental contract revenue");
  renderToStaticMarkup(React.createElement(DepositRevenueProbe, { depositCollected: 500, depositReturned: 0, otherRevenue: 75 }));
  assert.equal(probePerformance.revenue, 575, "separately recorded other vehicle income remains included");
  renderToStaticMarkup(React.createElement(DepositRevenueProbe, { depositCollected: 500, depositReturned: 0, fees: { late_fee: 10, add_on_fee: 20, drop_off_fee: 5, damage_fee: 7, admin_fee: 8, cleaning_fee: 9 } }));
  assert.equal(probePerformance.revenue, 559, "recorded short-term fee income remains included without deposit inference");
  renderToStaticMarkup(React.createElement(DepositRevenueProbe, { depositCollected: 0, depositReturned: 0, otherRevenue: 20, fees: { booking_source: "Turo", late_fee: 5 } }));
  assert.equal(probePerformance.revenue, 525, "fallback Turo rentals follow the shared contract formula when platform gross is absent");
  renderToStaticMarkup(React.createElement(DepositRevenueProbe, { depositCollected: 0, depositReturned: 0, otherRevenue: 20, fees: { booking_source: "Turo", turo_gross_income: 600, turo_fee: 50, late_fee: 5 } }));
  assert.equal(probePerformance.revenue, 550, "recorded Turo gross and fee calculation stays authoritative without adding itemized fallback fees again");
});

test("monthly revenue fallback includes recurring add-ons only when no agreed contract total exists", () => {
  renderToStaticMarkup(React.createElement(MonthlyFallbackProbe));
  assert.equal(probePerformance.revenue, 1075);
  renderToStaticMarkup(React.createElement(MonthlyFallbackProbe, { explicit: true }));
  assert.equal(probePerformance.revenue, 1000, "explicit contract total remains authoritative and add-ons are not duplicated");
});

test("posted retained deposits affect period and vehicle P&L once without creating another cash inflow", () => {
  const retained = [
    { transaction_date: "2026-12-12", type: "deposit_retained", amount_cents: 2000, source_type: "rental", source_id: rental.identification, vehicle_identification: 1, status: "posted" },
    { transaction_date: "2026-12-14", type: "deposit_retained", amount_cents: 3000, source_type: "rental", source_id: rental.identification, vehicle_identification: 2, status: "posted" },
    { transaction_date: "2026-12-15", type: "deposit_retained", amount_cents: 4000, source_type: "rental", source_id: rental.identification, vehicle_identification: 1, status: "pending" },
    { transaction_date: "2027-01-02", type: "deposit_retained", amount_cents: 5000, source_type: "rental", source_id: rental.identification, vehicle_identification: 1, status: "posted" },
    { transaction_date: "2099-01-02", type: "deposit_retained", amount_cents: 9000, source_type: "rental", source_id: rental.identification, vehicle_identification: 1, status: "posted" },
  ];
  renderToStaticMarkup(React.createElement(RetainedDepositProbe, { vehicleFilter: "all", transactions: [] }));
  const cashFlowWithoutRetainedDeposit = probeCashFlow;
  renderToStaticMarkup(React.createElement(RetainedDepositProbe, { vehicleFilter: "all", transactions: retained }));
  assert.equal(probeOtherRentalIncome, 50, "only posted retention transactions dated in the selected period count");
  assert.equal(probePerformance.otherRentalIncome, 20, "vehicle performance includes only transactions explicitly linked to that vehicle");
  assert.equal(probePerformance.operatingProfit, probePerformance.revenue - probePerformance.operatingCosts + 20);
  assert.equal(probeCashFlow, cashFlowWithoutRetainedDeposit, "original deposit receipts already record cash");
  renderToStaticMarkup(React.createElement(RetainedDepositProbe, { vehicleFilter: "all", transactions: retained, month: "all" }));
  assert.equal(probeOtherRentalIncome, 50, "all-time reports end at today and exclude future-dated postings");
  assert.ok(Math.abs(probePerformance.completedOperatingProfit - (probePerformance.completedRevenue + 20 - probePerformance.operatingCosts)) < 1e-8,
    "vehicle completed profit includes past retained income but excludes future-dated retained postings");
  renderToStaticMarkup(React.createElement(RetainedDepositProbe, { vehicleFilter: "1", transactions: retained }));
  assert.equal(probeOtherRentalIncome, 20, "vehicle-filtered fleet report retains only that vehicle's posted income");
});
