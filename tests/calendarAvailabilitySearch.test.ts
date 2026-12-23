import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { findVehiclesAvailableDuring } from "../src/fleetCalendar";
import type { Car, Rental } from "../src/model";

const car = (identification: number): Car => ({ identification, name: `Car ${identification}`, make_model: "Test vehicle" } as Car);
const rental = (overrides: Partial<Rental> = {}): Rental => ({
  identification: 10, rental_type: "short_term", vehicle_identification: 1,
  start_date: "2026-12-10", end_date: "2026-12-12", vehicle_assignments_json: "[]",
  ...overrides,
} as Rental);

test("availability search follows the whole vehicle-swap timeline and inclusive requested dates", () => {
  const switched = rental({ vehicle_assignments_json: JSON.stringify([
    { vehicle_identification: 1, start_date: "2026-12-10", end_date: "2026-12-12" },
    { vehicle_identification: 2, start_date: "2026-12-12", end_date: "2026-12-15" },
  ]), end_date: "2026-12-15" });
  const cars = [car(1), car(2), car(3)];
  const result = findVehiclesAvailableDuring({ cars, rentals: [switched], blocks: [], start: "2026-12-12", through: "2026-12-13" });
  assert.deepEqual(result.availableVehicleIds, [1, 3]);
  assert.deepEqual(result.invalidRentalIds, []);
  const adjacent = findVehiclesAvailableDuring({ cars, rentals: [switched], blocks: [], start: "2026-12-15", through: "2026-12-15" });
  assert.deepEqual(adjacent.availableVehicleIds, [1, 2, 3]);
});

test("availability search treats same-day rentals and active blocks as occupied but ignores cancelled records", () => {
  const cars = [car(1), car(2), car(3), car(4)];
  const sameDay = rental({ identification: 11, start_date: "2026-12-12", end_date: "2026-12-12" });
  const cancelled = rental({ identification: 12, vehicle_identification: 4, start_date: "2026-12-12", end_date: "2026-12-13" });
  const result = findVehiclesAvailableDuring({
    cars,
    rentals: [sameDay, cancelled],
    cancelledRentalIds: new Set([12]),
    blocks: [
      { vehicle_identification: 2, start_date: "2026-12-12", end_date: "2026-12-14", status: "active" },
      { vehicle_identification: 3, start_date: "2026-12-12", end_date: "2026-12-14", status: "cancelled" },
    ],
    start: "2026-12-12",
    through: "2026-12-12",
  });
  assert.deepEqual(result.availableVehicleIds, [3, 4]);
});

test("invalid overlapping rental assignment history fails closed instead of reporting free vehicles", () => {
  const invalid = rental({ identification: 99, vehicle_assignments_json: "not-json" });
  const result = findVehiclesAvailableDuring({ cars: [car(1), car(2)], rentals: [invalid], blocks: [], start: "2026-12-11", through: "2026-12-11" });
  assert.deepEqual(result.availableVehicleIds, []);
  assert.deepEqual(result.invalidRentalIds, [99]);
  const cancelledInvalid = findVehiclesAvailableDuring({ cars: [car(1), car(2)], rentals: [invalid], blocks: [], cancelledRentalIds: new Set([99]), start: "2026-12-11", through: "2026-12-11" });
  assert.deepEqual(cancelledInvalid.availableVehicleIds, [1, 2]);
});

test("availability search rejects invalid and reversed date ranges", () => {
  const cars = [car(1)];
  assert.deepEqual(findVehiclesAvailableDuring({ cars, rentals: [], blocks: [], start: "2026-02-30", through: "2026-03-01" }), { availableVehicleIds: [], invalidRentalIds: [] });
  assert.deepEqual(findVehiclesAvailableDuring({ cars, rentals: [], blocks: [], start: "2026-12-14", through: "2026-12-13" }), { availableVehicleIds: [], invalidRentalIds: [] });
});

test("calendar page waits for block data and offers booking drafts from confirmed free vehicle results", () => {
  const source = readFileSync(new URL("../src/components/pages/CalendarPage.tsx", import.meta.url), "utf8");
  const styles = readFileSync(new URL("../src/components/pages/CalendarPage.css", import.meta.url), "utf8");
  assert.match(source, /Available from/);
  assert.match(source, /Available through/);
  assert.match(source, /disabled=\{!blocksLoaded\}/);
  assert.match(source, /findVehiclesAvailableDuring\(/);
  assert.match(source, /openNewRental\(\{ vehicle_identification: identification, start_date: availabilitySearch!\.start, end_date: addCalendarDays\(availabilitySearch!\.through, 1\) \}\)/);
  assert.match(source, /Availability could not be confirmed because these rentals have invalid assignment history/);
  assert.match(source, /var\(--calendar-day-column-width, 56px\)/);
  assert.match(styles, /--calendar-day-column-width:56px/);
  assert.match(styles, /--calendar-day-column-width:44px/);
  assert.match(source, /Scroll horizontally to see later dates on desktop or mobile/);
});
