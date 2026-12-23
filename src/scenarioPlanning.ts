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

export type KeepSellScenarioInputs = {
  /** Current market value and debt balance are explicit user-reviewed assumptions. */
  currentMarketValueCents: number | null;
  currentLoanBalanceCents: number | null;
  sellingCostPercent: number;
  /** Monthly rental income less expected operating expenses, before depreciation, loan interest and principal. */
  monthlyOperatingCashBeforeFinancingCents: number | null;
  monthlyDepreciationCents: number | null;
  monthlyLoanInterestCents: number | null;
  monthlyPrincipalPaydownCents: number | null;
  horizonMonths: number;
  /** Supply either a future market value or an estimated monthly market-value decline. */
  expectedFutureSaleMarketValueCents?: number | null;
  monthlyMarketValueDeclineCents?: number | null;
  replacementDownPaymentCents?: number | null;
  replacementMonthlyOperatingCashBeforeFinancingCents?: number | null;
  replacementMonthlyDepreciationCents?: number | null;
  replacementMonthlyLoanInterestCents?: number | null;
  replacementMonthlyPrincipalPaydownCents?: number | null;
  replacementFutureMarketValueCents?: number | null;
  replacementLoanBalanceAtHorizonCents?: number | null;
};

export type KeepSellScenarioResults = {
  currentEquityCents: number | null;
  sellNowNetProceedsCents: number | null;
  keepHorizonOperatingProfitCents: number | null;
  keepHorizonCashFlowCents: number | null;
  projectedMarketValueAtHorizonCents: number | null;
  projectedLoanBalanceAtHorizonCents: number | null;
  sellLaterNetProceedsCents: number | null;
  keepTotalValueAtHorizonCents: number | null;
  keepAdvantageVsSellNowCents: number | null;
  replacementOperatingProfitCents: number | null;
  replacementTerminalEquityCents: number | null;
  replacementTotalValueAtHorizonCents: number | null;
  sellNowReturnOnCurrentEquityPercent: number | null;
  keepReturnOnCurrentEquityPercent: number | null;
  replacementReturnOnCurrentEquityPercent: number | null;
};

const finiteOrNull = (value: number | null | undefined): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;
const nonNegativeOrNull = (value: number | null | undefined): number | null => {
  const finite = finiteOrNull(value);
  return finite == null ? null : Math.max(0, Math.round(finite));
};
const signedCentsOrNull = (value: number | null | undefined): number | null => {
  const finite = finiteOrNull(value);
  return finite == null ? null : Math.round(finite);
};
const moneyProduct = (monthlyCents: number | null, months: number): number | null =>
  monthlyCents == null ? null : Math.round(monthlyCents * months);
const equityReturnPercent = (scenarioValueCents: number | null, currentEquityCents: number | null) =>
  scenarioValueCents == null || currentEquityCents == null || currentEquityCents <= 0
    ? null
    : (scenarioValueCents - currentEquityCents) / currentEquityCents * 100;

/**
 * Compare an immediate sale with retaining the vehicle through an assumed horizon,
 * plus an optional replacement. All money is integer cents. Cash from rental
 * operations is supplied before depreciation, loan interest, or principal; profit
 * deducts depreciation and interest. Terminal wealth uses cash flow after interest
 * and principal plus sale proceeds, so market decline and loan paydown are not counted twice.
 * The model is an undiscounted estimate and never represents posted accounting.
 */
export function calculateKeepSellScenario(input: KeepSellScenarioInputs): KeepSellScenarioResults {
  const currentMarketValue = nonNegativeOrNull(input.currentMarketValueCents);
  const currentLoanBalance = nonNegativeOrNull(input.currentLoanBalanceCents);
  const sellingCostPercent = Math.min(100, Math.max(0, finiteOrNull(input.sellingCostPercent) ?? 0));
  const months = Math.min(600, Math.max(0, Math.floor(finiteOrNull(input.horizonMonths) ?? 0)));
  const currentEquity = currentMarketValue == null || currentLoanBalance == null
    ? null
    : currentMarketValue - currentLoanBalance;
  const saleCost = currentMarketValue == null ? null : Math.round(currentMarketValue * sellingCostPercent / 100);
  const sellNowNetProceeds = currentEquity == null || saleCost == null ? null : currentEquity - saleCost;

  const operatingCash = signedCentsOrNull(input.monthlyOperatingCashBeforeFinancingCents);
  const depreciation = nonNegativeOrNull(input.monthlyDepreciationCents);
  const interest = nonNegativeOrNull(input.monthlyLoanInterestCents);
  const principalPaydown = nonNegativeOrNull(input.monthlyPrincipalPaydownCents);
  const keepOperatingProfit = operatingCash == null || depreciation == null || interest == null
    ? null
    : moneyProduct(operatingCash - depreciation - interest, months);
  const keepCashFlow = operatingCash == null || interest == null || principalPaydown == null
    ? null
    : moneyProduct(operatingCash - interest - principalPaydown, months);

  const suppliedFutureValue = nonNegativeOrNull(input.expectedFutureSaleMarketValueCents);
  const monthlyDecline = nonNegativeOrNull(input.monthlyMarketValueDeclineCents);
  const projectedMarketValue = suppliedFutureValue != null
    ? suppliedFutureValue
    : currentMarketValue != null && monthlyDecline != null
      ? Math.max(0, currentMarketValue - monthlyDecline * months)
      : null;
  const projectedLoanBalance = currentLoanBalance == null || principalPaydown == null
    ? null
    : Math.max(0, currentLoanBalance - principalPaydown * months);
  const projectedSaleCost = projectedMarketValue == null ? null : Math.round(projectedMarketValue * sellingCostPercent / 100);
  const sellLaterNetProceeds = projectedMarketValue == null || projectedLoanBalance == null || projectedSaleCost == null
    ? null
    : projectedMarketValue - projectedLoanBalance - projectedSaleCost;
  const keepTotalValue = keepCashFlow == null || sellLaterNetProceeds == null
    ? null
    : keepCashFlow + sellLaterNetProceeds;
  const keepAdvantage = keepTotalValue == null || sellNowNetProceeds == null
    ? null
    : keepTotalValue - sellNowNetProceeds;

  const replacementOperatingCash = signedCentsOrNull(input.replacementMonthlyOperatingCashBeforeFinancingCents);
  const replacementDepreciation = nonNegativeOrNull(input.replacementMonthlyDepreciationCents);
  const replacementInterest = nonNegativeOrNull(input.replacementMonthlyLoanInterestCents);
  const replacementPrincipal = nonNegativeOrNull(input.replacementMonthlyPrincipalPaydownCents);
  const replacementDownPayment = nonNegativeOrNull(input.replacementDownPaymentCents);
  const replacementFutureValue = nonNegativeOrNull(input.replacementFutureMarketValueCents);
  const replacementLoanBalance = nonNegativeOrNull(input.replacementLoanBalanceAtHorizonCents);
  const replacementOperatingProfit = replacementOperatingCash == null || replacementDepreciation == null || replacementInterest == null
    ? null
    : moneyProduct(replacementOperatingCash - replacementDepreciation - replacementInterest, months);
  const replacementCashFlow = replacementOperatingCash == null || replacementInterest == null || replacementPrincipal == null
    ? null
    : moneyProduct(replacementOperatingCash - replacementInterest - replacementPrincipal, months);
  const replacementTerminalEquity = replacementFutureValue == null || replacementLoanBalance == null
    ? null
    : replacementFutureValue - replacementLoanBalance - Math.round(replacementFutureValue * sellingCostPercent / 100);
  const replacementTotalValue = sellNowNetProceeds == null || replacementDownPayment == null || replacementCashFlow == null || replacementTerminalEquity == null
    ? null
    : sellNowNetProceeds - replacementDownPayment + replacementCashFlow + replacementTerminalEquity;

  return {
    currentEquityCents: currentEquity,
    sellNowNetProceedsCents: sellNowNetProceeds,
    keepHorizonOperatingProfitCents: keepOperatingProfit,
    keepHorizonCashFlowCents: keepCashFlow,
    projectedMarketValueAtHorizonCents: projectedMarketValue,
    projectedLoanBalanceAtHorizonCents: projectedLoanBalance,
    sellLaterNetProceedsCents: sellLaterNetProceeds,
    keepTotalValueAtHorizonCents: keepTotalValue,
    keepAdvantageVsSellNowCents: keepAdvantage,
    replacementOperatingProfitCents: replacementOperatingProfit,
    replacementTerminalEquityCents: replacementTerminalEquity,
    replacementTotalValueAtHorizonCents: replacementTotalValue,
    sellNowReturnOnCurrentEquityPercent: equityReturnPercent(sellNowNetProceeds, currentEquity),
    keepReturnOnCurrentEquityPercent: equityReturnPercent(keepTotalValue, currentEquity),
    replacementReturnOnCurrentEquityPercent: equityReturnPercent(replacementTotalValue, currentEquity),
  };
}
