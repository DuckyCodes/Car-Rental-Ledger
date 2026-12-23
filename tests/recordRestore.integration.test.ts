import test from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { archiveExpenseBatch } from "../src/expenseBulkArchive";

async function freePort() {
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const port = (probe.address() as { port: number }).port;
  await new Promise<void>((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()));
  return port;
}

async function startServer(role: string, dataDir: string) {
  const port = await freePort();
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const child = spawn(process.execPath, ["--import", "tsx", "server/index.ts"], {
    cwd: root,
    env: { ...process.env, PORT: String(port), RENTAL_LEDGER_DATA_DIR: dataDir, RENTAL_LEDGER_ROLE: role },
    stdio: "pipe",
  });
  let childOutput = "";
  child.stdout?.on("data", (chunk) => { childOutput += String(chunk); });
  child.stderr?.on("data", (chunk) => { childOutput += String(chunk); });
  const base = `http://127.0.0.1:${port}`;
  for (let attempt = 0; attempt < 80; attempt += 1) {
    if (child.exitCode != null) throw new Error(`Synthetic server exited with ${child.exitCode}\n${childOutput}`);
    try {
      if ((await fetch(`${base}/api/availability-blocks`)).ok) return { child, base };
    } catch { /* Wait for local synthetic server startup. */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  await stopServer(child);
  throw new Error(`Synthetic server did not become ready\n${childOutput}`);
}

async function stopServer(child: ChildProcess) {
  if (child.exitCode == null && child.signalCode == null) child.kill("SIGTERM");
  if (child.exitCode == null && child.signalCode == null) await Promise.race([once(child, "exit"), new Promise((resolve) => setTimeout(resolve, 5000))]);
}

test("expense and valuation restores are manager-only, retain accounting history, and do not revive payments", async (t) => {
  const managerData = await mkdtemp(path.join(os.tmpdir(), "rental-ledger-record-restore-"));
  const staffData = await mkdtemp(path.join(os.tmpdir(), "rental-ledger-record-restore-staff-"));
  const cleanups: (() => Promise<void>)[] = [
    async () => { await rm(managerData, { recursive: true, force: true }); },
    async () => { await rm(staffData, { recursive: true, force: true }); },
  ];
  t.after(async () => { for (const cleanup of cleanups) await cleanup(); });

  const staff = await startServer("staff", staffData);
  cleanups.unshift(() => stopServer(staff.child));
  for (const pathName of ["expenses", "valuations"]) {
    assert.equal((await fetch(`${staff.base}/api/${pathName}/recently-deleted`)).status, 403);
    assert.equal((await fetch(`${staff.base}/api/${pathName}/1/restore`, { method: "POST" })).status, 403);
  }
  await stopServer(staff.child);

  const manager = await startServer("administrator", managerData);
  cleanups.unshift(() => stopServer(manager.child));
  const request = async (url: string, init?: RequestInit) => {
    const response = await fetch(`${manager.base}${url}`, init);
    return { status: response.status, value: await response.json() as any };
  };
  const send = (url: string, method: string, body?: unknown) => request(url, {
    method,
    ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });

  const car = await send("/api/cars", "POST", { name: "Synthetic record restore car", make_model: "Test vehicle", year: 2026 });
  assert.equal(car.status, 200, JSON.stringify(car.value));
  const vehicleId = Number(car.value.identification);
  const expense = await send("/api/expenses", "POST", { vehicle_identification: vehicleId, date: "2026-04-03", category: "Maintenance",
    description: "Synthetic restoration repair", amount: 50, treatment: "operating", entity_identification: 1, accounting_review_status: "confirmed" });
  assert.equal(expense.status, 200, JSON.stringify(expense.value));
  const expenseId = Number(expense.value.identification);
  const payment = await send(`/api/expenses/${expenseId}/payments`, "POST", { amount_cents: 1000, transaction_date: "2026-04-04",
    payment_method: "Synthetic test", idempotency_key: "synthetic-record-restore-payment", funding_source: "business_account" });
  assert.equal(payment.status, 200, JSON.stringify(payment.value));
  const paymentId = Number(payment.value.payment.identification);
  const secondExpense = await send("/api/expenses", "POST", { vehicle_identification: vehicleId, date: "2026-04-02", category: "Cleaning",
    description: "Synthetic second bulk archive expense", amount: 25, treatment: "operating", entity_identification: 1, accounting_review_status: "confirmed" });
  assert.equal(secondExpense.status, 200, JSON.stringify(secondExpense.value));
  const secondExpenseId = Number(secondExpense.value.identification);
  const valuation = await send("/api/valuations", "POST", { vehicle_identification: vehicleId, date: "2026-04-05", odometer_km: 1000, market_value: 20000, notes: "Synthetic valuation" });
  assert.equal(valuation.status, 200, JSON.stringify(valuation.value));
  const valuationId = Number(valuation.value.identification);
  const journalHistoryBeforeArchive = (await request("/api/backup")).value.tables.journal_entries;
  const journalLinesBeforeArchive = (await request("/api/backup")).value.tables.journal_lines;

  const batchArchive = await archiveExpenseBatch([expenseId, secondExpenseId, expenseId], async (identification) => {
    const response = await send(`/api/expenses/${identification}`, "DELETE");
    if (response.status !== 200) throw new Error(response.value.error || `HTTP ${response.status}`);
  });
  assert.deepEqual(batchArchive.archived, [expenseId, secondExpenseId]);
  assert.deepEqual(batchArchive.failed, []);
  assert.equal((await send(`/api/valuations/${valuationId}`, "DELETE")).status, 200);
  assert.equal((await request("/api/expenses")).value.some((row: any) => row.identification === expenseId), false);
  assert.equal((await request("/api/expenses")).value.some((row: any) => row.identification === secondExpenseId), false);
  assert.equal((await request("/api/valuations")).value.some((row: any) => row.identification === valuationId), false);
  assert.deepEqual(new Set((await request("/api/expenses/recently-deleted")).value.map((row: any) => row.identification)), new Set([expenseId, secondExpenseId]));
  assert.equal((await request("/api/valuations/recently-deleted")).value[0].identification, valuationId);
  const archivedBackup = (await request("/api/backup")).value;
  const archivedJournalEntries = archivedBackup.tables.journal_entries;
  const archivedJournalLines = archivedBackup.tables.journal_lines;
  for (const original of journalHistoryBeforeArchive) {
    assert.deepEqual(archivedJournalEntries.find((row: any) => row.identification === original.identification), original, "bulk archive keeps the original posted journal entry");
  }
  for (const original of journalLinesBeforeArchive) {
    assert.deepEqual(archivedJournalLines.find((row: any) => row.identification === original.identification), original, "bulk archive keeps the original posted journal line");
  }
  assert.ok(archivedJournalEntries.length > journalHistoryBeforeArchive.length, "archive adds reversal entries rather than deleting posted history");
  assert.equal(archivedBackup.tables.expense_payments.find((row: any) => row.identification === paymentId).status, "void");

  const restoredExpense = await send(`/api/expenses/${expenseId}/restore`, "POST");
  assert.equal(restoredExpense.status, 200, JSON.stringify(restoredExpense.value));
  assert.equal(restoredExpense.value.expense.deleted_at, null);
  assert.equal(restoredExpense.value.expense.accounting_review_status, "unassigned");
  assert.equal(restoredExpense.value.voided_payment_count, 1);
  assert.equal(restoredExpense.value.accounting_review_required, true);
  assert.equal(restoredExpense.value.journal_history_changed, false);
  assert.equal((await request("/api/expenses")).value.some((row: any) => row.identification === expenseId), true);
  const restoredSecondExpense = await send(`/api/expenses/${secondExpenseId}/restore`, "POST");
  assert.equal(restoredSecondExpense.status, 200, JSON.stringify(restoredSecondExpense.value));
  assert.equal(restoredSecondExpense.value.journal_history_changed, false);
  assert.equal((await request("/api/expenses")).value.some((row: any) => row.identification === secondExpenseId), true);

  const restoredValuation = await send(`/api/valuations/${valuationId}/restore`, "POST");
  assert.equal(restoredValuation.status, 200, JSON.stringify(restoredValuation.value));
  assert.equal(restoredValuation.value.valuation.deleted_at, null);
  assert.equal(restoredValuation.value.linked_records_changed, false);
  assert.equal((await request("/api/valuations")).value.some((row: any) => row.identification === valuationId), true);

  const afterRestore = (await request("/api/backup")).value;
  assert.equal(afterRestore.tables.expense_payments.find((row: any) => row.identification === paymentId).status, "void");
  assert.deepEqual(afterRestore.tables.journal_entries, archivedJournalEntries);
  assert.deepEqual(afterRestore.tables.journal_lines, archivedJournalLines);
  assert.ok(afterRestore.tables.accounting_review_flags.some((row: any) => row.source_type === "expense" && row.source_identification === expenseId && row.status === "open" && row.reason.includes("restored")));
  assert.ok(afterRestore.tables.accounting_review_flags.some((row: any) => row.source_type === "expense" && row.source_identification === secondExpenseId && row.status === "open" && row.reason.includes("restored")));
  assert.ok(afterRestore.tables.source_record_audit.some((row: any) => row.source_type === "expenses" && row.source_identification === expenseId && row.reason.includes("restored")));
  assert.ok(afterRestore.tables.source_record_audit.some((row: any) => row.source_type === "expenses" && row.source_identification === secondExpenseId && row.reason.includes("restored")));
  assert.ok(afterRestore.tables.source_record_audit.some((row: any) => row.source_type === "valuations" && row.source_identification === valuationId && row.reason.includes("restored")));
  assert.equal((await send(`/api/expenses/${expenseId}/restore`, "POST")).status, 404);
  assert.equal((await send(`/api/valuations/${valuationId}/restore`, "POST")).status, 404);
  assert.equal((await send("/api/expenses/nope/restore", "POST")).status, 400);
  assert.equal((await send("/api/valuations/nope/restore", "POST")).status, 400);
});
