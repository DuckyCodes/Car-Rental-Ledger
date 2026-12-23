import test from "node:test";
import assert from "node:assert/strict";
import { archiveExpenseBatch } from "../src/expenseBulkArchive";

test("expense bulk archive deduplicates visible IDs and continues after a per-record failure", async () => {
  const attempted: number[] = [];
  const result = await archiveExpenseBatch([12, 12, 13, 0, 14], async (identification) => {
    attempted.push(identification);
    if (identification === 13) throw new Error("Expense is already archived.");
  });
  assert.deepEqual(attempted, [12, 13, 14]);
  assert.deepEqual(result.archived, [12, 14]);
  assert.deepEqual(result.failed, [{ identification: 13, error: "Expense is already archived." }, { identification: 0, error: "Invalid expense identifier." }]);
});

test("expense bulk archive returns partial failure details without dropping failed IDs", async () => {
  const result = await archiveExpenseBatch([21, 22], async (identification) => {
    if (identification === 22) throw new Error("Not authorized.");
  });
  assert.deepEqual(result.archived, [21]);
  assert.deepEqual(result.failed, [{ identification: 22, error: "Not authorized." }]);
});
