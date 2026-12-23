import { validateVehicleAssignments, type VehicleAssignment } from "../src/rentalAssignments";

type RentalRow = {
  identification: number;
  vehicle_identification: number;
  start_date: string;
  end_date: string;
  vehicle_assignments_json?: string | null;
};

const occupiedEnd = (start: string, end: string) => end === start
  ? new Date(Date.parse(`${end}T00:00:00.000Z`) + 86_400_000).toISOString().slice(0, 10)
  : end;

/** Validate the proposed timeline and fail closed when another active rental has invalid timeline data. */
export function validateRentalAssignmentAvailability(
  proposedRental: RentalRow,
  rawAssignments: unknown,
  allVehicles: ReadonlySet<number>,
  existingRentals: RentalRow[],
  cancelledRentalIds: ReadonlySet<number> = new Set(),
): { valid: true; assignments: VehicleAssignment[] } | { valid: false; error: string } {
  const proposed = validateVehicleAssignments(proposedRental, rawAssignments, allVehicles);
  if (!proposed.valid) return proposed;

  for (const existing of existingRentals) {
    if (existing.identification === proposedRental.identification || cancelledRentalIds.has(existing.identification)) continue;
    const current = validateVehicleAssignments(existing, existing.vehicle_assignments_json || "[]", allVehicles);
    if (!current.valid) {
      const intersects = proposed.assignments.some((a) => a.start_date < occupiedEnd(existing.start_date, existing.end_date) && existing.start_date < occupiedEnd(a.start_date, a.end_date));
      if (intersects) return { valid: false, error: `Rental #${existing.identification} has invalid vehicle assignments and needs review before availability can be confirmed.` };
      continue;
    }
    for (const requested of proposed.assignments) {
      const overlap = current.assignments.find((occupied) =>
        occupied.vehicle_identification === requested.vehicle_identification &&
        occupied.start_date < occupiedEnd(requested.start_date, requested.end_date) && requested.start_date < occupiedEnd(occupied.start_date, occupied.end_date),
      );
      if (overlap) return { valid: false, error: `Vehicle #${requested.vehicle_identification} is already reserved by rental #${existing.identification} during ${overlap.start_date} to ${overlap.end_date}.` };
    }
  }
  return proposed;
}
