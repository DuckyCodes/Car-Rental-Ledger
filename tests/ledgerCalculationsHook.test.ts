import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { useLedgerCalculations } from "../src/hooks/useLedgerCalculations";
import type { Car, Rental } from "../src/model";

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

test("short-term rental assignment expansion can calculate revenue without Turo income", () => {
  assert.equal(renderToStaticMarkup(React.createElement(Probe)), "<span>rendered</span>");
});

test("financed vehicle funding gap stays pending instead of being counted as owner cash", () => {
  let result: ReturnType<typeof useLedgerCalculations> | undefined;
  const financedVehicle = {
    ...car,
    purchase_price: 55_568.42,
    current_value: 53_999,
    loan_original_amount: 50_318.42,
    loan_annual_interest_rate: 5.31,
    loan_term_months: 96,
    loan_start_date: "2026-11-18",
    loan_monthly_payment: 644.48,
    loan_total_interest: 11_551.66,
  } as Car;
  function AcquisitionProbe() {
    result = useLedgerCalculations({
      cars: [financedVehicle], rentals: [], expenses: [], insuranceRecords: [],
      insuranceReimbursementTransactions: [], insuranceCashPayments: [], valuations: [],
      month: "2026-12", allTimeBasis: "full-month", search: "", carFilter: "all",
      vehicleFilter: "all", depreciationCarIdentification: 0,
    });
    return React.createElement("span", null, "rendered");
  }
  renderToStaticMarkup(React.createElement(AcquisitionProbe));

  const costs = result!.vehicleCostSummary(financedVehicle);
  const contract = result!.loanScheduleSummary(financedVehicle);
  assert.equal(costs.initialCash, 0, "the contractual difference is not asserted as cash paid by the owner");
  assert.equal(costs.pendingAcquisitionFunding, 5_250, "the unresolved funding gap remains visible for reconciliation");
  assert.equal(financedVehicle.loan_original_amount, 50_318.42, "original financing terms are preserved");
  assert.equal(contract.monthlyPayment, 644.48, "contractual monthly payment remains unchanged");
  assert.equal(contract.statedInterest, 11_551.66, "the entered contractual interest remains unchanged");
});
