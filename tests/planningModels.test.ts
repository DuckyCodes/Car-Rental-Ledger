import assert from "node:assert/strict";
import test from "node:test";
import { calculateMaintenanceReserve, calculateTargetProgress } from "../src/planningModels";

test("target gaps include missed profit and cash flow and account for incremental rental costs", () => {
  const result = calculateTargetProgress({
    actualRevenueCents: 6_000, targetRevenueCents: 10_000,
    actualProfitCents: -1_000, targetProfitCents: 1_000,
    actualCashFlowCents: -500, targetCashFlowCents: 1_000,
    actualRentalDays: 3, targetUtilizationPercent: 50,
    availableFleetDays: 20, remainingAvailableFleetDays: 8,
    expectedRevenuePerAdditionalRentalDayCents: 2_000,
    incrementalCashCostPerAdditionalRentalDayCents: 500,
    incrementalEconomicCostPerAdditionalRentalDayCents: 1_000,
  });
  assert.deepEqual({
    revenue: result.revenueRemainingCents,
    profit: result.profitRemainingCents,
    cash: result.cashFlowRemainingCents,
    utilizationDays: result.utilizationDaysNeeded,
    revenueDays: result.revenueRentalDaysNeeded,
    profitDays: result.profitRentalDaysNeeded,
    cashDays: result.cashFlowRentalDaysNeeded,
    totalDays: result.additionalRentalDaysNeeded,
    achievable: result.achievableWithinRemainingDays,
  }, { revenue: 4_000, profit: 2_000, cash: 1_500, utilizationDays: 7, revenueDays: 2, profitDays: 2, cashDays: 1, totalDays: 7, achievable: true });
  assert.equal(result.actualUtilizationPercent, 15);
});

test("already met targets need no additional rentals; negative targets and actuals are normalized safely", () => {
  const result = calculateTargetProgress({
    actualRevenueCents: -250, targetRevenueCents: -1,
    actualProfitCents: 2_500, targetProfitCents: 1_000,
    actualCashFlowCents: 3_500, targetCashFlowCents: 1_000,
    actualRentalDays: -3, targetUtilizationPercent: 150,
    availableFleetDays: 10, remainingAvailableFleetDays: 0,
    expectedRevenuePerAdditionalRentalDayCents: 100,
    incrementalCashCostPerAdditionalRentalDayCents: 5,
    incrementalEconomicCostPerAdditionalRentalDayCents: 5,
  });
  assert.equal(result.revenueRemainingCents, 250);
  assert.equal(result.profitRemainingCents, 0);
  assert.equal(result.cashFlowRemainingCents, 0);
  assert.equal(result.targetUtilizationPercent, 100);
  assert.equal(result.revenueRentalDaysNeeded, 3);
  assert.equal(result.additionalRentalDaysNeeded, 10);
  assert.equal(result.achievableWithinRemainingDays, false);
});

test("unavailable denominators and nonpositive incremental contribution do not claim a target is achievable", () => {
  const noFleetCapacity = calculateTargetProgress({
    actualRevenueCents: 0, targetRevenueCents: 1_000,
    actualProfitCents: 0, targetProfitCents: 1_000,
    actualCashFlowCents: 0, targetCashFlowCents: 1_000,
    actualRentalDays: 0, targetUtilizationPercent: 50,
    availableFleetDays: 0, remainingAvailableFleetDays: 0,
    expectedRevenuePerAdditionalRentalDayCents: 100,
    incrementalCashCostPerAdditionalRentalDayCents: 100,
    incrementalEconomicCostPerAdditionalRentalDayCents: 150,
  });
  assert.equal(noFleetCapacity.actualUtilizationPercent, null);
  assert.equal(noFleetCapacity.utilizationDaysNeeded, null);
  assert.equal(noFleetCapacity.revenueRentalDaysNeeded, 10);
  assert.equal(noFleetCapacity.profitRentalDaysNeeded, null);
  assert.equal(noFleetCapacity.cashFlowRentalDaysNeeded, null);
  assert.equal(noFleetCapacity.additionalRentalDaysNeeded, null);
  assert.equal(noFleetCapacity.achievableWithinRemainingDays, null);
});

test("missing actual results or targets remain unavailable instead of becoming zero gaps", () => {
  const result = calculateTargetProgress({
    actualRevenueCents: null, targetRevenueCents: 10_000,
    actualProfitCents: 0, targetProfitCents: null,
    actualCashFlowCents: 0, targetCashFlowCents: 1_000,
    actualRentalDays: null, targetUtilizationPercent: 40,
    availableFleetDays: 20, remainingAvailableFleetDays: 10,
    expectedRevenuePerAdditionalRentalDayCents: 2_000,
    incrementalCashCostPerAdditionalRentalDayCents: 500,
    incrementalEconomicCostPerAdditionalRentalDayCents: 1_000,
  });
  assert.equal(result.revenueRemainingCents, null);
  assert.equal(result.profitRemainingCents, null);
  assert.equal(result.cashFlowRemainingCents, 1_000);
  assert.equal(result.actualUtilizationPercent, null);
  assert.equal(result.utilizationDaysNeeded, null);
  assert.equal(result.revenueRentalDaysNeeded, null);
  assert.equal(result.profitRentalDaysNeeded, null);
  assert.equal(result.additionalRentalDaysNeeded, null);
  assert.equal(result.achievableWithinRemainingDays, null);
});

test("unset targets are excluded from aggregate days while configured targets still need complete actuals", () => {
  const configuredProfitOnly = calculateTargetProgress({
    actualRevenueCents: null, targetRevenueCents: null,
    actualProfitCents: 0, targetProfitCents: 200,
    actualCashFlowCents: null, targetCashFlowCents: null,
    actualRentalDays: null, targetUtilizationPercent: null,
    availableFleetDays: 20, remainingAvailableFleetDays: 10,
    expectedRevenuePerAdditionalRentalDayCents: 2_000,
    incrementalCashCostPerAdditionalRentalDayCents: null,
    incrementalEconomicCostPerAdditionalRentalDayCents: 500,
  });
  assert.equal(configuredProfitOnly.revenueRemainingCents, null);
  assert.equal(configuredProfitOnly.profitRentalDaysNeeded, 1);
  assert.equal(configuredProfitOnly.cashFlowRentalDaysNeeded, null);
  assert.equal(configuredProfitOnly.additionalRentalDaysNeeded, 1);
  assert.equal(configuredProfitOnly.achievableWithinRemainingDays, true);

  const noTargets = calculateTargetProgress({});
  assert.equal(noTargets.additionalRentalDaysNeeded, null);
  assert.equal(noTargets.achievableWithinRemainingDays, null);
});

test("maintenance reserve keeps history, tire, and service components separate and applies contingency once", () => {
  const result = calculateMaintenanceReserve({
    historicalMaintenanceCents: 12_001, historicalKm: 10_000,
    tireCostCents: 80_000, tireLifeKm: 40_000,
    scheduledServiceCostCents: 15_000, serviceIntervalKm: 10_000,
    expectedRepairsCentsPerYear: 8_000,
    repairContingencyPercent: 10,
    projectedKmPerYear: 20_000, projectedRentalDaysPerYear: 200,
  });
  assert.equal(result.historicalMaintenancePerKmCents, 1.2001);
  assert.equal(result.tireReservePerKmCents, 2);
  assert.equal(result.scheduledServiceReservePerKmCents, 1.5);
  assert.equal(result.expectedRepairsPerYearCents, 8_000);
  assert.equal(result.repairReservePerKmCents, 0.4);
  assert.equal(result.recommendedPerKmCents, 5.6101);
  assert.equal(result.recommendedPerYearCents, 112_202);
  assert.equal(result.recommendedPerMonthCents, 9_350);
  assert.equal(result.recommendedPerRentalDayCents, 561);
  assert.equal(result.recommendationComplete, true);
});

test("maintenance reserve reports incomplete inputs instead of treating unknown rates as zero", () => {
  const result = calculateMaintenanceReserve({
    historicalMaintenanceCents: 0, historicalKm: 0,
    tireCostCents: 0, tireLifeKm: 0,
    scheduledServiceCostCents: 10_000, serviceIntervalKm: 5_000,
    repairContingencyPercent: 0,
    projectedKmPerYear: 0, projectedRentalDaysPerYear: 0,
  });
  assert.equal(result.historicalMaintenancePerKmCents, null);
  assert.equal(result.tireReservePerKmCents, null);
  assert.equal(result.scheduledServiceReservePerKmCents, 2);
  assert.equal(result.recommendedPerKmCents, null);
  assert.equal(result.recommendedPerYearCents, null);
  assert.equal(result.recommendationComplete, false);
});
