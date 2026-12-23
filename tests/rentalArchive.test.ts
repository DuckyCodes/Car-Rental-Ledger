import test from "node:test";
import assert from "node:assert/strict";
import { normalizeArchivedRentals } from "../src/rentalArchive";

test("archived rentals are validated and sorted newest first with deterministic ties", () => {
  const normalized = normalizeArchivedRentals([
    { identification: 1, renter: "Older", start_date: "2026-12-01", end_date: "2026-12-03", deleted_at: "2026-12-10" },
    { identification: 3, renter: "Tie newer ID", start_date: "2026-12-04", end_date: "2026-12-05", deleted_at: "2026-12-11" },
    { identification: 2, renter: "Tie older ID", start_date: "2026-12-02", end_date: "2026-12-03", deleted_at: "2026-12-11" },
  ]);

  assert.deepEqual(normalized.map((rental) => rental.identification), [3, 2, 1]);
  assert.equal(normalized[0].renter, "Tie newer ID");
});

test("archived rental payloads with invalid records are rejected", () => {
  assert.throws(() => normalizeArchivedRentals({}), /response is invalid/);
  assert.throws(() => normalizeArchivedRentals([{ identification: 0, deleted_at: "2026-12-10" }]), /invalid ID/);
  assert.throws(() => normalizeArchivedRentals([{ identification: 1, start_date: "2026-12-01", end_date: "2026-12-03" }]), /missing dates/);
});
