import assert from "node:assert/strict";
import test from "node:test";
import { monthKeysInclusive, monthRangeBounds, vehicleEquityValue } from "../src/reportPeriodRange";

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
