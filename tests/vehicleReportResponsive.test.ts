import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { vehicleReportMileageSummary } from "../src/components/reports/VehicleReportTable";
import type { Rental } from "../src/model";

test("vehicle cost detail table stays inside a horizontally scrollable wrapper", () => {
  const source = readFileSync(new URL("../src/components/reports/VehicleReportTable.tsx", import.meta.url), "utf8");
  assert.match(source, /<div className="table-wrap" role="region" aria-label="Vehicle cost detail table" tabIndex=\{0\}>\s*<table>/);
  assert.match(source, /km recorded · \{mileage\.estimatedKm\.toLocaleString\(\)\} km estimated/);
  assert.match(source, /Review rental mileage:/);
  assert.match(source, /All are included until duplicate status is confirmed/);
  assert.match(source, /Time-based \/ mileage depreciation/);
  assert.match(source, /Opening book value − closing book value using the annual declining-balance rate/);
});

test("vehicle cost detail mileage separates estimated segments and reports rental-total mismatches", () => {
  const rentals = [
    { identification: 1, mileageEstimated: false, assignedKilometres: 30 } as Rental & { mileageEstimated: boolean; assignedKilometres: number },
    { identification: 2, mileageEstimated: true, assignedKilometres: 45.5 } as Rental & { mileageEstimated: boolean; assignedKilometres: number },
  ];
  const mismatch = {
    rental_identification: 2, vehicle_identification: 7, source_kilometres: 100,
    assigned_kilometres: 95.5, discrepancy_kilometres: -4.5,
    vehicle_segment_kilometres: 45.5, vehicle_segment_estimated: true,
  };
  const summary = vehicleReportMileageSummary(rentals, (rental) => (rental as Rental & { assignedKilometres: number }).assignedKilometres, [mismatch]);
  assert.deepEqual(summary, { totalKm: 75.5, recordedKm: 30, estimatedKm: 45.5, mismatchRows: [mismatch] });
});
