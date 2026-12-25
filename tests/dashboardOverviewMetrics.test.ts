import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { OverviewMetrics } from "../src/components/pages/dashboard/overview/OverviewMetrics";

test("vehicle economics renders the calculated net result instead of an undefined field", () => {
  const previousWindow = (globalThis as any).window;
  const previousReact = (globalThis as any).React;
  (globalThis as any).React = React;
  (globalThis as any).window = { localStorage: { getItem: () => "{}", setItem: () => {} } };
  try {
    const vehicle = {
      identification: 1, name: "Synthetic Model Y", make_model: "Synthetic Model Y", year: 2026,
      purchase_date: "2026-01-01", purchase_price: 30000, current_value: 25000,
      odometer_km: 0, depreciation_per_km: 0, depreciation_model: "mileage", annual_decline_rate: 0,
      residual_value: 0, personal_insurance_monthly: 0, commercial_insurance_daily: 0,
      loan_original_amount: 0, loan_annual_interest_rate: 0, loan_term_months: 0, loan_start_date: null,
      loan_current_balance: 0, loan_balance_effective_date: "2026-12-01", loan_monthly_payment: 0,
      loan_total_interest: 0, notes: "",
    };
    const html = renderToStaticMarkup(React.createElement(OverviewMetrics, { context: {
      cars: [vehicle], rentals: [], expenses: [{ identification: 12, vehicle_identification: 1, rental_identification: null,
        date: "2026-12-20", incurred_date: "2026-12-20", category: "Supplies", description: "Synthetic expense",
        amount: 20, treatment: "operating", recurring_monthly: 0 }], valuations: [], monthRentals: [], visibleExpenses: [],
      expensesFor: () => [], today: () => "2026-12-25", month: "2026-12", allTimeBasis: "through-today",
      vehicleFilter: "all", vehicleFinancingLedgers: {}, dashboardCashData: { transactions: [], cancelledRentalIds: [] },
      availabilityBlocks: [], rentalRevenue: () => 0,
    } as any }));
    assert.match(html, /Net result after interest and depreciation \(estimate\)/);
    assert.match(html, /Management P&amp;L estimate/);
    assert.match(html, /1 have no linked payment row/);
    assert.match(html, /\$0\.00/);
    assert.doesNotMatch(html, /NaN/);
  } finally {
    (globalThis as any).window = previousWindow;
    (globalThis as any).React = previousReact;
  }
});
