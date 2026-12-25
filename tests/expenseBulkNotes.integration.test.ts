import test from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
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

async function startServer(t: import("node:test").TestContext, role: string) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "rental-ledger-expense-notes-test-"));
  const port = await freePort();
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const child = spawn(process.execPath, ["--import", "tsx", "server/index.ts"], {
    cwd: root,
    env: { ...process.env, PORT: String(port), RENTAL_LEDGER_DATA_DIR: dataDir, RENTAL_LEDGER_ROLE: role },
    stdio: "pipe",
  });
  let output = "";
  child.stdout?.on("data", (chunk) => { output += String(chunk); });
  child.stderr?.on("data", (chunk) => { output += String(chunk); });
  const base = `http://127.0.0.1:${port}`;
  t.after(async () => {
    if (child.exitCode == null && child.signalCode == null) child.kill("SIGTERM");
    if (child.exitCode == null && child.signalCode == null) await Promise.race([once(child, "exit"), new Promise((resolve) => setTimeout(resolve, 5000))]);
    await rm(dataDir, { recursive: true, force: true });
  });
  let ready = false;
  let lastError = "No response";
  for (let attempt = 0; attempt < 80; attempt += 1) {
    if (child.exitCode != null) throw new Error(`Synthetic server exited early: ${output}`);
    try {
      const response = await fetch(`${base}/api/availability-blocks`);
      if (response.ok) { ready = true; break; }
      lastError = `HTTP ${response.status}`;
    } catch (error) { lastError = String(error); }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.equal(ready, true, `Synthetic server did not start (${lastError})\n${output}`);
  return { base, child, dataDir };
}

test("manager-only bulk expense note appends do not alter posted accounting history", async (t) => {
  const { base, dataDir } = await startServer(t, "manager");
  const request = async (url: string, init?: RequestInit) => {
    const response = await fetch(`${base}${url}`, init);
    return { status: response.status, value: await response.json() as any };
  };
  const send = (url: string, method: string, body?: unknown) => request(url, {
    method,
    ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });
  const car = await send("/api/cars", "POST", { name: "Synthetic bulk-note car", make_model: "Test vehicle", year: 2026 });
  assert.equal(car.status, 200, JSON.stringify(car.value));
  const expense = await send("/api/expenses", "POST", {
    vehicle_identification: Number(car.value.identification), date: "2026-04-03", category: "Maintenance",
    description: "Synthetic note integration expense", amount: 50, treatment: "operating", entity_identification: 1,
    accounting_review_status: "confirmed", notes: "Original note",
  });
  assert.equal(expense.status, 200, JSON.stringify(expense.value));
  const expenseId = Number(expense.value.identification);
  const payment = await send(`/api/expenses/${expenseId}/payments`, "POST", {
    amount_cents: 1_000, transaction_date: "2026-04-04", payment_method: "Synthetic test",
    idempotency_key: "synthetic-bulk-note-payment", funding_source: "business_account",
  });
  assert.equal(payment.status, 200, JSON.stringify(payment.value));
  const db = new Database(path.join(dataDir, "rental-ledger.sqlite"), { readonly: true, fileMustExist: true });
  try {
    const beforeExpense = db.prepare("SELECT amount,date,category,treatment,accounting_version,notes FROM expenses WHERE identification=?").get(expenseId);
    const beforePayments = db.prepare("SELECT * FROM expense_payments WHERE expense_identification=? ORDER BY identification").all(expenseId);
    assert.equal(beforePayments.length, 1, "synthetic posted payment fixture must exist");
    const beforeJournals = db.prepare("SELECT * FROM journal_entries WHERE source_type='expense' AND source_identification=? ORDER BY identification").all(expenseId);
    const beforeLines = db.prepare("SELECT jl.* FROM journal_lines jl JOIN journal_entries je ON je.identification=jl.journal_entry_identification WHERE je.source_type='expense' AND je.source_identification=? ORDER BY jl.identification").all(expenseId);

    const first = await send(`/api/expenses/${expenseId}/notes`, "PATCH", { note: "  Receipt verified  " });
    assert.equal(first.status, 200, JSON.stringify(first.value));
    assert.equal(first.value.notes, "Original note\nReceipt verified");
    const second = await send(`/api/expenses/${expenseId}/notes`, "PATCH", { note: "Supplier warranty filed" });
    assert.equal(second.status, 200, JSON.stringify(second.value));

    const afterExpense = db.prepare("SELECT amount,date,category,treatment,accounting_version,notes FROM expenses WHERE identification=?").get(expenseId);
    assert.deepEqual(afterExpense, { ...beforeExpense as object, notes: "Original note\nReceipt verified\nSupplier warranty filed" });
    assert.deepEqual(db.prepare("SELECT * FROM expense_payments WHERE expense_identification=? ORDER BY identification").all(expenseId), beforePayments);
    assert.deepEqual(db.prepare("SELECT * FROM journal_entries WHERE source_type='expense' AND source_identification=? ORDER BY identification").all(expenseId), beforeJournals);
    assert.deepEqual(db.prepare("SELECT jl.* FROM journal_lines jl JOIN journal_entries je ON je.identification=jl.journal_entry_identification WHERE je.source_type='expense' AND je.source_identification=? ORDER BY jl.identification").all(expenseId), beforeLines);
    const audit = db.prepare("SELECT action,previous_payload,new_payload FROM source_record_audit WHERE source_type='expenses' AND source_identification=? ORDER BY identification").all(expenseId) as any[];
    assert.deepEqual(audit.slice(-2).map((row) => row.action), ["updated", "updated"]);
    assert.equal(JSON.parse(audit[audit.length - 2].previous_payload).notes, "Original note");
    assert.equal(JSON.parse(audit[audit.length - 1].new_payload).notes, "Original note\nReceipt verified\nSupplier warranty filed");
    const invalid = await send(`/api/expenses/${expenseId}/notes`, "PATCH", { note: "  " });
    assert.equal(invalid.status, 400);
    const tooLong = await send(`/api/expenses/${expenseId}/notes`, "PATCH", { note: "x".repeat(501) });
    assert.equal(tooLong.status, 400);
  } finally {
    db.close();
  }
});

test("expense API rejects a finance-principal category paired with operating treatment", async (t) => {
  const { base } = await startServer(t, "manager");
  const vehicleResponse = await fetch(`${base}/api/cars`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Synthetic expense validation car", make_model: "Test vehicle", year: 2026 }),
  });
  assert.equal(vehicleResponse.status, 200);
  const vehicle = await vehicleResponse.json() as { identification: number };
  const response = await fetch(`${base}/api/expenses`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      vehicle_identification: vehicle.identification,
      date: "2026-12-20",
      category: "Finance payment — principal",
      description: "Synthetic mismatch validation",
      amount: 78.05,
      treatment: "operating",
      entity_identification: 1,
    }),
  });
  const result = await response.json() as { error?: string };
  assert.equal(response.status, 400);
  assert.match(String(result.error), /conflicts with accounting treatment/);
});

test("read-only server role cannot append expense notes", async (t) => {
  const { base } = await startServer(t, "read-only");
  const response = await fetch(`${base}/api/expenses/1/notes`, {
    method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ note: "Should be denied" }),
  });
  assert.equal(response.status, 403);
});
