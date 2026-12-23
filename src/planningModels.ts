export type TargetProgressInputs = {
  actualRevenueCents: number;
  targetRevenueCents: number;
  actualProfitCents: number;
  targetProfitCents: number;
  actualCashFlowCents: number;
  targetCashFlowCents: number;
  actualRentalDays: number;
  targetUtilizationPercent: number;
  availableFleetDays: number;
  remainingAvailableFleetDays: number;
  expectedRevenuePerAdditionalRentalDayCents: number;
  incrementalCashCostPerAdditionalRentalDayCents: number;
  incrementalEconomicCostPerAdditionalRentalDayCents: number;
};

export type TargetProgressResults = {
  revenueRemainingCents: number;
  profitRemainingCents: number;
  cashFlowRemainingCents: number;
  actualUtilizationPercent: number | null;
  targetUtilizationPercent: number;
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

const daysForGap = (gapCents: number, contributionPerDayCents: number): number | null => {
  if (gapCents <= 0) return 0;
  if (!(contributionPerDayCents > 0)) return null;
  return Math.ceil(gapCents / contributionPerDayCents);
};

/** Compare actual period results with configurable targets. Values are planning estimates only. */
export function calculateTargetProgress(input: TargetProgressInputs): TargetProgressResults {
  const actualRevenue = finite(input.actualRevenueCents) ? centsValue(input.actualRevenueCents) : 0;
  const targetRevenue = finite(input.targetRevenueCents) ? nonNegative(centsValue(input.targetRevenueCents)) : 0;
  const actualProfit = finite(input.actualProfitCents) ? centsValue(input.actualProfitCents) : 0;
  const targetProfit = finite(input.targetProfitCents) ? nonNegative(centsValue(input.targetProfitCents)) : 0;
  const actualCashFlow = finite(input.actualCashFlowCents) ? centsValue(input.actualCashFlowCents) : 0;
  const targetCashFlow = finite(input.targetCashFlowCents) ? nonNegative(centsValue(input.targetCashFlowCents)) : 0;
  const revenueRemainingCents = Math.max(0, targetRevenue - actualRevenue);
  const profitRemainingCents = Math.max(0, targetProfit - actualProfit);
  const cashFlowRemainingCents = Math.max(0, targetCashFlow - actualCashFlow);
  const actualRentalDays = finite(input.actualRentalDays) ? nonNegative(input.actualRentalDays) : 0;
  const availableFleetDays = finite(input.availableFleetDays) ? nonNegative(input.availableFleetDays) : 0;
  const remainingAvailableFleetDays = finite(input.remainingAvailableFleetDays)
    ? Math.min(availableFleetDays, nonNegative(input.remainingAvailableFleetDays)) : 0;
  const targetUtilizationPercent = finite(input.targetUtilizationPercent)
    ? Math.min(100, nonNegative(input.targetUtilizationPercent)) : 0;
  const actualUtilizationPercent = availableFleetDays > 0 ? actualRentalDays / availableFleetDays * 100 : null;
  const utilizationDaysNeeded = availableFleetDays > 0
    ? Math.max(0, Math.ceil(targetUtilizationPercent / 100 * availableFleetDays - actualRentalDays)) : null;

  const revenuePerDay = finite(input.expectedRevenuePerAdditionalRentalDayCents)
    ? nonNegative(input.expectedRevenuePerAdditionalRentalDayCents) : 0;
  const incrementalCashCost = finite(input.incrementalCashCostPerAdditionalRentalDayCents)
    ? nonNegative(input.incrementalCashCostPerAdditionalRentalDayCents) : 0;
  const incrementalEconomicCost = finite(input.incrementalEconomicCostPerAdditionalRentalDayCents)
    ? nonNegative(input.incrementalEconomicCostPerAdditionalRentalDayCents) : 0;
  const revenueRentalDaysNeeded = daysForGap(revenueRemainingCents, revenuePerDay);
  const profitRentalDaysNeeded = daysForGap(profitRemainingCents, revenuePerDay - incrementalEconomicCost);
  const cashFlowRentalDaysNeeded = daysForGap(cashFlowRemainingCents, revenuePerDay - incrementalCashCost);
  const dayRequirements = [revenueRentalDaysNeeded, profitRentalDaysNeeded, cashFlowRentalDaysNeeded, utilizationDaysNeeded];
  const additionalRentalDaysNeeded = dayRequirements.every((value) => value !== null)
    ? Math.max(...dayRequirements as number[]) : null;
  const achievableWithinRemainingDays = additionalRentalDaysNeeded === null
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
  repairContingencyPercent?: number | null;
};

export type MaintenanceReserveResults = {
  historicalMaintenancePerKmCents: number | null;
  tireReservePerKmCents: number | null;
  scheduledServiceReservePerKmCents: number | null;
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

/** Estimate a separate reserve recommendation. This does not create or represent an expense or cash transfer. */
export function calculateMaintenanceReserve(input: MaintenanceReserveInputs): MaintenanceReserveResults {
  const historicalRate = unitRate(input.historicalMaintenanceCents, input.historicalKm);
  const tireRate = unitRate(input.tireCostCents, input.tireLifeKm);
  const serviceRate = unitRate(input.scheduledServiceCostCents, input.serviceIntervalKm);
  const contingency = nonNegativeFinite(input.repairContingencyPercent);
  const components = [historicalRate, tireRate, serviceRate];
  const recommendationComplete = components.every((value) => value !== null) && contingency !== null;
  const basePerKm = recommendationComplete ? components.reduce((sum, value) => sum + (value ?? 0), 0) : null;
  const recommendedPerKmCents = basePerKm === null ? null : basePerKm * (1 + contingency! / 100);
  const projectedKmPerYear = nonNegativeFinite(input.projectedKmPerYear);
  const rentalDaysPerYear = nonNegativeFinite(input.projectedRentalDaysPerYear);
  const recommendedPerYearCents = recommendedPerKmCents !== null && projectedKmPerYear !== null
    ? Math.round(recommendedPerKmCents * projectedKmPerYear) : null;
  return {
    historicalMaintenancePerKmCents: historicalRate,
    tireReservePerKmCents: tireRate,
    scheduledServiceReservePerKmCents: serviceRate,
    repairContingencyPercent: contingency,
    recommendedPerKmCents,
    recommendedPerRentalDayCents: recommendedPerYearCents !== null && rentalDaysPerYear !== null && rentalDaysPerYear > 0
      ? Math.round(recommendedPerYearCents / rentalDaysPerYear) : null,
    recommendedPerMonthCents: recommendedPerYearCents === null ? null : Math.round(recommendedPerYearCents / 12),
    recommendedPerYearCents,
    recommendationComplete,
  };
}
