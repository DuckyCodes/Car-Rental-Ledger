import test from "node:test";
import assert from "node:assert/strict";
import { archiveVehicleBatch, resetVehicleSelection, selectionAfterVehicleArchive, visibleVehicleSelection } from "../src/vehicleBulkArchive";
import { canOpenVehicleNotesEditor, normalizeVehicleDisplayName, vehicleDisplayNameUpdatePayload, vehicleNotesDraftIsDirty, vehicleNotesUpdatePayload } from "../src/vehicleQuickEdit";

test("vehicle archive deduplicates IDs and reports partial failures by vehicle", async () => {
  const attempted: number[] = [];
  const result = await archiveVehicleBatch([5, 5, 6, 7], async (identification) => {
    attempted.push(identification);
    if (identification === 6) throw new Error("Vehicle is already archived.");
  });
  assert.deepEqual(attempted, [5, 6, 7]);
  assert.deepEqual(result.archived, [5, 7]);
  assert.deepEqual(result.failed, [{ identification: 6, error: "Vehicle is already archived." }]);
});

test("visible vehicle selection ignores hidden IDs and successful archives clear only archived IDs", () => {
  const selected = new Set([4, 5, 6]);
  assert.deepEqual(visibleVehicleSelection([4, 6, 8], selected), [4, 6]);
  assert.deepEqual([...selectionAfterVehicleArchive(selected, [4])], [5, 6]);
  assert.deepEqual([...resetVehicleSelection()], []);
  assert.deepEqual(visibleVehicleSelection([8, 9], resetVehicleSelection()), []);
});

test("vehicle quick rename trims and validates only the display name field", () => {
  assert.equal(normalizeVehicleDisplayName("  Blue Civic  "), "Blue Civic");
  assert.equal(normalizeVehicleDisplayName("  "), null);
  assert.equal(normalizeVehicleDisplayName("x".repeat(81)), null);
  assert.equal(normalizeVehicleDisplayName(25), null);
  assert.deepEqual(vehicleDisplayNameUpdatePayload("  Blue Civic  "), { name: "Blue Civic" });
  assert.equal(vehicleDisplayNameUpdatePayload(""), null);
});

test("vehicle quick notes edit trims, supports clearing, and caps notes without exposing other fields", () => {
  assert.deepEqual(vehicleNotesUpdatePayload("  service history  "), { notes: "service history" });
  assert.deepEqual(vehicleNotesUpdatePayload("   "), { notes: "" });
  assert.equal(vehicleNotesUpdatePayload("x".repeat(2001)), null);
  assert.equal(vehicleNotesUpdatePayload(42), null);
  assert.equal(vehicleNotesDraftIsDirty("same note", " same note "), false);
  assert.equal(vehicleNotesDraftIsDirty("old note", "new note"), true);
  assert.equal(canOpenVehicleNotesEditor(null), true);
  assert.equal(canOpenVehicleNotesEditor(12), false);
});
