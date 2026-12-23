# Historical assignment reconciliation API

This contract supports safe edits to a rental’s vehicle assignment timeline after vehicle-specific revenue has been posted. It leaves existing journals immutable and appends any approved reclassification deltas.

## Preview

`POST /api/rentals/:identification/assignment-reconciliation/preview`

Requires manager role. The request body contains only:

```json
{ "vehicle_assignments_json": "[{\"vehicle_identification\":1,\"start_date\":\"2027-01-01\",\"end_date\":\"2027-01-05\"}]" }
```

The endpoint is read-only. It validates and normalizes both the currently saved timeline and proposed timeline, then returns:

- `rental_identification`
- `current_assignments` and `proposed_assignments`
- `by_month`: rows with `month`, `vehicle_identification`, `current_revenue_cents`, `target_revenue_cents`, and `delta_cents`
- `blockers`: strings describing anything that prevents approval. Invalid timelines, linked expenses, or a proposed change that also alters contract dates, contract amount, entity, or other rental fields block approval.
- `preview_hash`: SHA-256 digest of the rental accounting version and contract fields, current and proposed normalized assignments, and current posted revenue balances by month and vehicle.

For every affected month, the sum of all per-vehicle `delta_cents` must be exactly zero. A non-zero monthly total is a blocker because the assignment-only workflow cannot change overall rental revenue.

The hash binds the preview to the saved rental and ledger state. It must be recomputed before a decision is accepted.

## Decision

`POST /api/rentals/:identification/assignment-reconciliation/decision`

Requires manager role. Body:

```json
{
  "decision": "approve",
  "vehicle_assignments_json": "[{\"vehicle_identification\":1,\"start_date\":\"2027-01-01\",\"end_date\":\"2027-01-05\"}]",
  "preview_hash": "<hash returned by preview>",
  "idempotency_key": "<stable client-generated key>",
  "reason": "Corrected vehicle handoff date"
}
```

`decision` is `approve` or `reject`; `reason` is required and at least 8 characters. The endpoint recomputes the preview in a database transaction. A stale `preview_hash` returns HTTP 409 before any rental, journal, or audit mutation.

- `reject` records the decision and reason in the reconciliation action table and `rental_authorization_audit`. It does not change the rental or accounting ledger.
- `approve` is allowed only when the fresh preview has no blockers and every affected month’s vehicle deltas sum to zero. It updates only `rentals.vehicle_assignments_json`, inserts before/after details and the reason into `rental_authorization_audit`, and appends balanced account `4000` revenue-only reclassification entries per month. Existing journal entries and lines remain unchanged. Cash, accounts receivable (`1100`), and deferred revenue (`2100`) lines remain untouched.

## Idempotency and responses

The reconciliation action table has a unique `idempotency_key`. Replaying a matching key and identical decision payload returns the stored result without applying another correction. Reusing a key with a different rental, decision, timeline, preview hash, or reason returns HTTP 409.

Success returns `{ decision, rental, preview, journal_entry_identifications, replayed }`. Invalid input returns HTTP 400; unknown rental returns 404; insufficient role returns 403; a stale preview or conflicting idempotency key returns 409.

## Safety boundaries

- Never update or delete posted journals; approved corrections are new journal entries.
- Linked rental expenses block approval until their date-based vehicle attribution is included in a separate impact preview.
- Preview/approval cannot combine an assignment change with date, contract amount, entity, or other rental edits.
- All preview, approval, rejection, and correction tests use synthetic records in temporary databases.
