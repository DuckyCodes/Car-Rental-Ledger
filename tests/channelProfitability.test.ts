import assert from "node:assert/strict";
import test from "node:test";
import { compareActualRentalChannels, type ActualChannelBooking } from "../src/channelProfitability";

const direct = (): ActualChannelBooking => ({
  bookingSource: "Direct",
  grossRevenueCents: 10_000,
  netRevenueAfterRecordedChannelFeesCents: 10_000,
  recordedChannelFeesCents: 0,
  rentalDays: 2,
  mileageKm: 100,
  operatingCostsCents: 2_000,
  insuranceCostsCents: 300,
  depreciationCents: 1_000,
  cashFlowCents: 5_000,
});

const turo = (): ActualChannelBooking => ({
  bookingSource: "Turo",
  grossRevenueCents: 12_000,
  netRevenueAfterRecordedChannelFeesCents: 9_000,
  recordedChannelFeesCents: 3_000,
  rentalDays: 2,
  mileageKm: 120,
  operatingCostsCents: 1_500,
  insuranceCostsCents: 300,
  depreciationCents: 1_200,
  cashFlowCents: 4_000,
});

test("compares actual channel economics without deducting recorded fees twice", () => {
  const result = compareActualRentalChannels([direct(), turo()], 20);
  assert.equal(result.channels.direct.netRevenueCents, 10_000);
  assert.equal(result.channels.direct.recordedChannelFeesCents, 0);
  assert.equal(result.channels.direct.operatingProfitCents, 6_700);
  assert.equal(result.channels.direct.operatingProfitPerRentalDayCents, 3_350);
  assert.equal(result.channels.direct.cashFlowCents, 5_000);
  assert.equal(result.channels.direct.utilizationPercent, 10);

  assert.equal(result.channels.turo.grossRevenueCents, 12_000);
  assert.equal(result.channels.turo.netRevenueCents, 9_000);
  assert.equal(result.channels.turo.recordedChannelFeesCents, 3_000);
  assert.equal(result.channels.turo.effectiveDeductionPercent, 25);
  assert.equal(result.channels.turo.operatingProfitCents, 6_000);
  assert.equal(result.channels.turo.operatingProfitPerRentalDayCents, 3_000);
  assert.equal(result.channels.turo.cashFlowCents, 4_000);
  assert.equal(result.channels.turo.utilizationPercent, 10);

  assert.equal(result.directDailyRateNeededToMatchTuroProfitCents, 4_650);
  assert.equal(result.turoDailyRateNeededToMatchDirectProfitCents, 6_467);
});

test("missing cost data leaves profit unavailable instead of treating it as zero", () => {
  const incomplete = { ...turo(), depreciationCents: null };
  const result = compareActualRentalChannels([incomplete], 10).channels.turo;
  assert.equal(result.netRevenueCents, 9_000);
  assert.equal(result.recordedChannelFeesCents, 3_000);
  assert.equal(result.operatingProfitCents, null);
  assert.equal(result.operatingProfitPerRentalDayCents, null);
});

test("zero rental days preserve totals but suppress per-day and equivalent-rate metrics", () => {
  const zeroDayBooking = { ...turo(), rentalDays: 0 };
  const result = compareActualRentalChannels([direct(), zeroDayBooking], 20);
  assert.equal(result.channels.turo.netRevenueCents, 9_000);
  assert.equal(result.channels.turo.netRevenuePerRentalDayCents, null);
  assert.equal(result.channels.turo.operatingProfitPerRentalDayCents, null);
  assert.equal(result.turoDailyRateNeededToMatchDirectProfitCents, null);
  assert.equal(result.directDailyRateNeededToMatchTuroProfitCents, null);
});

test("invalid source values are counted and excluded; empty channel data is unavailable", () => {
  const result = compareActualRentalChannels([{ ...direct(), bookingSource: "marketplace unknown" }], 5);
  assert.equal(result.invalidSourceRecordCount, 1);
  assert.equal(result.channels.direct.records, 0);
  assert.equal(result.channels.direct.netRevenueCents, null);
  assert.equal(result.channels.turo.records, 0);
  assert.equal(result.channels.other.records, 0);
});

test("other-platform bookings group independently and invalid available-day data stays unavailable", () => {
  const result = compareActualRentalChannels([{ ...direct(), bookingSource: "Other platform" }], Number.NaN);
  assert.equal(result.channels.other.records, 1);
  assert.equal(result.channels.other.netRevenueCents, 10_000);
  assert.equal(result.channels.other.utilizationPercent, null);
});

test("invalid negative cost inputs leave affected profitability metrics unavailable", () => {
  const result = compareActualRentalChannels([{ ...turo(), operatingCostsCents: -1 }], 10).channels.turo;
  assert.equal(result.netRevenueCents, 9_000);
  assert.equal(result.operatingCostsCents, null);
  assert.equal(result.operatingProfitCents, null);
  assert.equal(result.operatingProfitPerRentalDayCents, null);
});
