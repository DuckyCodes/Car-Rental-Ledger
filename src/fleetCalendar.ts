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

export type RentalScheduleAssignment = VehicleAssignment;
export type RentalScheduleMove = {
  rental: Rental;
  dayDelta: number;
  previousAssignments: RentalScheduleAssignment[];
  nextAssignments: RentalScheduleAssignment[];
};

export function rentalFirstVehicleId(rental: Rental) {
  try {
    const assignments = JSON.parse(rental.vehicle_assignments_json || "[]");
    const vehicleId = Array.isArray(assignments) && assignments.length
      ? Number(assignments[0]?.vehicle_identification)
      : Number(rental.vehicle_identification);
    return Number.isSafeInteger(vehicleId) && vehicleId > 0 ? vehicleId : Number(rental.vehicle_identification);
  } catch {
    return Number(rental.vehicle_identification);
  }
}

const calendarDateIsValid = (value: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
};

const calendarDayDifference = (from: string, to: string) => {
  return Math.round((Date.parse(`${to}T00:00:00.000Z`) - Date.parse(`${from}T00:00:00.000Z`)) / 86_400_000);
};

/** Shift a complete rental timeline while preserving each assignment's duration and distance. */
export function shiftRentalSchedule(
  rental: Rental,
  newStartDate: string,
  vehicleIds?: ReadonlySet<number>,
): RentalScheduleMove {
  if (!calendarDateIsValid(rental.start_date) || !calendarDateIsValid(rental.end_date) || rental.end_date < rental.start_date) {
    throw new Error("The saved rental dates are invalid. Review the rental before rescheduling it.");
  }
  if (!calendarDateIsValid(newStartDate)) throw new Error("Choose a valid start date to reschedule this rental.");

  let previousAssignments: RentalScheduleAssignment[];
  let hasExplicitAssignmentTimeline = false;
  try {
    const saved = JSON.parse(rental.vehicle_assignments_json || "[]");
    if (!Array.isArray(saved)) throw new Error("Saved vehicle assignments are not a list.");
    hasExplicitAssignmentTimeline = saved.length > 0;
    previousAssignments = saved.length
      ? saved
      : [{ vehicle_identification: Number(rental.vehicle_identification), start_date: rental.start_date, end_date: rental.end_date }];
  } catch {
    throw new Error("Saved vehicle assignments are malformed. Repair the rental timeline before rescheduling.");
  }
  if (previousAssignments.some((assignment) => !calendarDateIsValid(assignment.start_date) || !calendarDateIsValid(assignment.end_date) || assignment.end_date < assignment.start_date)) {
    throw new Error("Saved vehicle assignment dates are invalid. Repair the rental timeline before rescheduling.");
  }

  const dayDelta = calendarDayDifference(rental.start_date, newStartDate);
  const nextStartDate = newStartDate;
  const nextEndDate = addCalendarDays(rental.end_date, dayDelta);
  const nextAssignments = previousAssignments.map((assignment) => ({
    ...assignment,
    start_date: addCalendarDays(assignment.start_date, dayDelta),
    end_date: addCalendarDays(assignment.end_date, dayDelta),
  }));
  const shiftedRental: Rental = {
    ...rental,
    start_date: nextStartDate,
    end_date: nextEndDate,
    vehicle_identification: Number(nextAssignments[0]?.vehicle_identification ?? rental.vehicle_identification),
    vehicle_assignments_json: hasExplicitAssignmentTimeline ? JSON.stringify(nextAssignments) : "[]",
  };
  if (vehicleIds) {
    const checked = validateVehicleAssignments(shiftedRental, shiftedRental.vehicle_assignments_json || "[]", vehicleIds);
    if (!checked.valid) throw new Error(`This rental cannot be safely rescheduled: ${checked.error}`);
  }
  return { rental: shiftedRental, dayDelta, previousAssignments, nextAssignments };
}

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
