import type { Rental } from "./model";

export type VehicleAssignment = {
  vehicle_identification: number;
  start_date: string;
  end_date: string;
  start_km?: number | null;
  end_km?: number | null;
  kilometres?: number | null;
  mileage_estimated?: boolean;
};

export type AssignmentValidation =
  | { valid: true; assignments: VehicleAssignment[] }
  | { valid: false; error: string };

const validDate = (value: unknown): value is string => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
};

/** Validate a complete [start_date, end_date) vehicle timeline for one rental. */
export function validateVehicleAssignments(
  rental: Pick<Rental, "vehicle_identification" | "start_date" | "end_date">,
  raw: unknown,
  validVehicleIds?: ReadonlySet<number>,
): AssignmentValidation {
  if (!validDate(rental.start_date) || !validDate(rental.end_date) || rental.end_date < rental.start_date)
    return { valid: false, error: "Rental dates must form a valid, non-empty service period." };
  let assignments: unknown;
  try { assignments = typeof raw === "string" ? JSON.parse(raw || "[]") : raw; }
  catch { return { valid: false, error: "Vehicle assignments contain malformed JSON." }; }
  if (assignments == null || (Array.isArray(assignments) && assignments.length === 0))
    assignments = [{ vehicle_identification: rental.vehicle_identification, start_date: rental.start_date, end_date: rental.end_date }];
  if (!Array.isArray(assignments) || assignments.length === 0)
    return { valid: false, error: "Vehicle assignments must be a non-empty list." };
  const normalized: VehicleAssignment[] = [];
  for (const [index, item] of assignments.entries()) {
    if (!item || typeof item !== "object") return { valid: false, error: `Assignment ${index + 1} is invalid.` };
    const a = item as Record<string, unknown>;
    const vehicleId = Number(a.vehicle_identification);
    if (!Number.isSafeInteger(vehicleId) || vehicleId <= 0 || (validVehicleIds && !validVehicleIds.has(vehicleId)))
      return { valid: false, error: `Assignment ${index + 1} references an invalid vehicle.` };
    if (!validDate(a.start_date) || !validDate(a.end_date) || a.end_date < a.start_date || (a.end_date === a.start_date && rental.start_date !== rental.end_date))
      return { valid: false, error: `Assignment ${index + 1} must have valid, increasing dates.` };
    if (a.start_date < rental.start_date || a.end_date > rental.end_date)
      return { valid: false, error: `Assignment ${index + 1} falls outside the rental period.` };
    if (index === 0 && a.start_date !== rental.start_date)
      return { valid: false, error: "Vehicle assignments must start on the rental start date." };
    if (index > 0 && a.start_date !== normalized[index - 1].end_date)
      return { valid: false, error: "Vehicle assignments must be ordered, gap-free, and non-overlapping." };
    for (const key of ["start_km", "end_km", "kilometres"] as const) {
      if (a[key] != null && (!Number.isFinite(Number(a[key])) || Number(a[key]) < 0))
        return { valid: false, error: `Assignment ${index + 1} has an invalid ${key} reading.` };
    }
    if (a.start_km != null && a.end_km != null && Number(a.end_km) < Number(a.start_km))
      return { valid: false, error: `Assignment ${index + 1} ending odometer cannot be below its starting odometer.` };
    normalized.push({ vehicle_identification: vehicleId, start_date: a.start_date, end_date: a.end_date,
      start_km: a.start_km == null ? null : Number(a.start_km), end_km: a.end_km == null ? null : Number(a.end_km),
      kilometres: a.kilometres == null ? null : Number(a.kilometres), mileage_estimated: Boolean(a.mileage_estimated) });
  }
  if (normalized.at(-1)?.end_date !== rental.end_date)
    return { valid: false, error: "Vehicle assignments must cover the rental through its end date." };
  return { valid: true, assignments: normalized };
}

export function assignmentDays(assignment: Pick<VehicleAssignment, "start_date" | "end_date">) {
  return assignment.start_date === assignment.end_date ? 1 : Math.max(0, Math.round((Date.parse(`${assignment.end_date}T00:00:00Z`) - Date.parse(`${assignment.start_date}T00:00:00Z`)) / 86_400_000));
}

export function shouldPersistVehicleAssignments(assignments: ReadonlyArray<VehicleAssignment>) {
  return assignments.length > 1 || assignments.some((assignment) =>
    assignment.start_km != null || assignment.end_km != null || assignment.kilometres != null || assignment.mileage_estimated,
  );
}
