import assert from "node:assert/strict";
import test from "node:test";
import { dashboardInsights } from "../src/dashboardInsights";

test("dashboard insights flag earned unpaid rentals, estimated losses, and forecast cash shortfalls", () => {
  assert.deepEqual(dashboardInsights({
    earnedUnpaidCents: 12_500,
    netOperatingResultCents: -4_000,
    forecastCashFlowCents: -8_500,
  }), [
    { kind: "earned-rental-unpaid", amountCents: 12_500 },
    { kind: "negative-result-estimate", amountCents: -4_000 },
    { kind: "forecast-cash-shortfall", amountCents: -8_500 },
  ]);
});

test("dashboard insights omit met, zero, missing, and non-finite amounts", () => {
  assert.deepEqual(dashboardInsights({ earnedUnpaidCents: 0, netOperatingResultCents: 200, forecastCashFlowCents: 0 }), []);
  assert.deepEqual(dashboardInsights({ earnedUnpaidCents: null, netOperatingResultCents: Number.NaN, forecastCashFlowCents: null }), []);
});
