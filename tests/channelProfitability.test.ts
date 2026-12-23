import assert from "node:assert/strict";
import test from "node:test";
import { compareActualRentalChannels, isEligibleCompletedChannelRental, summarizeRentalLinkedCashByChannel, type ActualChannelBooking } from "../src/channelProfitability";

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

test("fractional rental days and kilometres retain precision", () => {
  const result = compareActualRentalChannels([
    { ...direct(), rentalDays: 1.25, mileageKm: 40.35 },
    { ...direct(), rentalDays: 0.5, mileageKm: 18.2 },
  ], 10).channels.direct;
  assert.equal(result.rentalDays, 1.75);
  assert.equal(result.mileageKm, 58.55);
  assert.equal(result.netRevenuePerRentalDayCents, 20_000 / 1.75);
});

test("signed operating and insurance credits reduce costs without hiding the values", () => {
  const result = compareActualRentalChannels([{
    ...turo(), operatingCostsCents: -500, insuranceCostsCents: -200,
  }], 10).channels.turo;
  assert.equal(result.operatingCostsCents, -500);
  assert.equal(result.insuranceCostsCents, -200);
  assert.equal(result.operatingProfitCents, 8_500);
});

test("signed platform fee credits remain visible in recorded channel fee totals", () => {
  const result = compareActualRentalChannels([{
    ...turo(),
    grossRevenueCents: 10_000,
    netRevenueAfterRecordedChannelFeesCents: 10_500,
    recordedChannelFeesCents: -500,
  }], 10).channels.turo;
  assert.equal(result.grossRevenueCents, 10_000);
  assert.equal(result.netRevenueCents, 10_500);
  assert.equal(result.recordedChannelFeesCents, -500);
  assert.equal(result.effectiveDeductionPercent, -5);
});

test("rental-linked cash includes posted receipts and refunds by transaction date and excludes deposits", () => {
  const result = summarizeRentalLinkedCashByChannel([
    { source_type: "rental", source_id: 1, type: "rental_receipt", status: "posted", transaction_date: "2026-12-04", amount_cents: 10_000 },
    { source_type: "rental", source_id: 1, type: "rental_refund", status: "posted", transaction_date: "2026-12-20", amount_cents: 2_500 },
    { source_type: "rental", source_id: 2, type: "rental_receipt", status: "posted", transaction_date: "2026-12-31", amount_cents: 25_000 },
    { source_type: "rental", source_id: 2, type: "deposit_receipt", status: "posted", transaction_date: "2026-12-10", amount_cents: 5_000 },
    { source_type: "rental", source_id: 2, type: "deposit_refund", status: "posted", transaction_date: "2026-12-11", amount_cents: 1_000 },
    { source_type: "rental", source_id: 2, type: "deposit_retained", status: "posted", transaction_date: "2026-12-12", amount_cents: 1_000 },
    { source_type: "rental", source_id: 1, type: "rental_receipt", status: "pending", transaction_date: "2026-12-13", amount_cents: 9_000 },
    { source_type: "rental", source_id: 1, type: "rental_receipt", status: "void", transaction_date: "2026-12-14", amount_cents: 8_000 },
    { source_type: "expense", source_id: 20, type: "expense_payment", status: "posted", transaction_date: "2026-12-15", amount_cents: 7_000 },
    { source_type: "rental", source_id: 1, type: "rental_receipt", status: "posted", transaction_date: "2027-01-01", amount_cents: 6_000 },
    { source_type: "rental", source_id: 99, type: "rental_receipt", status: "posted", transaction_date: "2026-12-16", amount_cents: 4_000 },
  ], [
    { identification: 1, booking_source: "Direct" },
    { identification: 2, booking_source: "Turo" },
  ], "2026-12-01", "2026-12-31");

  assert.deepEqual(result.channels.direct, { transactionCount: 2, receiptsCents: 10_000, refundsCents: 2_500, netCashCents: 7_500 });
  assert.deepEqual(result.channels.turo, { transactionCount: 1, receiptsCents: 25_000, refundsCents: 0, netCashCents: 25_000 });
  assert.equal(result.channels.other.transactionCount, 0);
  assert.equal(result.unclassifiedTransactionCount, 1);
});

test("all-time rental-linked cash can be capped at the report end date", () => {
  const result = summarizeRentalLinkedCashByChannel([
    { source_type: "rental", source_id: 1, type: "rental_receipt", status: "posted", transaction_date: "2026-12-31", amount_cents: 4_000 },
    { source_type: "rental", source_id: 1, type: "rental_receipt", status: "posted", transaction_date: "2027-01-01", amount_cents: 8_000 },
  ], [{ identification: 1, booking_source: "Direct" }], null, "2026-12-31");
  assert.deepEqual(result.channels.direct, { transactionCount: 1, receiptsCents: 4_000, refundsCents: 0, netCashCents: 4_000 });
});

test("channel rental results exclude cancelled and unconfirmed monthly rentals like dashboard utilization", () => {
  const cancelled = new Set([10]);
  const completed = { identification: 1, end_date: "2026-12-20", rental_type: "short_term" };
  assert.equal(isEligibleCompletedChannelRental(completed, "2026-12-23", cancelled), true);
  assert.equal(isEligibleCompletedChannelRental({ ...completed, identification: 10 }, "2026-12-23", cancelled), false);
  assert.equal(isEligibleCompletedChannelRental({ ...completed, end_date: "2026-12-25" }, "2026-12-23", cancelled), false);
  assert.equal(isEligibleCompletedChannelRental({ ...completed, rental_type: "monthly", accounting_review_status: "pending" }, "2026-12-23", cancelled), false);
  assert.equal(isEligibleCompletedChannelRental({ ...completed, rental_type: "monthly", accounting_review_status: "confirmed" }, "2026-12-23", cancelled), true);
  assert.equal(isEligibleCompletedChannelRental({
    ...completed, identification: 99, __base_rental: { identification: 10, rental_type: "short_term" },
  }, "2026-12-23", cancelled), false);
});
