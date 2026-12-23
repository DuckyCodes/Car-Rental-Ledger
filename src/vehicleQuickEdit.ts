/** Display-name edits are intentionally isolated from vehicle ownership and accounting fields. */
export function normalizeVehicleDisplayName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = value.trim();
  return name.length > 0 && name.length <= 80 ? name : null;
}

export function vehicleDisplayNameUpdatePayload(value: unknown): { name: string } | null {
  const name = normalizeVehicleDisplayName(value);
  return name === null ? null : { name };
}
