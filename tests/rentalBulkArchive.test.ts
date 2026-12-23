import test from "node:test";
import assert from "node:assert/strict";
import { archiveRentalBatch, resetRentalSelection, selectionAfterRentalArchive, visibleRentalSelection } from "../src/rentalBulkArchive";

test("rental archive deduplicates IDs and reports partial failures by rental", async () => {
  const attempted: number[] = [];
  const result = await archiveRentalBatch([5, 5, 6, 7], async (identification) => {
    attempted.push(identification);
    if (identification === 6) throw new Error("Rental is already archived.");
  });
  assert.deepEqual(attempted, [5, 6, 7]);
  assert.deepEqual(result.archived, [5, 7]);
  assert.deepEqual(result.failed, [{ identification: 6, error: "Rental is already archived." }]);
});

test("visible rental selection ignores hidden IDs and clears only successful archives", () => {
  const selected = new Set([4, 5, 6]);
  assert.deepEqual(visibleRentalSelection([4, 6, 8], selected), [4, 6]);
  assert.deepEqual([...selectionAfterRentalArchive(selected, [4])], [5, 6]);
  assert.deepEqual([...resetRentalSelection()], []);
  assert.deepEqual(visibleRentalSelection([8, 9], resetRentalSelection()), []);
});
