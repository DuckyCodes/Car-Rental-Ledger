import { isValidIsoDate } from "./dateValidation";
import { validateVehicleAssignments, type VehicleAssignment } from "../src/rentalAssignments";

export type AvailabilityBlockType = "maintenance" | "cleaning" | "personal_use" | "other";
export type AvailabilityBlockStatus = "active" | "cancelled";
export type AvailabilityBlockDraft = {
  vehicle_identification: number;
  block_type: AvailabilityBlockType;
  start_date: string;
  end_date: string;
  title?: string;
  notes?: string;
  status?: AvailabilityBlockStatus;
};
export type AvailabilityBlockRow = AvailabilityBlockDraft & { identification: number; status: AvailabilityBlockStatus };
export type AvailabilityRentalRow = {
  identification: number;
  vehicle_identification: number;
  start_date: string;
  end_date: string;
  vehicle_assignments_json?: string | null;
};

const occupiedEnd = (start: string, end: string) => end === start
  ? new Date(Date.parse(`${end}T00:00:00.000Z`) + 86_400_000).toISOString().slice(0, 10)
  : end;
const overlaps = (aStart: string, aEnd: string, bStart: string, bEnd: string) =>
  aStart < occupiedEnd(bStart, bEnd) && bStart < occupiedEnd(aStart, aEnd);

export function validateAvailabilityBlock(input: unknown): { valid: true; block: AvailabilityBlockDraft & { status: AvailabilityBlockStatus } } | { valid: false; error: string } {
  if (!input || typeof input !== "object") return { valid: false, error: "Availability block must be an object." };
  const value = input as Record<string, unknown>;
  const vehicleId = Number(value.vehicle_identification);
  if (!Number.isSafeInteger(vehicleId) || vehicleId <= 0) return { valid: false, error: "Choose a valid vehicle." };
  if (!["maintenance", "cleaning", "personal_use", "other"].includes(String(value.block_type)))
    return { valid: false, error: "Choose a valid availability block type." };
  if (!isValidIsoDate(value.start_date) || !isValidIsoDate(value.end_date) || String(value.end_date) < String(value.start_date))
    return { valid: false, error: "Availability block dates must form a valid calendar range." };
  const status = value.status == null ? "active" : String(value.status);
  if (status !== "active" && status !== "cancelled") return { valid: false, error: "Availability block status must be active or cancelled." };
  const title = String(value.title ?? "").trim();
  const notes = String(value.notes ?? "").trim();
  if (title.length > 160 || notes.length > 4000) return { valid: false, error: "Availability block title or notes exceed the supported length." };
  return { valid: true, block: { vehicle_identification: vehicleId, block_type: value.block_type as AvailabilityBlockType,
    start_date: String(value.start_date), end_date: String(value.end_date), title, notes, status: status as AvailabilityBlockStatus } };
}

/** Fail closed when a block overlaps a rental whose assignment history cannot be trusted. */
export function validateAvailabilityBlockConflicts(
  block: AvailabilityBlockDraft & { status: AvailabilityBlockStatus },
  vehicleIds: ReadonlySet<number>,
  rentals: AvailabilityRentalRow[],
  existingBlocks: AvailabilityBlockRow[],
  excludedBlockId?: number,
  cancelledRentalIds: ReadonlySet<number> = new Set(),
): { valid: true } | { valid: false; error: string } {
  if (block.status === "cancelled") return { valid: true };
  for (const rental of rentals) {
    if (cancelledRentalIds.has(rental.identification) || !overlaps(block.start_date, block.end_date, rental.start_date, rental.end_date)) continue;
    const result = validateVehicleAssignments(rental, rental.vehicle_assignments_json || "[]", vehicleIds);
    if (!result.valid) return { valid: false, error: `Rental #${rental.identification} has invalid vehicle assignments and needs review before availability can be confirmed.` };
    const assigned = result.assignments.find((assignment: VehicleAssignment) => assignment.vehicle_identification === block.vehicle_identification && overlaps(block.start_date, block.end_date, assignment.start_date, assignment.end_date));
    if (assigned) return { valid: false, error: `Vehicle #${block.vehicle_identification} is already reserved by rental #${rental.identification} during ${assigned.start_date} to ${assigned.end_date}.` };
  }
  const conflict = existingBlocks.find((existing) => existing.identification !== excludedBlockId && existing.status === "active" &&
    existing.vehicle_identification === block.vehicle_identification && overlaps(block.start_date, block.end_date, existing.start_date, existing.end_date));
  if (conflict) return { valid: false, error: `Vehicle #${block.vehicle_identification} already has an active ${conflict.block_type.replaceAll("_", " ")} block during ${conflict.start_date} to ${conflict.end_date}.` };
  return { valid: true };
}

/** A booking assignment may not use a vehicle during an active operational block. */
export function validateRentalAssignmentsAgainstAvailabilityBlocks(
  assignments: VehicleAssignment[],
  blocks: AvailabilityBlockRow[],
): { valid: true } | { valid: false; error: string } {
  for (const assignment of assignments) {
    const conflict = blocks.find((block) => block.status === "active" &&
      block.vehicle_identification === assignment.vehicle_identification &&
      overlaps(assignment.start_date, assignment.end_date, block.start_date, block.end_date));
    if (conflict) return { valid: false, error: `Vehicle #${assignment.vehicle_identification} is unavailable due to ${conflict.block_type.replaceAll("_", " ")} block #${conflict.identification} during ${conflict.start_date} to ${conflict.end_date}.` };
  }
  return { valid: true };
}
