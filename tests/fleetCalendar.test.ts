import test from "node:test";
import assert from "node:assert/strict";
import { addCalendarMonths, bookingSpanInRange, calendarRange, fleetCalendarRows } from "../src/fleetCalendar";
import type { Car, Rental } from "../src/model";

const car = (identification: number): Car => ({ identification, name: `Car ${identification}`, make_model: "Test vehicle" } as Car);
const rental = (overrides: Partial<Rental> = {}): Rental => ({
  identification: 1, rental_type: "short_term", vehicle_identification: 1,
  booking_source: "Direct", renter: "Keemper", start_date: "2026-12-07", end_date: "2026-12-17",
  start_km: 0, end_km: 0, manually_entered_total_kilometres: 0, commercial_insurance_used: 0,
  daily_rate: 100, direct_total_income: 1000, extra_km_rate: 0, included_km_per_day: 0,
  extra_km_revenue: 0, turo_gross_income: 0, turo_discount: 0, turo_fee: 0,
  turo_provincial_sales_tax: 0, turo_goods_services_tax: 0, on_trip_charging_fee: 0,
  post_trip_charging_fee: 0, ticket_fee: 0, late_fee: 0, add_on_fee: 0, drop_off_fee: 0,
  other_platform_fee: 0, damage_fee: 0, admin_fee: 0, cleaning_fee: 0, other_revenue: 0,
  deposit_collected: 0, deposit_returned: 0, notes: "", ...overrides,
} as Rental);

test("week calendar uses Monday-start half-open seven day interval", () => {
  assert.deepEqual(calendarRange("2026-12-09", "week"), { start: "2026-12-07", end: "2026-12-14" });
});

test("month navigation clamps month-end days and crosses years", () => {
  assert.equal(addCalendarMonths("2026-01-31", 1), "2026-02-28");
  assert.equal(addCalendarMonths("2026-12-15", 1), "2027-01-15");
});

test("vehicle swap appears on original and replacement car only for the assigned half-open dates", () => {
  const switched = rental({ vehicle_assignments_json: JSON.stringify([
    { vehicle_identification: 1, start_date: "2026-12-07", end_date: "2026-12-11" },
    { vehicle_identification: 2, start_date: "2026-12-11", end_date: "2026-12-17" },
  ]) });
  const result = fleetCalendarRows({ cars: [car(1), car(2)], rentals: [switched], start: "2026-12-07", end: "2026-12-14", today: "2026-12-10" });
  assert.equal(result.invalidAssignments.length, 0);
  assert.deepEqual(result.rows[0].bookings.map((booking) => booking.assignment.end_date), ["2026-12-11"]);
  assert.deepEqual(result.rows[1].bookings.map((booking) => booking.assignment.start_date), ["2026-12-11"]);
  assert.equal(result.rows[0].bookings[0].status, "active");
});

test("switched rental status follows each assignment segment across past, active, and future dates", () => {
  const switched = rental({ start_date: "2026-12-07", end_date: "2026-12-17", vehicle_assignments_json: JSON.stringify([
    { vehicle_identification: 1, start_date: "2026-12-07", end_date: "2026-12-11" },
    { vehicle_identification: 2, start_date: "2026-12-11", end_date: "2026-12-13" },
    { vehicle_identification: 3, start_date: "2026-12-13", end_date: "2026-12-17" },
  ]) });
  const result = fleetCalendarRows({ cars: [car(1), car(2), car(3)], rentals: [switched], start: "2026-12-07", end: "2026-12-17", today: "2026-12-12" });
  assert.equal(result.invalidAssignments.length, 0);
  assert.equal(result.rows[0].bookings[0].status, "completed");
  assert.equal(result.rows[1].bookings[0].status, "active");
  assert.equal(result.rows[2].bookings[0].status, "upcoming");
});

test("invalid assignment timeline is surfaced and never shown on base vehicle", () => {
  const invalid = rental({ vehicle_assignments_json: "bad-json" });
  const result = fleetCalendarRows({ cars: [car(1)], rentals: [invalid], start: "2026-12-07", end: "2026-12-14", today: "2026-12-10" });
  assert.equal(result.invalidAssignments.length, 1);
  assert.equal(result.rows[0].bookings.length, 0);
});

test("same-day rental stays visible as one service-day booking", () => {
  const sameDay = rental({ identification: 19, start_date: "2026-12-11", end_date: "2026-12-11" });
  const result = fleetCalendarRows({ cars: [car(1)], rentals: [sameDay], start: "2026-12-10", end: "2026-12-13", today: "2026-12-11" });
  const booking = result.rows[0].bookings[0];
  assert.equal(booking.status, "active");
  assert.deepEqual(bookingSpanInRange(booking.assignment, { start: "2026-12-10", end: "2026-12-13" }), { offsetDays: 1, durationDays: 1, start: "2026-12-11", end: "2026-12-11" });
});
