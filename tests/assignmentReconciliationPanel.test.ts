import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type { Preview } from "../src/components/pages/AssignmentReconciliationPanel";

test("assignment reconciliation panel accepts and exposes expense impact before approval", async () => {
  const preview: Preview = {
    current_assignments: [], proposed_assignments: [], blockers: [], preview_hash: "a".repeat(64),
    by_month: [],
    linked_expense_assignments: [{ expense_identification: 42, service_date: "2026-04-07", current_vehicle_identification: 1, target_vehicle_identification: 2 }],
    expense_by_month: [{ month: "2026-04", expense_identification: 42, account_code: "5000", vehicle_identification: 2,
      current_expense_cents: 0, target_expense_cents: 5000, delta_cents: 5000 }],
  };
  assert.equal(preview.linked_expense_assignments[0].service_date, "2026-04-07");
  assert.equal(preview.expense_by_month[0].account_code, "5000");
  const source = await readFile(fileURLToPath(new URL("../src/components/pages/AssignmentReconciliationPanel.tsx", import.meta.url)), "utf8");
  for (const required of ["Linked expense vehicle attribution", "Service date", "Current vehicle", "Proposed vehicle", "Monthly P&amp;L expense impact", "Booked month", "Current", "Proposed", "Change", "Preview financial changes", "Approve revenue and expense correction"])
    assert.ok(source.includes(required), `panel should show ${required}`);
  assert.match(source, /preview\.linked_expense_assignments\.map/);
  assert.match(source, /preview\.expense_by_month\.map/);
});
