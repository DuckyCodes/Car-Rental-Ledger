import test from "node:test";
import assert from "node:assert/strict";
import { appendExpenseNoteBatch, validateExpenseNote } from "../src/expenseBulkNotes";

test("expense note validation trims input and enforces the 500 character limit", () => {
  assert.equal(validateExpenseNote("  Follow up with renter  "), "Follow up with renter");
  assert.throws(() => validateExpenseNote("  \n"), /between 1 and 500/);
  assert.throws(() => validateExpenseNote("x".repeat(501)), /between 1 and 500/);
});

test("bulk note appends deduplicate IDs and continue after per-record failures", async () => {
  const attempted: Array<[number, string]> = [];
  const result = await appendExpenseNoteBatch([12, 12, 13, 0, 14], "  Receipt checked  ", async (identification, note) => {
    attempted.push([identification, note]);
    if (identification === 13) throw new Error("Expense is archived.");
  });
  assert.deepEqual(attempted, [[12, "Receipt checked"], [13, "Receipt checked"], [14, "Receipt checked"]]);
  assert.deepEqual(result.appended, [12, 14]);
  assert.deepEqual(result.failed, [
    { identification: 13, error: "Expense is archived." },
    { identification: 0, error: "Invalid expense identifier." },
  ]);
});
