import assert from "node:assert/strict";
import test from "node:test";
import { allocateVehicleCostsToChannelRentals, channelFinancialsForSelectedMonths } from "../src/channelReportAllocation";

test("allocates each vehicle's costs only to its own channel rentals and reconciles cents", () => {
  const rentals = [
    { vehicleId: 1, channel: "Direct", rentalDays: 1, depreciationCents: 101 },
    { vehicleId: 1, channel: "Turo", rentalDays: 2, depreciationCents: 202 },
    { vehicleId: 2, channel: "Turo", rentalDays: 1, depreciationCents: 303 },
  ];
  const allocated = allocateVehicleCostsToChannelRentals(rentals, [
    { vehicleId: 1, operatingCostsCents: 1001, insuranceCostsCents: 301 },
    { vehicleId: 2, operatingCostsCents: 700, insuranceCostsCents: 200 },
  ]);
  const values = rentals.map((rental) => allocated.get(rental)!);
  assert.equal(values[0].operatingCostsCents + values[1].operatingCostsCents, 1001);
  assert.equal(values[0].insuranceCostsCents + values[1].insuranceCostsCents, 301);
  assert.equal(values[2].operatingCostsCents, 700);
  assert.equal(values[2].insuranceCostsCents, 200);
  assert.equal(values.reduce((sum, item) => sum + item.depreciationCents, 0), 606);
});

test("signed channel fees follow selected service months and reconcile across months", () => {
  const monthOne = channelFinancialsForSelectedMonths(2, 1, "2026-12-31", "2027-01-02", ["2026-12"]);
  const monthTwo = channelFinancialsForSelectedMonths(2, 1, "2026-12-31", "2027-01-02", ["2027-01"]);
  assert.deepEqual(monthOne, { grossRevenueCents: 1, recordedChannelFeesCents: 0, netRevenueCents: 1 });
  assert.deepEqual(monthTwo, { grossRevenueCents: 1, recordedChannelFeesCents: 1, netRevenueCents: 0 });
  assert.equal(monthOne.grossRevenueCents, monthOne.netRevenueCents + monthOne.recordedChannelFeesCents);
  assert.equal(monthTwo.grossRevenueCents, monthTwo.netRevenueCents + monthTwo.recordedChannelFeesCents);
  const credit = channelFinancialsForSelectedMonths(10_000, 10_500, "2026-12-20", "2027-01-10", ["2026-12", "2027-01"]);
  assert.deepEqual(credit, { grossRevenueCents: 10_000, recordedChannelFeesCents: -500, netRevenueCents: 10_500 });
  assert.deepEqual(channelFinancialsForSelectedMonths(101, 0, "2026-12-20", "2027-01-10", null), {
    grossRevenueCents: 101, recordedChannelFeesCents: 101, netRevenueCents: 0,
  });
});
