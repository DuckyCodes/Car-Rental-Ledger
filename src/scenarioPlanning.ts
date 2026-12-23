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

export type AcquisitionScenarioInputs = {
  purchasePriceCents: number;
  downPaymentCents: number;
  annualInterestRatePercent: number;
  loanTermMonths: number;
  monthsHeld: number;
  expectedSalePriceCents: number;
};
export type AcquisitionScenarioResults = {
  financedPrincipalCents: number;
  scheduledMonthlyPaymentCents: number;
  paymentsMadeCents: number;
  interestPaidCents: number;
  loanBalanceAtSaleCents: number;
  saleEquityCents: number;
  cashPurchaseNetAtSaleCents: number;
  financedNetAtSaleCents: number;
};

/** Estimate acquisition and sale cash before operating costs. Money is integer cents. */
export function calculateAcquisitionScenario(input: AcquisitionScenarioInputs): AcquisitionScenarioResults {
  const purchasePrice = Math.max(0, Math.round(Number.isFinite(input.purchasePriceCents) ? input.purchasePriceCents : 0));
  const downPayment = Math.min(purchasePrice, Math.max(0, Math.round(Number.isFinite(input.downPaymentCents) ? input.downPaymentCents : 0)));
  const principal = purchasePrice - downPayment;
  const term = Math.min(600, Math.max(1, Math.floor(Number.isFinite(input.loanTermMonths) ? input.loanTermMonths : 1)));
  const monthsHeld = Math.min(term, Math.max(0, Math.floor(Number.isFinite(input.monthsHeld) ? input.monthsHeld : 0)));
  const annualRate = Math.min(100, Math.max(0, Number.isFinite(input.annualInterestRatePercent) ? input.annualInterestRatePercent : 0));
  const monthlyRate = annualRate / 1200;
  const scheduledPayment = principal === 0 ? 0 : monthlyRate === 0
    ? Math.round(principal / term)
    : Math.round(principal * monthlyRate / (1 - Math.pow(1 + monthlyRate, -term)));
  let balance = principal;
  let paymentsMade = 0;
  let interestPaid = 0;
  for (let month = 1; month <= monthsHeld && balance > 0; month += 1) {
    const interest = Math.round(balance * monthlyRate);
    const principalPaid = month === term ? balance : Math.min(balance, Math.max(0, scheduledPayment - interest));
    const payment = principalPaid + interest;
    paymentsMade += payment;
    interestPaid += interest;
    balance -= principalPaid;
  }
  const salePrice = Math.max(0, Math.round(Number.isFinite(input.expectedSalePriceCents) ? input.expectedSalePriceCents : 0));
  const saleEquity = salePrice - balance;
  return {
    financedPrincipalCents: principal,
    scheduledMonthlyPaymentCents: scheduledPayment,
    paymentsMadeCents: paymentsMade,
    interestPaidCents: interestPaid,
    loanBalanceAtSaleCents: balance,
    saleEquityCents: saleEquity,
    cashPurchaseNetAtSaleCents: salePrice - purchasePrice,
    financedNetAtSaleCents: salePrice - downPayment - paymentsMade - balance,
  };
}

export type ChannelRevenueInputs = {
  dailyRateCents: number;
  projectedRentalDays: number;
  platformFeePercent: number;
  platformBookingSharePercent: number;
};
export type ChannelRevenueResults = {
  grossRevenueCents: number;
  allDirectNetRevenueCents: number;
  allPlatformNetRevenueCents: number;
  platformRevenueCents: number;
  platformFeesCents: number;
  blendedNetRevenueCents: number;
  effectiveDeductionPercent: number;
};

/** Compare direct and platform booking revenue using explicit channel assumptions. */
export function calculateChannelRevenue(input: ChannelRevenueInputs): ChannelRevenueResults {
  const dailyRate = Math.max(0, Math.round(Number.isFinite(input.dailyRateCents) ? input.dailyRateCents : 0));
  const days = Math.max(0, Number.isFinite(input.projectedRentalDays) ? input.projectedRentalDays : 0);
  const fee = Math.min(100, Math.max(0, Number.isFinite(input.platformFeePercent) ? input.platformFeePercent : 0));
  const share = Math.min(100, Math.max(0, Number.isFinite(input.platformBookingSharePercent) ? input.platformBookingSharePercent : 0));
  const gross = Math.round(dailyRate * days);
  const platformRevenue = Math.round(gross * share / 100);
  const fees = Math.round(platformRevenue * fee / 100);
  return {
    grossRevenueCents: gross,
    allDirectNetRevenueCents: gross,
    allPlatformNetRevenueCents: gross - Math.round(gross * fee / 100),
    platformRevenueCents: platformRevenue,
    platformFeesCents: fees,
    blendedNetRevenueCents: gross - fees,
    effectiveDeductionPercent: gross ? fees / gross * 100 : 0,
  };
}
