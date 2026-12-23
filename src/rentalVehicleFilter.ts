import type { Rental } from "./model";
import type { VehicleAssignment } from "./rentalAssignments";

/** Resolve the dated vehicle segments shown by record management, with legacy fallback. */
export function rentalAssignmentDisplayRows(rental: Pick<Rental, "vehicle_identification" | "start_date" | "end_date" | "vehicle_assignments_json">): VehicleAssignment[] {
  try {
    const parsed: unknown = JSON.parse(rental.vehicle_assignments_json || "[]");
    if (Array.isArray(parsed) && parsed.length > 0) {
      return parsed.filter((row): row is VehicleAssignment => Boolean(row) && typeof row === "object" &&
        Number.isSafeInteger(Number((row as VehicleAssignment).vehicle_identification)) &&
        typeof (row as VehicleAssignment).start_date === "string" && typeof (row as VehicleAssignment).end_date === "string");
    }
  } catch {
    // Preserve visibility in the record list even when malformed history needs separate review.
  }
  return [{
    vehicle_identification: Number(rental.vehicle_identification),
    start_date: rental.start_date,
    end_date: rental.end_date,
  }];
}

/** A vehicle filter matches any dated assignment segment, not just the legacy primary ID. */
export function rentalMatchesVehicleFilter(
  rental: Pick<Rental, "vehicle_identification" | "start_date" | "end_date" | "vehicle_assignments_json">,
  vehicleFilter: string,
): boolean {
  if (vehicleFilter === "all") return true;
  const selected = Number(vehicleFilter);
  return Number.isSafeInteger(selected) && rentalAssignmentDisplayRows(rental)
    .some((assignment) => Number(assignment.vehicle_identification) === selected);
}
