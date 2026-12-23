import assert from "node:assert/strict";
import test from "node:test";
import { allocateVehicleCostsToChannelRentals, grossRevenueFromNetAndSignedFees } from "../src/channelReportAllocation";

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

test("gross channel revenue recovery preserves signed platform credits", () => {
  const netRevenueAfterCreditCents = 10_500;
  const creditCents = -500;
  assert.equal(grossRevenueFromNetAndSignedFees(netRevenueAfterCreditCents, creditCents), 10_000);
});
