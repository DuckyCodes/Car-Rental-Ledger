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
