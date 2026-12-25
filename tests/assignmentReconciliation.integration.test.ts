import test from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

async function freePort() {
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const port = (probe.address() as { port: number }).port;
  await new Promise<void>((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()));
  return port;
}

async function waitForServer(url: string, child: ChildProcess) {
  let last = "not tried";
  for (let attempt = 0; attempt < 80; attempt += 1) {
    if (child.exitCode != null) throw new Error(`Synthetic server exited with ${child.exitCode}`);
    try { const response = await fetch(`${url}/api/availability-blocks`); last = `HTTP ${response.status}`; if (response.ok) return; }
    catch (error) { last = String(error); }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Synthetic server did not become ready (${last})`);
}

test("assignment reconciliation previews, rejects stale/blocked edits, appends idempotent corrections, and preserves journals", async (t) => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "rental-ledger-reconciliation-test-"));
  const port = await freePort();
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const child = spawn(process.execPath, ["--import", "tsx", "server/index.ts"], {
    cwd: root,
    env: { ...process.env, PORT: String(port), RENTAL_LEDGER_DATA_DIR: dataDir, RENTAL_LEDGER_ROLE: "administrator" },
    stdio: "pipe",
  });
  let childOutput = "";
  child.stdout?.on("data", (chunk) => { childOutput += String(chunk); });
  child.stderr?.on("data", (chunk) => { childOutput += String(chunk); });
  const base = `http://127.0.0.1:${port}`;
  t.after(async () => {
    if (child.exitCode == null && child.signalCode == null) child.kill("SIGTERM");
    if (child.exitCode == null && child.signalCode == null) await Promise.race([once(child, "exit"), new Promise((resolve) => setTimeout(resolve, 5000))]);
    await rm(dataDir, { recursive: true, force: true });
  });
  try { await waitForServer(base, child); }
  catch (error) { throw new Error(`${String(error)}\n${childOutput}`); }
  const request = async (url: string, init?: RequestInit) => {
    const response = await fetch(`${base}${url}`, init);
    return { status: response.status, value: await response.json() as any };
  };
  const send = (url: string, method: string, body: unknown) => request(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const createdCars = await Promise.all([1, 2].map((index) => send("/api/cars", "POST", { name: `Synthetic car ${index}`, make_model: "Test" })));
  assert.ok(createdCars.every((result) => result.status === 200));
  const [car1, car2] = createdCars.map((result) => Number(result.value.identification));
  const createRental = async (name: string, start: string, end: string) => {
    const assignment = [{ vehicle_identification: car1, start_date: start, end_date: end }];
    const result = await send("/api/rentals", "POST", { rental_type: "short_term", vehicle_identification: car1, vehicle_assignments_json: JSON.stringify(assignment), renter: name,
      booking_source: "Direct", start_date: start, end_date: end, start_km: 0, end_km: 0, daily_rate: 100, direct_total_income: 1000,
      entity_identification: 1, accounting_review_status: "confirmed", contract_amount_cents: 100_000 });
    assert.equal(result.status, 200, JSON.stringify(result.value));
    return Number(result.value.identification);
  };
  const current = new Date();
  const monthStart = new Date(Date.UTC(current.getUTCFullYear(), current.getUTCMonth(), 1)).toISOString().slice(0, 10);
  const nextMonth = new Date(Date.UTC(current.getUTCFullYear(), current.getUTCMonth() + 1, 1)).toISOString().slice(0, 10);
  const monthDays = (Date.parse(`${nextMonth}T00:00:00Z`) - Date.parse(`${monthStart}T00:00:00Z`)) / 86_400_000;
  const switchDay = `${monthStart.slice(0, 8)}18`;
  const partialMonthRental = await createRental("Partial-month synthetic switch", monthStart, nextMonth);
  const partialMonthPreview = await send(`/api/rentals/${partialMonthRental}/assignment-reconciliation/preview`, "POST", {
    vehicle_assignments_json: JSON.stringify([
      { vehicle_identification: car1, start_date: monthStart, end_date: switchDay },
      { vehicle_identification: car2, start_date: switchDay, end_date: nextMonth },
    ]),
  });
  assert.equal(partialMonthPreview.status, 200, JSON.stringify(partialMonthPreview.value));
  const throughDate = String(partialMonthPreview.value.through_date);
  const elapsedDays = Math.max(0, Math.min(monthDays, (Date.parse(`${throughDate}T00:00:00Z`) - Date.parse(`${monthStart}T00:00:00Z`)) / 86_400_000 + 1));
  const expectedAccrued = Math.round(100_000 * elapsedDays / monthDays);
  const replacementElapsedDays = Math.max(0, Math.min(elapsedDays, (Date.parse(`${throughDate}T00:00:00Z`) - Date.parse(`${switchDay}T00:00:00Z`)) / 86_400_000 + 1));
  const expectedReplacementShare = elapsedDays ? Math.floor(expectedAccrued * replacementElapsedDays / elapsedDays) : 0;
  const partialRows = partialMonthPreview.value.by_month.filter((row: any) => row.month === monthStart.slice(0, 7) && row.vehicle_identification != null);
  assert.equal(partialRows.find((row: any) => row.vehicle_identification === car1)?.target_revenue_cents, expectedAccrued - expectedReplacementShare);
  assert.equal(partialRows.find((row: any) => row.vehicle_identification === car2)?.target_revenue_cents || 0, expectedReplacementShare,
    "a vehicle switch receives revenue only for its elapsed assigned service days");
  const rental1 = await createRental("First synthetic renter", "2026-01-01", "2026-01-11");
  const proposed1 = JSON.stringify([
    { vehicle_identification: car1, start_date: "2026-01-01", end_date: "2026-01-06" },
    { vehicle_identification: car2, start_date: "2026-01-06", end_date: "2026-01-11" },
  ]);
  const previewUrl = `/api/rentals/${rental1}/assignment-reconciliation/preview`;
  const decisionUrl = `/api/rentals/${rental1}/assignment-reconciliation/decision`;
  const previewResult = await send(previewUrl, "POST", { vehicle_assignments_json: proposed1 });
  assert.equal(previewResult.status, 200, JSON.stringify(previewResult.value));
  const preview = previewResult.value;
  assert.deepEqual(preview.blockers, []);
  assert.equal(preview.by_month.find((row: any) => row.vehicle_identification === car1)?.delta_cents, -50_000);
  assert.equal(preview.by_month.find((row: any) => row.vehicle_identification === car2)?.delta_cents, 50_000);

  const initialBackup = (await request("/api/backup")).value;
  const initialEntries = initialBackup.tables.journal_entries.filter((row: any) => row.source_type === "rental_recognition" && row.source_identification === rental1);
  const initialLines = initialBackup.tables.journal_lines.filter((line: any) => initialEntries.some((entry: any) => entry.identification === line.journal_entry_identification));
  const approval = { decision: "approve", vehicle_assignments_json: proposed1, preview_hash: preview.preview_hash, idempotency_key: "reconcile-rental-1", reason: "Corrected vehicle handoff date" };
  const approved = await send(decisionUrl, "POST", approval);
  assert.equal(approved.status, 200, JSON.stringify(approved.value));
  assert.equal(approved.value.replayed, false);
  assert.deepEqual(JSON.parse(approved.value.rental.vehicle_assignments_json).map(({ vehicle_identification, start_date, end_date }: any) => ({ vehicle_identification, start_date, end_date })), JSON.parse(proposed1));
  assert.ok(approved.value.journal_entry_identifications.length > 0);
  const afterApprovalBackup = (await request("/api/backup")).value;
  assert.equal(afterApprovalBackup.tables.rental_assignment_reconciliation_actions.length, 1);
  const olderV2WithoutDecisionHistory = { ...afterApprovalBackup, tables: { ...afterApprovalBackup.tables } };
  delete olderV2WithoutDecisionHistory.tables.rental_assignment_reconciliation_actions;
  const olderV2Restore = await send("/api/restore", "POST", olderV2WithoutDecisionHistory);
  assert.equal(olderV2Restore.status, 409);
  assert.equal((await request("/api/backup")).value.tables.rental_assignment_reconciliation_actions.length, 1);
  const historicalEntriesAfter = afterApprovalBackup.tables.journal_entries.filter((row: any) => initialEntries.some((initial: any) => initial.identification === row.identification));
  const historicalLinesAfter = afterApprovalBackup.tables.journal_lines.filter((line: any) => initialLines.some((initial: any) => initial.identification === line.identification));
  assert.deepEqual(historicalEntriesAfter, initialEntries);
  assert.deepEqual(historicalLinesAfter, initialLines);
  const accountCodeById = new Map(afterApprovalBackup.tables.accounts.map((account: any) => [account.identification, account.code]));
  const balanceForCode = (backup: any, code: string) => backup.tables.journal_lines.filter((line: any) => line.rental_identification === rental1 && accountCodeById.get(line.account_identification) === code)
    .reduce((sum: number, line: any) => sum + Number(line.debit_cents) - Number(line.credit_cents), 0);
  for (const code of ["1000", "1100", "2100"]) assert.equal(balanceForCode(afterApprovalBackup, code), balanceForCode(initialBackup, code), `account ${code} must remain unchanged`);
  const reconciliationEntries = afterApprovalBackup.tables.journal_entries.filter((entry: any) => entry.source_type === "rental_assignment_reconciliation" && entry.source_identification === rental1);
  assert.equal(reconciliationEntries.length, approved.value.journal_entry_identifications.length);
  const reconciliationLines = afterApprovalBackup.tables.journal_lines.filter((line: any) => reconciliationEntries.some((entry: any) => entry.identification === line.journal_entry_identification));
  assert.ok(reconciliationLines.every((line: any) => accountCodeById.get(line.account_identification) === "4000"));
  assert.equal(reconciliationLines.reduce((sum: number, line: any) => sum + Number(line.debit_cents), 0), reconciliationLines.reduce((sum: number, line: any) => sum + Number(line.credit_cents), 0));
  const revenueByVehicle = reconciliationLines.reduce((result: Map<number, number>, line: any) => result.set(Number(line.vehicle_identification), (result.get(Number(line.vehicle_identification)) || 0) + Number(line.credit_cents) - Number(line.debit_cents)), new Map<number, number>());
  assert.equal((revenueByVehicle.get(car1) || 0), -50_000);
  assert.equal((revenueByVehicle.get(car2) || 0), 50_000);

  const replay = await send(decisionUrl, "POST", approval);
  assert.equal(replay.status, 200);
  assert.equal(replay.value.replayed, true);
  assert.equal((await request("/api/backup")).value.tables.journal_entries.length, afterApprovalBackup.tables.journal_entries.length);
  const mismatchedKeyReplay = await send(decisionUrl, "POST", { ...approval, reason: "Different reason for same key" });
  assert.equal(mismatchedKeyReplay.status, 409);

  const rental2 = await createRental("Second synthetic renter", "2026-02-01", "2026-02-11");
  const proposed2 = JSON.stringify([
    { vehicle_identification: car1, start_date: "2026-02-01", end_date: "2026-02-06" },
    { vehicle_identification: car2, start_date: "2026-02-06", end_date: "2026-02-11" },
  ]);
  const rental2PreviewUrl = `/api/rentals/${rental2}/assignment-reconciliation/preview`;
  const rental2DecisionUrl = `/api/rentals/${rental2}/assignment-reconciliation/decision`;
  const beforeExpensePreview = await send(rental2PreviewUrl, "POST", { vehicle_assignments_json: proposed2 });
  assert.equal(beforeExpensePreview.status, 200);
  const linkedExpense = await send("/api/expenses", "POST", { vehicle_identification: car1, rental_identification: rental2, date: "2026-02-03", incurred_date: "2026-02-03",
    category: "Vehicle improvement", description: "Synthetic linked capital repair", amount: 50, treatment: "capital", entity_identification: 1, accounting_review_status: "confirmed" });
  assert.equal(linkedExpense.status, 200, JSON.stringify(linkedExpense.value));
  const staleDecision = await send(rental2DecisionUrl, "POST", { decision: "approve", vehicle_assignments_json: proposed2,
    preview_hash: beforeExpensePreview.value.preview_hash, idempotency_key: "stale-rental-2", reason: "Review after expense" });
  assert.equal(staleDecision.status, 409);
  const blockedPreview = await send(rental2PreviewUrl, "POST", { vehicle_assignments_json: proposed2 });
  assert.equal(blockedPreview.status, 200);
  assert.ok(blockedPreview.value.blockers.some((blocker: string) => blocker.includes("capitalizes an asset") && blocker.includes("asset subledger allocation")));
  const blockedApproval = await send(rental2DecisionUrl, "POST", { decision: "approve", vehicle_assignments_json: proposed2,
    preview_hash: blockedPreview.value.preview_hash, idempotency_key: "blocked-rental-2", reason: "Attempt blocked test" });
  assert.equal(blockedApproval.status, 409);
  const beforeRejectBackup = (await request("/api/backup")).value;
  const rejected = await send(rental2DecisionUrl, "POST", { decision: "reject", vehicle_assignments_json: proposed2,
    preview_hash: blockedPreview.value.preview_hash, idempotency_key: "reject-rental-2", reason: "Keep original assigned vehicle" });
  assert.equal(rejected.status, 200, JSON.stringify(rejected.value));
  assert.equal(rejected.value.decision, "reject");
  assert.deepEqual(JSON.parse(rejected.value.rental.vehicle_assignments_json).map(({ vehicle_identification, start_date, end_date }: any) => ({ vehicle_identification, start_date, end_date })), [{ vehicle_identification: car1, start_date: "2026-02-01", end_date: "2026-02-11" }]);
  const afterRejectBackup = (await request("/api/backup")).value;
  assert.equal(afterRejectBackup.tables.journal_entries.filter((row: any) => row.source_identification === rental2).length,
    beforeRejectBackup.tables.journal_entries.filter((row: any) => row.source_identification === rental2).length);

  const invalidTimeline = await send(rental2PreviewUrl, "POST", { vehicle_assignments_json: "not-json" });
  assert.equal(invalidTimeline.status, 200);
  assert.ok(invalidTimeline.value.blockers.some((blocker: string) => blocker.includes("invalid")));
});
