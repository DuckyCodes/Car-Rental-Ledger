import test from "node:test";
import assert from "node:assert/strict";
import { calculateAcquisitionScenario, calculateBreakEven, calculateChannelRevenue, calculateKeepSellScenario } from "../src/scenarioPlanning";
import { expandPlanningRentalAssignments } from "../src/components/reports/DailyRateTester";
import type { Rental } from "../src/model";

test("break-even rental history assigns swapped Direct and Turo days and kilometres to each vehicle", () => {
  const assignmentTimeline = JSON.stringify([
    { vehicle_identification: 1, start_date: "2026-12-01", end_date: "2026-12-06", kilometres: 40 },
    { vehicle_identification: 2, start_date: "2026-12-06", end_date: "2026-12-11", kilometres: 60 },
  ]);
  const turo = {
    identification: 101, vehicle_identification: 1, renter: "Synthetic Turo renter",
    start_date: "2026-12-01", end_date: "2026-12-11", start_km: 0, end_km: 100,
    manually_entered_total_kilometres: 100, booking_source: "Turo", turo_gross_income: 100,
    vehicle_assignments_json: assignmentTimeline,
  } as Rental;
  const direct = {
    identification: 102, vehicle_identification: 1, renter: "Synthetic direct renter",
    start_date: "2026-12-01", end_date: "2026-12-11", start_km: 0, end_km: 100,
    manually_entered_total_kilometres: 100, booking_source: "Direct", direct_total_income: 80,
    vehicle_assignments_json: assignmentTimeline,
  } as Rental;
  const segments = expandPlanningRentalAssignments([turo, direct], new Set([1, 2]), (rental) => rental.identification === 101 ? 100 : 80);
  const vehicleTwo = segments.filter((rental) => rental.vehicle_identification === 2);
  assert.equal(vehicleTwo.length, 2);
  assert.deepEqual(vehicleTwo.map((rental) => rental.booking_source), ["Turo", "Direct"]);
  assert.deepEqual(vehicleTwo.map((rental) => (rental as Rental & { assignedKilometres: number }).assignedKilometres), [60, 60]);
  assert.deepEqual(vehicleTwo.map((rental) => (rental as Rental & { allocatedRevenueCents: number }).allocatedRevenueCents), [5_000, 4_000]);
  assert.equal(segments.filter((rental) => rental.identification === 101).reduce((sum, rental) => sum + (rental as Rental & { allocatedRevenueCents: number }).allocatedRevenueCents, 0), 10_000);
  assert.equal(segments.filter((rental) => rental.identification === 102).reduce((sum, rental) => sum + (rental as Rental & { allocatedRevenueCents: number }).allocatedRevenueCents, 0), 8_000);
});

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

test("cash and zero-interest financed acquisition reconcile through sale and loan payoff", () => {
  const result = calculateAcquisitionScenario({ purchasePriceCents: 2_000_000, downPaymentCents: 500_000,
    annualInterestRatePercent: 0, loanTermMonths: 12, monthsHeld: 6, expectedSalePriceCents: 1_800_000 });
  assert.equal(result.financedPrincipalCents, 1_500_000);
  assert.equal(result.scheduledMonthlyPaymentCents, 125_000);
  assert.equal(result.paymentsMadeCents, 750_000);
  assert.equal(result.loanBalanceAtSaleCents, 750_000);
  assert.equal(result.saleEquityCents, 1_050_000);
  assert.equal(result.cashPurchaseNetAtSaleCents, -200_000);
  assert.equal(result.financedNetAtSaleCents, -200_000);
});

test("financing interest reduces acquisition-and-sale proceeds while principal reconciles", () => {
  const result = calculateAcquisitionScenario({ purchasePriceCents: 2_000_000, downPaymentCents: 500_000,
    annualInterestRatePercent: 12, loanTermMonths: 12, monthsHeld: 6, expectedSalePriceCents: 1_800_000 });
  assert.ok(result.interestPaidCents > 0);
  assert.equal(result.loanBalanceAtSaleCents + result.paymentsMadeCents - result.interestPaidCents, result.financedPrincipalCents);
  assert.equal(result.financedNetAtSaleCents, result.cashPurchaseNetAtSaleCents - result.interestPaidCents);
  assert.equal(result.saleEquityCents, 1_800_000 - result.loanBalanceAtSaleCents);
});

test("booking channel assumptions calculate direct, platform and blended net revenue", () => {
  const result = calculateChannelRevenue({ dailyRateCents: 20_000, projectedRentalDays: 10,
    platformFeePercent: 25, platformBookingSharePercent: 50 });
  assert.equal(result.grossRevenueCents, 200_000);
  assert.equal(result.allDirectNetRevenueCents, 200_000);
  assert.equal(result.allPlatformNetRevenueCents, 150_000);
  assert.equal(result.platformRevenueCents, 100_000);
  assert.equal(result.platformFeesCents, 25_000);
  assert.equal(result.blendedNetRevenueCents, 175_000);
  assert.equal(result.effectiveDeductionPercent, 12.5);
});

test("keep versus sell separates operating profit from principal and includes later sale costs", () => {
  const result = calculateKeepSellScenario({
    currentMarketValueCents: 3_000_000, currentLoanBalanceCents: 1_200_000, sellingCostPercent: 6,
    monthlyOperatingCashBeforeFinancingCents: 40_000, monthlyDepreciationCents: 8_000,
    monthlyLoanInterestCents: 4_000, monthlyPrincipalPaydownCents: 15_000, horizonMonths: 12,
    expectedFutureSaleMarketValueCents: 2_400_000,
    replacementDownPaymentCents: 500_000,
    replacementMonthlyOperatingCashBeforeFinancingCents: 42_000,
    replacementMonthlyDepreciationCents: 7_000, replacementMonthlyLoanInterestCents: 3_500,
    replacementMonthlyPrincipalPaydownCents: 10_000,
    replacementFutureMarketValueCents: 2_800_000, replacementLoanBalanceAtHorizonCents: 800_000,
  });
  assert.equal(result.currentEquityCents, 1_800_000);
  assert.equal(result.sellNowNetProceedsCents, 1_620_000);
  assert.equal(result.keepHorizonOperatingProfitCents, 336_000);
  assert.equal(result.keepHorizonCashFlowCents, 252_000);
  assert.equal(result.projectedMarketValueAtHorizonCents, 2_400_000);
  assert.equal(result.projectedLoanBalanceAtHorizonCents, 1_020_000);
  assert.equal(result.sellLaterNetProceedsCents, 1_236_000);
  assert.equal(result.keepTotalValueAtHorizonCents, 1_488_000);
  assert.equal(result.keepAdvantageVsSellNowCents, -132_000);
  assert.equal(result.replacementOperatingProfitCents, 378_000);
  assert.equal(result.replacementTerminalEquityCents, 1_832_000);
  assert.equal(result.replacementTotalValueAtHorizonCents, 3_294_000);
  assert.ok(Number.isFinite(result.keepReturnOnCurrentEquityPercent));
});

test("keep versus sell projects only explicit value/debt assumptions and handles negative equity safely", () => {
  const missing = calculateKeepSellScenario({
    currentMarketValueCents: 1_000_000, currentLoanBalanceCents: 1_200_000, sellingCostPercent: 7,
    monthlyOperatingCashBeforeFinancingCents: 10_000, monthlyDepreciationCents: 2_000,
    monthlyLoanInterestCents: 1_000, monthlyPrincipalPaydownCents: null, horizonMonths: 6,
    monthlyMarketValueDeclineCents: 5_000,
  });
  assert.equal(missing.currentEquityCents, -200_000);
  assert.equal(missing.sellNowNetProceedsCents, -270_000);
  assert.equal(missing.projectedMarketValueAtHorizonCents, 970_000);
  assert.equal(missing.projectedLoanBalanceAtHorizonCents, null);
  assert.equal(missing.sellLaterNetProceedsCents, null);
  assert.equal(missing.keepHorizonOperatingProfitCents, 42_000);
  assert.equal(missing.keepHorizonCashFlowCents, null);
  assert.equal(missing.keepReturnOnCurrentEquityPercent, null);
  assert.equal(missing.replacementTotalValueAtHorizonCents, null);
  for (const value of Object.values(missing)) assert.ok(value == null || Number.isFinite(value));
});

test("terminal keep value does not double-count depreciation or ignore principal paid", () => {
  const result = calculateKeepSellScenario({
    currentMarketValueCents: 1_000_000, currentLoanBalanceCents: 500_000, sellingCostPercent: 0,
    monthlyOperatingCashBeforeFinancingCents: 100_000, monthlyDepreciationCents: 20_000,
    monthlyLoanInterestCents: 0, monthlyPrincipalPaydownCents: 10_000, horizonMonths: 5,
    monthlyMarketValueDeclineCents: 20_000,
  });
  // Cash kept is 5 * (100k - 10k); sale equity is (1m - 100k) - (500k - 50k).
  // Depreciation equals market decline and is not subtracted a second time from wealth.
  assert.equal(result.keepHorizonOperatingProfitCents, 400_000);
  assert.equal(result.keepHorizonCashFlowCents, 450_000);
  assert.equal(result.sellLaterNetProceedsCents, 450_000);
  assert.equal(result.keepTotalValueAtHorizonCents, 900_000);
});

test("keep versus sell returns null when current ownership or profit assumptions are unavailable", () => {
  const result = calculateKeepSellScenario({
    currentMarketValueCents: Number.NaN, currentLoanBalanceCents: 100_000, sellingCostPercent: 8,
    monthlyOperatingCashBeforeFinancingCents: null, monthlyDepreciationCents: 10_000,
    monthlyLoanInterestCents: 2_000, monthlyPrincipalPaydownCents: 5_000, horizonMonths: 12,
    expectedFutureSaleMarketValueCents: null,
  });
  assert.equal(result.currentEquityCents, null);
  assert.equal(result.sellNowNetProceedsCents, null);
  assert.equal(result.keepHorizonOperatingProfitCents, null);
  assert.equal(result.keepTotalValueAtHorizonCents, null);
  assert.equal(result.replacementTotalValueAtHorizonCents, null);
});
