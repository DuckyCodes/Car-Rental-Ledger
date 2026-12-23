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
- `linked_expense_assignments`: each linked expense with its `service_date` (`incurred_date`, falling back to `date`), current vehicle, and vehicle assigned on that service date in the proposed timeline.
- `expense_by_month`: balanced vehicle deltas for supported P&L expense accounts. Rows include the original posted journal month, expense ID, account code, vehicle ID, current and target cents, and delta cents. Expenses stay in their originally booked month even if their service date is in another month.
- `blockers`: strings describing anything that prevents approval. Unsupported capital/debt treatments, insurance/reimbursement links, expenses outside the proposed timeline, and unsupported P&L accounts block approval with a specific reason.
- `preview_hash`: SHA-256 digest of the rental accounting version and contract fields, current and proposed normalized assignments, revenue balances, linked expense records, and all posted journal lines linked to those expenses. Any new or changed linked journal line makes the preview stale.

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
- `approve` is allowed only when the fresh preview has no blockers and every affected month’s vehicle deltas sum to zero. It updates `rentals.vehicle_assignments_json` and each linked expense’s `vehicle_identification` in the same transaction, adds before/after details and the reason to the authorization and source record audit, and appends balanced account `4000` revenue and supported expense-account-only reclassification entries. Expense reclassification entries are grouped by the original booked month, expense, and expense account. Existing journal entries and lines remain unchanged. Cash, receivables, payables, assets, debt, and total P&L balances remain unchanged.

## Idempotency and responses

The reconciliation action table has a unique `idempotency_key`. Replaying a matching key and identical decision payload returns the stored result without applying another correction. Reusing a key with a different rental, decision, timeline, preview hash, or reason returns HTTP 409.

Success returns `{ decision, rental, preview, journal_entry_identifications, replayed }`. Invalid input returns HTTP 400; unknown rental returns 404; insufficient role returns 403; a stale preview or conflicting idempotency key returns 409.

## Safety boundaries

- Never update or delete posted journals; approved corrections are new journal entries.
- Linked expenses use their service date to determine vehicle attribution; only supported debit-normal P&L account balances can be reclassified. Capital/debt, insurance/reimbursement, and outside-timeline cases require a separate reconciliation.
- Preview/approval cannot combine an assignment change with date, contract amount, entity, or other rental edits.
- All preview, approval, rejection, and correction tests use synthetic records in temporary databases.
