import type { FleetAvailabilityBlock, Rental } from "./model";

const utcDay = (date: string) => Math.floor(Date.parse(`${date}T00:00:00.000Z`) / 86_400_000);

/** Counts active block-days in a half-open period, once per vehicle and excluding days already occupied by a rental. */
export function unavailableVehicleDays(input: {
  vehicleIds: ReadonlySet<number>;
  start: string;
  end: string;
  blocks: readonly FleetAvailabilityBlock[];
  rentals: readonly Pick<Rental, "vehicle_identification" | "start_date" | "end_date">[];
  vehicleAvailableFrom?: ReadonlyMap<number, string>;
}): number {
  const start = utcDay(input.start);
  const end = utcDay(input.end);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return 0;
  const occupiedByVehicle = new Map<number, Set<number>>();
  for (const rental of input.rentals) {
    const id = rental.vehicle_identification;
    if (id == null || !input.vehicleIds.has(id)) continue;
    const days = occupiedByVehicle.get(id) || new Set<number>();
    const rentalStart = Math.max(start, utcDay(rental.start_date), input.vehicleAvailableFrom?.has(id) ? utcDay(input.vehicleAvailableFrom.get(id)!) : start);
    const rentalEnd = Math.min(end, utcDay(rental.end_date));
    for (let day = rentalStart; day < rentalEnd; day++) days.add(day);
    // Same-day bookings occupy their service date, matching the ledger's rental-day convention.
    if (rental.start_date === rental.end_date && rentalStart >= start && rentalStart < end) days.add(rentalStart);
    occupiedByVehicle.set(id, days);
  }
  const blockedByVehicle = new Map<number, Set<number>>();
  for (const block of input.blocks) {
    if (block.status !== "active" || !input.vehicleIds.has(block.vehicle_identification)) continue;
    const days = blockedByVehicle.get(block.vehicle_identification) || new Set<number>();
    const blockStart = Math.max(start, utcDay(block.start_date), input.vehicleAvailableFrom?.has(block.vehicle_identification) ? utcDay(input.vehicleAvailableFrom.get(block.vehicle_identification)!) : start);
    const blockEnd = Math.min(end, utcDay(block.end_date));
    for (let day = blockStart; day < blockEnd; day++) days.add(day);
    // Availability blocks are also half-open; a zero-length same-day block is one service day.
    if (block.start_date === block.end_date && blockStart >= start && blockStart < end) days.add(blockStart);
    blockedByVehicle.set(block.vehicle_identification, days);
  }
  let count = 0;
  for (const [vehicleId, blocked] of blockedByVehicle) {
    const occupied = occupiedByVehicle.get(vehicleId) || new Set<number>();
    for (const day of blocked) if (!occupied.has(day)) count++;
  }
  return count;
}
