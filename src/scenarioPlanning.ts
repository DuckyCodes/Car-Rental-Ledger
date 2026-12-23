export type BreakEvenInputs = {
  dailyRateCents: number;
  deductionRatePercent: number;
  expectedKmPerDay: number;
  variableCashCostPerDayCents: number;
  variableCashCostPerKmCents: number;
  depreciationPerKmCents: number;
  monthlyFixedOperatingCents: number;
  monthlyFinanceInterestCents: number;
  monthlyFinanceCashCents: number;
  targetMonthlyEconomicProfitCents: number;
  availableVehicleDays: number;
  projectedRentalDays?: number;
};

export type BreakEvenResults = {
  netRevenuePerDayCents: number;
  variableCashCostPerDayCents: number;
  depreciationPerDayCents: number;
  economicContributionPerDayCents: number;
  cashContributionPerDayCents: number;
  cashBreakEvenDays: number | null;
  economicBreakEvenDays: number | null;
  targetProfitDays: number | null;
  economicBreakEvenDailyRateCents: number | null;
  cashBreakEvenDailyRateCents: number | null;
  economicBreakEvenUtilizationPercent: number | null;
  monthlyRevenueAtCapacityCents: number;
  projectedMonthlyEconomicProfitCents: number;
  projectedMonthlyCashFlowCents: number;
};

const ceilNonNegative = (value: number) => Number.isFinite(value) ? Math.max(0, Math.ceil(value * 100) / 100) : null;
const rateForDays = (fixedCents: number, days: number, deduction: number, variableCentsPerDay: number) => {
  if (days <= 0 || deduction >= 100) return null;
  return Math.ceil((fixedCents / days + variableCentsPerDay) / (1 - deduction / 100));
};

/** Pure monthly unit-economics model. All money values are integer cents. */
export function calculateBreakEven(input: BreakEvenInputs): BreakEvenResults {
  const availableDays = Math.max(0, input.availableVehicleDays);
  const deduction = Math.min(100, Math.max(0, input.deductionRatePercent));
  const revenue = Math.max(0, Math.round(input.dailyRateCents * (1 - deduction / 100)));
  const variableCash = Math.max(0, Math.round(input.variableCashCostPerDayCents + input.expectedKmPerDay * input.variableCashCostPerKmCents));
  const depreciation = Math.max(0, Math.round(input.expectedKmPerDay * input.depreciationPerKmCents));
  const cashContribution = revenue - variableCash;
  const economicContribution = cashContribution - depreciation;
  const fixedOperating = Math.max(0, Math.round(input.monthlyFixedOperatingCents));
  const finance = Math.max(0, Math.round(input.monthlyFinanceCashCents));
  const financeInterest = Math.max(0, Math.round(input.monthlyFinanceInterestCents));
  const targetProfit = Math.max(0, Math.round(input.targetMonthlyEconomicProfitCents));
  const cashDays = cashContribution > 0 ? ceilNonNegative((fixedOperating + finance) / cashContribution) : null;
  const economicFixed = fixedOperating + financeInterest;
  const economicDays = economicContribution > 0 ? ceilNonNegative(economicFixed / economicContribution) : null;
  const targetDays = economicContribution > 0 ? ceilNonNegative((economicFixed + targetProfit) / economicContribution) : null;
  const dailyVariableEconomic = variableCash + depreciation;
  const economicBreakEvenRate = rateForDays(economicFixed, availableDays, deduction, dailyVariableEconomic);
  const cashBreakEvenRate = rateForDays(fixedOperating + finance, availableDays, deduction, variableCash);
  const economicUtilization = economicDays == null || availableDays === 0 ? null : economicDays / availableDays * 100;
  const monthlyRevenueAtCapacity = revenue * availableDays;
  const projectedDays = Math.min(availableDays, Math.max(0, input.projectedRentalDays ?? availableDays));
  const projectedEconomic = economicContribution * projectedDays - economicFixed;
  const projectedCash = cashContribution * projectedDays - fixedOperating - finance;
  return {
    netRevenuePerDayCents: revenue,
    variableCashCostPerDayCents: variableCash,
    depreciationPerDayCents: depreciation,
    economicContributionPerDayCents: economicContribution,
    cashContributionPerDayCents: cashContribution,
    cashBreakEvenDays: cashDays,
    economicBreakEvenDays: economicDays,
    targetProfitDays: targetDays,
    economicBreakEvenDailyRateCents: availableDays ? economicBreakEvenRate : null,
    cashBreakEvenDailyRateCents: availableDays ? cashBreakEvenRate : null,
    economicBreakEvenUtilizationPercent: economicUtilization,
    monthlyRevenueAtCapacityCents: monthlyRevenueAtCapacity,
    projectedMonthlyEconomicProfitCents: projectedEconomic,
    projectedMonthlyCashFlowCents: projectedCash,
  };
}
