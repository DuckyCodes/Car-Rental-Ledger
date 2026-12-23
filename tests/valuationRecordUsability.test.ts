import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { listValuations } from "../src/valuationOrdering";

const rows = [
  { identification: 1, vehicle_identification: 10, date: "2026-01-03", odometer_km: 12000, market_value: 15000, notes: "winter inspection" },
  { identification: 2, vehicle_identification: 20, date: "2026-02-01", odometer_km: 8000, market_value: 22000, notes: "body work" },
  { identification: 3, vehicle_identification: 10, date: "2026-01-03", odometer_km: 14000, market_value: 12000, notes: "Spring check" },
];

const vehicleName = (id: number) => id === 10 ? "Blue Civic" : "White SUV";

test("valuation list searches vehicle, notes, date and record number and filters by vehicle and inclusive dates", () => {
  assert.deepEqual(listValuations(rows, vehicleName, { query: "civic" }).map((row) => row.identification), [3, 1]);
  assert.deepEqual(listValuations(rows, vehicleName, { query: "body work" }).map((row) => row.identification), [2]);
  assert.deepEqual(listValuations(rows, vehicleName, { query: "#2" }).map((row) => row.identification), [2]);
  assert.deepEqual(listValuations(rows, vehicleName, { vehicleIdentification: 10, fromDate: "2026-01-03", toDate: "2026-01-03" }).map((row) => row.identification), [3, 1]);
  assert.deepEqual(listValuations(rows, vehicleName, { fromDate: "2026-01-04" }).map((row) => row.identification), [2]);
});

test("valuation list sorts dates and market values with stable ties without mutating source records", () => {
  assert.deepEqual(listValuations(rows, vehicleName, { sort: "date-newest" }).map((row) => row.identification), [2, 3, 1]);
  assert.deepEqual(listValuations(rows, vehicleName, { sort: "date-oldest" }).map((row) => row.identification), [3, 1, 2]);
  assert.deepEqual(listValuations(rows, vehicleName, { sort: "value-high" }).map((row) => row.identification), [2, 1, 3]);
  assert.deepEqual(listValuations(rows, vehicleName, { sort: "value-low" }).map((row) => row.identification), [3, 1, 2]);
  assert.deepEqual(rows.map((row) => row.identification), [1, 2, 3]);
});

test("primary rental and valuation tables are named keyboard-focusable scroll regions", () => {
  const rentals = readFileSync(new URL("../src/components/pages/RentalsPage.tsx", import.meta.url), "utf8");
  const valuations = readFileSync(new URL("../src/components/pages/ValuationsPage.tsx", import.meta.url), "utf8");
  assert.match(rentals, /className="panel table-panel" tabIndex=\{0\} role="region" aria-label="Rental records table"/);
  assert.match(valuations, /className="panel table-panel" tabIndex=\{0\} role="region" aria-label="Valuation records table"/);
});
