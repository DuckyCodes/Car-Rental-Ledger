import type { Car, Rental } from "./model";
import { assignmentDays, validateVehicleAssignments, type VehicleAssignment } from "./rentalAssignments";

export type FleetCalendarBooking = {
  rental: Rental;
  assignment: VehicleAssignment;
  status: "active" | "upcoming" | "completed";
};

export type FleetCalendarRow = { car: Car; bookings: FleetCalendarBooking[] };
export type InvalidCalendarAssignment = { rental_identification: number; reason: string };

export const addCalendarDays = (date: string, days: number) => {
  const value = new Date(`${date}T00:00:00.000Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
};

export const addCalendarMonths = (date: string, months: number) => {
  const value = new Date(`${date}T00:00:00.000Z`);
  const targetMonth = value.getUTCMonth() + months;
  const targetYear = value.getUTCFullYear() + Math.floor(targetMonth / 12);
  const normalizedMonth = ((targetMonth % 12) + 12) % 12;
  const day = Math.min(value.getUTCDate(), new Date(Date.UTC(targetYear, normalizedMonth + 1, 0)).getUTCDate());
  return new Date(Date.UTC(targetYear, normalizedMonth, day)).toISOString().slice(0, 10);
};

export const startOfCalendarWeek = (date: string) => {
  const day = new Date(`${date}T00:00:00.000Z`).getUTCDay();
  return addCalendarDays(date, -((day + 6) % 7));
};

export const calendarRange = (anchor: string, view: "week" | "month") => {
  if (view === "week") {
    const start = startOfCalendarWeek(anchor);
    return { start, end: addCalendarDays(start, 7) };
  }
  const date = new Date(`${anchor}T00:00:00.000Z`);
  const first = `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-01`;
  const gridStart = startOfCalendarWeek(first);
  const last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);
  return { start: gridStart, end: addCalendarDays(startOfCalendarWeek(last), 7) };
};

export function fleetCalendarRows(input: {
  cars: Car[]; rentals: Rental[]; start: string; end: string; today: string;
  cancelledRentalIds?: ReadonlySet<number>;
}): { rows: FleetCalendarRow[]; invalidAssignments: InvalidCalendarAssignment[] } {
  const vehicleIds = new Set(input.cars.map((car) => car.identification));
  const cancelled = input.cancelledRentalIds || new Set<number>();
  const invalidAssignments: InvalidCalendarAssignment[] = [];
  const validBookings: FleetCalendarBooking[] = [];
  for (const rental of input.rentals) {
    if (cancelled.has(rental.identification)) continue;
    const result = validateVehicleAssignments(rental, rental.vehicle_assignments_json || "[]", vehicleIds);
    if (!result.valid) { invalidAssignments.push({ rental_identification: rental.identification, reason: result.error }); continue; }
    for (const assignment of result.assignments) {
      if (assignment.start_date >= input.end || assignment.end_date <= input.start) continue;
      const status: FleetCalendarBooking["status"] = assignment.start_date <= input.today && input.today < assignment.end_date || assignment.start_date === assignment.end_date && input.today === assignment.start_date
        ? "active" : assignment.start_date > input.today ? "upcoming" : "completed";
      validBookings.push({ rental, assignment, status });
    }
  }
  return {
    rows: input.cars.map((car) => ({ car, bookings: validBookings.filter((booking) => booking.assignment.vehicle_identification === car.identification).sort((a, b) => a.assignment.start_date.localeCompare(b.assignment.start_date)) })),
    invalidAssignments,
  };
}

export function bookingSpanInRange(assignment: VehicleAssignment, range: { start: string; end: string }) {
  const start = assignment.start_date > range.start ? assignment.start_date : range.start;
  const end = assignment.end_date < range.end ? assignment.end_date : range.end;
  const offsetDays = assignmentDays({ start_date: range.start, end_date: start });
  const durationDays = assignmentDays({ start_date: start, end_date: end });
  return { start, end, offsetDays, durationDays };
}
