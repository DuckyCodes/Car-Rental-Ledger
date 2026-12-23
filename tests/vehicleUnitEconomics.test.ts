import assert from "node:assert/strict";
import test from "node:test";
import { assignedRentalMileageSummary, assignedRentalMileageTotals, vehicleUnitEconomics } from "../src/vehicleUnitEconomics";

test("vehicle unit economics use rental kilometres and rental days", () => {
  assert.deepEqual(vehicleUnitEconomics({ operatingCosts: 120, estimatedProfit: 300, rentalKm: 600, rentalDays: 10 }), {
    operatingCostPerRentalKm: 0.2,
    estimatedProfitPerRentalKm: 0.5,
    estimatedProfitPerRentalDay: 30,
  });
});

test("unit economics remain unavailable when a denominator is missing", () => {
  assert.deepEqual(vehicleUnitEconomics({ operatingCosts: 50, estimatedProfit: -20, rentalKm: 0, rentalDays: 0 }), {
    operatingCostPerRentalKm: null,
    estimatedProfitPerRentalKm: null,
    estimatedProfitPerRentalDay: null,
  });
});

test("negative profit stays negative in unit economics", () => {
  assert.deepEqual(vehicleUnitEconomics({ operatingCosts: 150, estimatedProfit: -50, rentalKm: 500, rentalDays: 5 }), {
    operatingCostPerRentalKm: 0.3,
    estimatedProfitPerRentalKm: -0.1,
    estimatedProfitPerRentalDay: -10,
  });
});

test("recorded and estimated assignment mileage reconcile to the vehicle total", () => {
  assert.deepEqual(assignedRentalMileageTotals([
    { kilometres: 40, estimated: false },
    { kilometres: 22.5, estimated: true },
    { kilometres: 17.5, estimated: true },
  ]), { totalKm: 80, estimatedKm: 40, recordedKm: 40 });
});

test("mileage summary labels total, recorded, and estimated kilometres without implying additive totals", () => {
  assert.equal(assignedRentalMileageSummary(80, 40), "80 km total · 40 km recorded · 40 km estimated");
});
