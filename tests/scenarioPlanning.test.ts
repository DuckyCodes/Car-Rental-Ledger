import test from "node:test";
import assert from "node:assert/strict";
import { calculateBreakEven } from "../src/scenarioPlanning";

test("break-even separates cash finance from economic depreciation and reaches exact monthly targets", () => {
  const result = calculateBreakEven({
    dailyRateCents: 20_000, deductionRatePercent: 10, expectedKmPerDay: 100,
    variableCashCostPerDayCents: 1_000, variableCashCostPerKmCents: 20,
    depreciationPerKmCents: 15, monthlyFixedOperatingCents: 60_000,
    monthlyFinanceCashCents: 30_000, monthlyFinanceInterestCents: 10_000,
    targetMonthlyEconomicProfitCents: 45_000, availableVehicleDays: 30, projectedRentalDays: 15,
  });
  assert.equal(result.netRevenuePerDayCents, 18_000);
  assert.equal(result.variableCashCostPerDayCents, 3_000);
  assert.equal(result.depreciationPerDayCents, 1_500);
  assert.equal(result.cashContributionPerDayCents, 15_000);
  assert.equal(result.economicContributionPerDayCents, 13_500);
  assert.equal(result.cashBreakEvenDays, 6);
  assert.equal(result.economicBreakEvenDays, 5.19);
  assert.equal(result.targetProfitDays, 8.52);
  assert.ok(Math.abs((result.economicBreakEvenUtilizationPercent ?? 0) - 17.3) < 0.001);
  assert.equal(result.projectedMonthlyEconomicProfitCents, 132_500);
  assert.equal(result.projectedMonthlyCashFlowCents, 135_000);
});

test("break-even reports unreachable cases rather than divide-by-zero or misleading values", () => {
  const result = calculateBreakEven({
    dailyRateCents: 1_000, deductionRatePercent: 100, expectedKmPerDay: 0,
    variableCashCostPerDayCents: 0, variableCashCostPerKmCents: 0,
    depreciationPerKmCents: 0, monthlyFixedOperatingCents: 0, monthlyFinanceInterestCents: 0,
    monthlyFinanceCashCents: 0, targetMonthlyEconomicProfitCents: 0,
    availableVehicleDays: 30,
  });
  assert.equal(result.cashBreakEvenDays, null);
  assert.equal(result.economicBreakEvenDays, null);
  assert.equal(result.cashBreakEvenDailyRateCents, null);
  assert.equal(result.economicBreakEvenUtilizationPercent, null);
  assert.equal(result.projectedMonthlyEconomicProfitCents, 0);
});
