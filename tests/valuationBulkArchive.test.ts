import test from "node:test";
import assert from "node:assert/strict";
import { archiveValuationBatch, selectionAfterValuationArchive, visibleValuationSelection } from "../src/valuationBulkArchive";

test("valuation archive deduplicates IDs and reports partial failures per valuation", async () => {
  const attempted: number[] = [];
  const result = await archiveValuationBatch([5, 5, 6, 7], async (identification) => {
    attempted.push(identification);
    if (identification === 6) throw new Error("Valuation is already archived.");
  });
  assert.deepEqual(attempted, [5, 6, 7]);
  assert.deepEqual(result.archived, [5, 7]);
  assert.deepEqual(result.failed, [{ identification: 6, error: "Valuation is already archived." }]);
});

test("valuation selection ignores hidden IDs and only clears successful archives", () => {
  const selected = new Set([4, 5, 6]);
  assert.deepEqual(visibleValuationSelection([4, 6, 8], selected), [4, 6]);
  assert.deepEqual([...selectionAfterValuationArchive(selected, [4])], [5, 6]);
});
