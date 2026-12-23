export type TargetProgressInputs = {
  actualRevenueCents?: number | null;
  targetRevenueCents?: number | null;
  actualProfitCents?: number | null;
  targetProfitCents?: number | null;
  actualCashFlowCents?: number | null;
  targetCashFlowCents?: number | null;
  actualRentalDays?: number | null;
  targetUtilizationPercent?: number | null;
  availableFleetDays?: number | null;
  remainingAvailableFleetDays?: number | null;
  expectedRevenuePerAdditionalRentalDayCents?: number | null;
  incrementalCashCostPerAdditionalRentalDayCents?: number | null;
  incrementalEconomicCostPerAdditionalRentalDayCents?: number | null;
};

export type TargetProgressResults = {
  revenueRemainingCents: number | null;
  profitRemainingCents: number | null;
  cashFlowRemainingCents: number | null;
  actualUtilizationPercent: number | null;
  targetUtilizationPercent: number | null;
  utilizationDaysNeeded: number | null;
  revenueRentalDaysNeeded: number | null;
  profitRentalDaysNeeded: number | null;
  cashFlowRentalDaysNeeded: number | null;
  additionalRentalDaysNeeded: number | null;
  achievableWithinRemainingDays: boolean | null;
};

const finite = (value: number | null | undefined): value is number => typeof value === "number" && Number.isFinite(value);
const nonNegative = (value: number) => Math.max(0, value);
const centsValue = (value: number) => Math.round(value);

const remaining = (actual: number | null, target: number | null) =>
  actual === null || target === null ? null : Math.max(0, target - actual);
const daysForGap = (gapCents: number | null, contributionPerDayCents: number | null): number | null => {
  if (gapCents === null) return null;
  if (gapCents <= 0) return 0;
  if (contributionPerDayCents === null || !(contributionPerDayCents > 0)) return null;
  return Math.ceil(gapCents / contributionPerDayCents);
};

/** Compare actual period results with configurable targets. Values are planning estimates only. */
export function calculateTargetProgress(input: TargetProgressInputs): TargetProgressResults {
  const actualRevenue = finite(input.actualRevenueCents) ? centsValue(input.actualRevenueCents) : null;
  const targetRevenue = finite(input.targetRevenueCents) ? nonNegative(centsValue(input.targetRevenueCents)) : null;
  const actualProfit = finite(input.actualProfitCents) ? centsValue(input.actualProfitCents) : null;
  const targetProfit = finite(input.targetProfitCents) ? nonNegative(centsValue(input.targetProfitCents)) : null;
  const actualCashFlow = finite(input.actualCashFlowCents) ? centsValue(input.actualCashFlowCents) : null;
  const targetCashFlow = finite(input.targetCashFlowCents) ? nonNegative(centsValue(input.targetCashFlowCents)) : null;
  const revenueRemainingCents = remaining(actualRevenue, targetRevenue);
  const profitRemainingCents = remaining(actualProfit, targetProfit);
  const cashFlowRemainingCents = remaining(actualCashFlow, targetCashFlow);
  const actualRentalDays = finite(input.actualRentalDays) ? nonNegative(input.actualRentalDays) : null;
  const availableFleetDays = finite(input.availableFleetDays) ? nonNegative(input.availableFleetDays) : null;
  const remainingAvailableFleetDays = finite(input.remainingAvailableFleetDays)
    ? nonNegative(input.remainingAvailableFleetDays) : null;
  const targetUtilizationPercent = finite(input.targetUtilizationPercent)
    ? Math.min(100, nonNegative(input.targetUtilizationPercent)) : null;
  const actualUtilizationPercent = availableFleetDays !== null && availableFleetDays > 0 && actualRentalDays !== null
    ? actualRentalDays / availableFleetDays * 100 : null;
  const utilizationDaysNeeded = availableFleetDays !== null && availableFleetDays > 0
    && actualRentalDays !== null && targetUtilizationPercent !== null
    ? Math.max(0, Math.ceil(targetUtilizationPercent / 100 * availableFleetDays - actualRentalDays)) : null;

  const revenuePerDay = finite(input.expectedRevenuePerAdditionalRentalDayCents)
    ? nonNegative(input.expectedRevenuePerAdditionalRentalDayCents) : null;
  const incrementalCashCost = finite(input.incrementalCashCostPerAdditionalRentalDayCents)
    ? nonNegative(input.incrementalCashCostPerAdditionalRentalDayCents) : null;
  const incrementalEconomicCost = finite(input.incrementalEconomicCostPerAdditionalRentalDayCents)
    ? nonNegative(input.incrementalEconomicCostPerAdditionalRentalDayCents) : null;
  const revenueRentalDaysNeeded = daysForGap(revenueRemainingCents, revenuePerDay);
  const profitRentalDaysNeeded = daysForGap(profitRemainingCents,
    revenuePerDay !== null && incrementalEconomicCost !== null ? revenuePerDay - incrementalEconomicCost : null);
  const cashFlowRentalDaysNeeded = daysForGap(cashFlowRemainingCents,
    revenuePerDay !== null && incrementalCashCost !== null ? revenuePerDay - incrementalCashCost : null);
  const dayRequirements: Array<number | null> = [];
  if (targetRevenue !== null) dayRequirements.push(revenueRentalDaysNeeded);
  if (targetProfit !== null) dayRequirements.push(profitRentalDaysNeeded);
  if (targetCashFlow !== null) dayRequirements.push(cashFlowRentalDaysNeeded);
  if (targetUtilizationPercent !== null) dayRequirements.push(utilizationDaysNeeded);
  const additionalRentalDaysNeeded = dayRequirements.length > 0 && dayRequirements.every((value) => value !== null)
    ? Math.max(...dayRequirements as number[]) : null;
  const achievableWithinRemainingDays = additionalRentalDaysNeeded === null || remainingAvailableFleetDays === null
    ? null : additionalRentalDaysNeeded <= remainingAvailableFleetDays;

  return {
    revenueRemainingCents,
    profitRemainingCents,
    cashFlowRemainingCents,
    actualUtilizationPercent,
    targetUtilizationPercent,
    utilizationDaysNeeded,
    revenueRentalDaysNeeded,
    profitRentalDaysNeeded,
    cashFlowRentalDaysNeeded,
    additionalRentalDaysNeeded,
    achievableWithinRemainingDays,
  };
}

export type MaintenanceReserveInputs = {
  historicalMaintenanceCents?: number | null;
  historicalKm?: number | null;
  projectedKmPerYear?: number | null;
  projectedRentalDaysPerYear?: number | null;
  tireCostCents?: number | null;
  tireLifeKm?: number | null;
  scheduledServiceCostCents?: number | null;
  serviceIntervalKm?: number | null;
  expectedRepairsCentsPerYear?: number | null;
  repairContingencyPercent?: number | null;
};

export type MaintenanceReserveResults = {
  historicalMaintenancePerKmCents: number | null;
  tireReservePerKmCents: number | null;
  scheduledServiceReservePerKmCents: number | null;
  expectedRepairsPerYearCents: number | null;
  repairReservePerKmCents: number | null;
  repairContingencyPercent: number | null;
  recommendedPerKmCents: number | null;
  recommendedPerRentalDayCents: number | null;
  recommendedPerMonthCents: number | null;
  recommendedPerYearCents: number | null;
  recommendationComplete: boolean;
};

const nonNegativeFinite = (value: number | null | undefined): number | null =>
  finite(value) ? nonNegative(value) : null;
const unitRate = (amount: number | null | undefined, units: number | null | undefined): number | null => {
  const safeAmount = nonNegativeFinite(amount);
  const safeUnits = nonNegativeFinite(units);
  return safeAmount !== null && safeUnits !== null && safeUnits > 0 ? safeAmount / safeUnits : null;
};

/**
 * Estimate a separate reserve recommendation. Historical maintenance, tire wear,
 * scheduled service and an explicit annual repair assumption are summed once.
 * Contingency applies once to that sum. No value represents an actual expense or fund.
 */
export function calculateMaintenanceReserve(input: MaintenanceReserveInputs): MaintenanceReserveResults {
  const historicalRate = unitRate(input.historicalMaintenanceCents, input.historicalKm);
  const tireRate = unitRate(input.tireCostCents, input.tireLifeKm);
  const serviceRate = unitRate(input.scheduledServiceCostCents, input.serviceIntervalKm);
  const expectedRepairsPerYear = nonNegativeFinite(input.expectedRepairsCentsPerYear);
  const contingency = nonNegativeFinite(input.repairContingencyPercent);
  const projectedKmPerYear = nonNegativeFinite(input.projectedKmPerYear);
  const rentalDaysPerYear = nonNegativeFinite(input.projectedRentalDaysPerYear);
  const components = [historicalRate, tireRate, serviceRate];
  const recommendationComplete = components.every((value) => value !== null)
    && expectedRepairsPerYear !== null && contingency !== null && projectedKmPerYear !== null;
  const basePerKm = components.every((value) => value !== null)
    ? components.reduce((sum, value) => sum + (value ?? 0), 0) : null;
  const baseAnnualCents = basePerKm !== null && projectedKmPerYear !== null && expectedRepairsPerYear !== null
    ? Math.round(basePerKm * projectedKmPerYear) + Math.round(expectedRepairsPerYear) : null;
  const recommendedPerYearCents = baseAnnualCents !== null && contingency !== null
    ? Math.round(baseAnnualCents * (1 + contingency / 100)) : null;
  const recommendedPerKmCents = recommendedPerYearCents !== null && projectedKmPerYear !== null && projectedKmPerYear > 0
    ? recommendedPerYearCents / projectedKmPerYear : null;
  const repairReservePerKmCents = expectedRepairsPerYear !== null && projectedKmPerYear !== null && projectedKmPerYear > 0
    ? expectedRepairsPerYear / projectedKmPerYear : null;
  return {
    historicalMaintenancePerKmCents: historicalRate,
    tireReservePerKmCents: tireRate,
    scheduledServiceReservePerKmCents: serviceRate,
    expectedRepairsPerYearCents: expectedRepairsPerYear,
    repairReservePerKmCents,
    repairContingencyPercent: contingency,
    recommendedPerKmCents,
    recommendedPerRentalDayCents: recommendedPerYearCents !== null && rentalDaysPerYear !== null && rentalDaysPerYear > 0
      ? Math.round(recommendedPerYearCents / rentalDaysPerYear) : null,
    recommendedPerMonthCents: recommendedPerYearCents === null ? null : Math.round(recommendedPerYearCents / 12),
    recommendedPerYearCents,
    recommendationComplete,
  };
}
