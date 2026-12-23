import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { shouldOpenVehicleFinancialDetails } from "../src/carFormOptions";

test("blank vehicle defaults stay collapsed, while saved or configured financial details open", () => {
  const blankVehicle = {
    depreciation_model: "declining_balance",
    annual_decline_rate: 0.2,
    residual_value: 0,
    depreciation_per_km: 0.15,
    loan_original_amount: 0,
    loan_annual_interest_rate: 0,
    loan_term_months: 0,
    loan_start_date: "",
    loan_current_balance: 0,
    loan_balance_effective_date: "",
    loan_monthly_payment: 0,
    loan_total_interest: 0,
  };

  assert.equal(shouldOpenVehicleFinancialDetails(blankVehicle), false);
  assert.equal(shouldOpenVehicleFinancialDetails({ ...blankVehicle, loan_original_amount: 25_000 }), true);
  assert.equal(shouldOpenVehicleFinancialDetails({ ...blankVehicle, depreciation_model: "mileage" }), true);
  assert.equal(shouldOpenVehicleFinancialDetails(blankVehicle, true), true);
});

test("finance and depreciation inputs stay inside a disclosure without changing vehicle save mapping", () => {
  const source = readFileSync(new URL("../src/components/forms/CarForm.tsx", import.meta.url), "utf8");
  const start = source.indexOf("<details open={financialDetailsOpen}");
  const end = source.indexOf("</details>", start);
  assert.ok(start >= 0 && end > start, "optional details use a native collapsible section");
  const section = source.slice(start, end);
  assert.ok(section.includes("Finance and depreciation (optional)"));

  for (const label of [
    "Original loan amount (CAD)", "Annual interest rate (%)", "Loan term (months)",
    "Loan payment start date", "Current outstanding loan balance (CAD)", "Balance effective date",
    "Monthly loan payment (CAD)", "Total loan interest (CAD)", "Depreciation method",
    "Annual decline rate", "Residual value (CAD)", "Estimated depreciation / km (CAD)",
  ]) {
    assert.ok(section.includes(label), `${label} remains available inside the disclosure`);
  }

  const saveStart = source.indexOf("onSave({");
  const saveEnd = source.indexOf("\n        });", saveStart);
  assert.ok(saveStart >= 0 && saveEnd > saveStart, "vehicle save mapping remains intact");
  const save = source.slice(saveStart, saveEnd);
  assert.ok(save.includes("...d"), "the complete vehicle draft remains in the save payload");
  for (const field of [
    "loan_original_amount", "loan_annual_interest_rate", "loan_term_months", "loan_start_date",
    "loan_current_balance", "loan_balance_effective_date", "loan_monthly_payment", "loan_total_interest",
    "annual_decline_rate", "residual_value", "depreciation_per_km",
  ]) {
    assert.ok(save.includes(field), `${field} remains in the vehicle save payload`);
  }
});
