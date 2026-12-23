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

/** Notes can be cleared, but the quick edit cannot change financial vehicle fields. */
export function vehicleNotesUpdatePayload(value: unknown): { notes: string } | null {
  if (typeof value !== "string") return null;
  const notes = value.trim();
  return notes.length <= 2000 ? { notes } : null;
}

/** Compares a quick edit against the exact note value loaded into its draft. */
export function vehicleNotesDraftIsDirty(original: unknown, draft: unknown): boolean {
  return typeof original === "string" && typeof draft === "string" && draft.trim() !== original.trim();
}

export function canOpenVehicleNotesEditor(savingVehicleIdentification: number | null): boolean {
  return savingVehicleIdentification === null;
}
