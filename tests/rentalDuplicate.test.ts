import test from "node:test";
import assert from "node:assert/strict";
import { createRentalDuplicateDraft } from "../src/rentalDuplicate";

test("rental duplicate preserves booking terms but resets transactional and vehicle-history fields", () => {
  const duplicate = createRentalDuplicateDraft({
    identification: 51,
    renter: "Alex",
    vehicle_identification: 4,
    rental_type: "monthly",
    start_date: "2026-12-01",
    end_date: "2027-01-01",
    daily_rate: 125,
    monthly_rate: 2100,
    contract_amount_cents: 210_000,
    start_km: 1200,
    end_km: 1500,
    manually_entered_total_kilometres: 300,
    deposit_collected: 500,
    deposit_returned: 500,
    vehicle_assignments_json: "[{\"vehicle_identification\":4}]",
    rental_payments: [{ identification: 17 }],
    journal_entries: [{ identification: 19 }],
    source_record_audit: [{ identification: 23 }],
    created_at: "2026-12-01T00:00:00Z",
  } as any);

  assert.equal("identification" in duplicate, false);
  assert.equal(duplicate.renter, "Alex");
  assert.equal(duplicate.vehicle_identification, 4);
  assert.equal(duplicate.start_date, "2026-12-01");
  assert.equal(duplicate.end_date, "2027-01-01");
  assert.equal(duplicate.daily_rate, 125);
  assert.equal(duplicate.contract_amount_cents, 210_000);
  assert.equal(duplicate.vehicle_assignments_json, "[]");
  assert.equal(duplicate.start_km, 0);
  assert.equal(duplicate.end_km, 0);
  assert.equal(duplicate.manually_entered_total_kilometres, 0);
  assert.equal(duplicate.deposit_collected, 0);
  assert.equal(duplicate.deposit_returned, 0);
  assert.equal("rental_payments" in duplicate, false);
  assert.equal("journal_entries" in duplicate, false);
  assert.equal("source_record_audit" in duplicate, false);
  assert.equal("created_at" in duplicate, false);
});
