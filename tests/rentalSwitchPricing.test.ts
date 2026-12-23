import test from "node:test";
import assert from "node:assert/strict";
import { calculateRentalSwitchPrice } from "../src/rentalSwitch";
import type { Rental } from "../src/model";

const rental = {
  start_date: "2026-12-01",
  end_date: "2026-12-11",
  rental_type: "short_term",
  turo_gross_income: 0,
  direct_total_income: 600,
  daily_rate: 60,
  weekly_rate: 0,
  use_weekly_package: false,
  weekly_discount_percent: 0,
} as Rental;

test("switch price shows actual old/new vehicle segments while custom changes compare the remaining period", () => {
  const display = { originalSegmentSubtotalCents: 24_000 };
  const custom = calculateRentalSwitchPrice(rental, "2026-12-05", "2026-12-11", {
    mode: "custom_adjustment", adjustment_cents: 1_000,
  }, display);
  assert.equal(custom.original_segment_subtotal_cents, 24_000);
  assert.equal(custom.replacement_segment_subtotal_cents, 37_000);
  assert.equal(custom.contract_delta_cents, 1_000);

  const credit = calculateRentalSwitchPrice(rental, "2026-12-05", "2026-12-11", {
    mode: "discount_credit", adjustment_cents: -5_000,
  }, display);
  assert.equal(credit.original_segment_subtotal_cents, 24_000);
  assert.equal(credit.replacement_segment_subtotal_cents, 31_000);
  assert.equal(credit.contract_delta_cents, -5_000);
});

test("keep-original and complimentary repeated switches retain the current effective price", () => {
  const priorSwitch = { currentSegmentAdjustmentCents: 12_000, originalSegmentSubtotalCents: 24_000 };
  for (const mode of ["keep_original", "complimentary_upgrade"] as const) {
    const result = calculateRentalSwitchPrice(rental, "2026-12-05", "2026-12-11", { mode }, priorSwitch);
    assert.equal(result.original_segment_subtotal_cents, 24_000);
    assert.equal(result.replacement_segment_subtotal_cents, 48_000);
    assert.equal(result.contract_delta_cents, 0);
  }
});

test("weekly switch rate uses full week packages and the agreed daily rate for the remainder", () => {
  const weekly = calculateRentalSwitchPrice(rental, "2026-12-05", "2026-12-15", {
    mode: "weekly", rate_cents: 40_000,
  }, { originalSegmentSubtotalCents: 24_000 });
  assert.equal(weekly.original_segment_subtotal_cents, 24_000);
  assert.equal(weekly.replacement_segment_subtotal_cents, 58_000);
  assert.equal(weekly.contract_delta_cents, -2_000);
});
