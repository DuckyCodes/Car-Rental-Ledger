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

test("a later archived-rental response replaces the first response", () => {
  const firstLoad = normalizeArchivedRentals([
    { identification: 1, renter: "First", start_date: "2026-12-01", end_date: "2026-12-02", deleted_at: "2026-12-10" },
  ]);
  const refreshedLoad = normalizeArchivedRentals([
    { identification: 2, renter: "Archived later", start_date: "2026-12-03", end_date: "2026-12-04", deleted_at: "2026-12-12" },
    { identification: 1, renter: "First", start_date: "2026-12-01", end_date: "2026-12-02", deleted_at: "2026-12-10" },
  ]);

  assert.deepEqual(firstLoad.map((rental) => rental.identification), [1]);
  assert.deepEqual(refreshedLoad.map((rental) => rental.identification), [2, 1]);
});
