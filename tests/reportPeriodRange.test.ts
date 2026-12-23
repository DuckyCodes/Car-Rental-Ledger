import assert from "node:assert/strict";
import test from "node:test";
import { completedRentalDaysInPeriod, monthKeysInclusive, monthRangeBounds, vehicleEquityValue } from "../src/reportPeriodRange";

test("custom report ranges include every complete month across years", () => {
  const range = { startMonth: "2026-11", endMonth: "2027-02" };
  assert.deepEqual(monthKeysInclusive(range), ["2026-11", "2026-12", "2027-01", "2027-02"]);
  assert.deepEqual(monthRangeBounds(range), { startDate: "2026-11-01", endDate: "2027-02-28" });
});

test("custom report ranges reject invalid and reversed endpoints", () => {
  assert.deepEqual(monthKeysInclusive({ startMonth: "2026-13", endMonth: "2027-01" }), []);
  assert.deepEqual(monthKeysInclusive({ startMonth: "2027-01", endMonth: "2026-12" }), []);
  assert.equal(monthRangeBounds({ startMonth: "2026-1", endMonth: "2026-12" }), null);
});

test("vehicle equity is unavailable for missing inputs and preserves negative equity", () => {
  assert.equal(vehicleEquityValue(20_000, 12_500), 7_500);
  assert.equal(vehicleEquityValue(10_000, 13_500), -3_500);
  assert.equal(vehicleEquityValue(null, 0), null);
  assert.equal(vehicleEquityValue(15_000, undefined), null);
  assert.equal(vehicleEquityValue(Number.NaN, 0), null);
});

test("future-period completed days exclude future bookings and cap active rentals at today", () => {
  const periodStart = "2027-01-01";
  const periodEnd = "2027-03-31";
  const asOf = "2027-02-15";
  assert.equal(completedRentalDaysInPeriod("2027-03-10", "2027-03-12", periodStart, periodEnd, asOf), 0);
  assert.equal(completedRentalDaysInPeriod("2027-02-12", "2027-02-20", periodStart, periodEnd, asOf), 3);
  assert.equal(completedRentalDaysInPeriod("2027-02-12", "2027-03-01", "2027-02-01", "2027-02-28", "2027-03-10"), 17);
  assert.equal(completedRentalDaysInPeriod("2027-02-13", "2027-03-01", "2027-02-01", "2027-02-28", "2027-03-10"), 16);
});
