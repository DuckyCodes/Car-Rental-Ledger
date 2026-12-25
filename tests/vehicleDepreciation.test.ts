import test from "node:test";
import assert from "node:assert/strict";
import { decliningBalanceBookValueCentsAtAgeDays, rentalIntervalDepreciationCents, timeBasedVehicleDepreciationCents } from "../src/vehicleDepreciation";
import type { Car } from "../src/model";

const vehicle = (overrides: Partial<Car> = {}): Car => ({
  identification: 1, name: "Synthetic vehicle", make_model: "Test", trim: "", province: "", postal_code: "", year: 2024,
  purchase_date: "2024-01-01", purchase_price: 30000, current_value: 20000, odometer_km: 0, depreciation_per_km: 0.15,
  depreciation_model: "declining_balance", annual_decline_rate: 0.2, residual_value: 5000, personal_insurance_monthly: 0,
  commercial_insurance_daily: 0, loan_original_amount: 0, loan_annual_interest_rate: 0, loan_term_months: 0, loan_start_date: null,
  loan_current_balance: 0, loan_balance_effective_date: null, loan_monthly_payment: 0, loan_total_interest: 0, notes: "", ...overrides,
});

test("time-based depreciation compounds the recorded declining-balance rate and floors book value at residual", () => {
  const car = vehicle();
  const jan = timeBasedVehicleDepreciationCents(car, "2026-01-01", "2026-02-01");
  const ageStart = (Date.parse("2026-01-01T00:00:00Z") - Date.parse("2024-01-01T00:00:00Z")) / 86_400_000;
  const ageEnd = (Date.parse("2026-02-01T00:00:00Z") - Date.parse("2024-01-01T00:00:00Z")) / 86_400_000;
  const expected = decliningBalanceBookValueCentsAtAgeDays(car, ageStart)! - decliningBalanceBookValueCentsAtAgeDays(car, ageEnd)!;
  assert.equal(jan, expected);
  assert.ok(jan! > 0);
  assert.ok(jan! < Math.round(30000 * 0.2 * 31 / 365 * 100), "compound declining-balance depreciation uses the reduced opening value");
  assert.equal(decliningBalanceBookValueCentsAtAgeDays(vehicle({ annual_decline_rate: 1 }), 5000), 500_000);
});

test("time-based periods clip to valid purchase ownership dates and return zero before ownership", () => {
  const car = vehicle({ purchase_date: "2026-01-15" });
  assert.equal(timeBasedVehicleDepreciationCents(car, "2026-01-01", "2026-01-15"), 0);
  assert.equal(timeBasedVehicleDepreciationCents(car, "2026-01-01", "2026-02-01"),
    timeBasedVehicleDepreciationCents(car, "2026-01-15", "2026-02-01"));
  assert.equal(timeBasedVehicleDepreciationCents(vehicle({ purchase_date: "not-a-date" }), "2026-01-01", "2026-02-01"), null);
  assert.equal(timeBasedVehicleDepreciationCents(car, "2026-02-01", "2026-01-01"), 0);
});

test("monthly time-based depreciation reconciles to the full reporting period at rounded cents", () => {
  const car = vehicle({ purchase_date: "2024-01-01", residual_value: 1000 });
  const months = Array.from({ length: 12 }, (_, index) => {
    const start = `2026-${String(index + 1).padStart(2, "0")}-01`;
    const next = new Date(Date.parse(`${start}T00:00:00Z`));
    next.setUTCMonth(next.getUTCMonth() + 1);
    return timeBasedVehicleDepreciationCents(car, start, next.toISOString().slice(0, 10))!;
  });
  assert.equal(months.reduce((sum, amount) => sum + amount, 0), timeBasedVehicleDepreciationCents(car, "2026-01-01", "2027-01-01"));
  assert.equal(rentalIntervalDepreciationCents(car, "2026-01-01", "2026-02-01"), months[0]);
  assert.equal(timeBasedVehicleDepreciationCents(vehicle({ annual_decline_rate: 0 }), "2026-01-01", "2027-01-01"), 0);
});
