import test from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { spawn } from "node:child_process";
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
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "rental-ledger-vehicle-notes-test-"));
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
  return { base, dataDir };
}

test("manager vehicle notes quick edit changes only notes and preserves linked history", async (t) => {
  const { base, dataDir } = await startServer(t, "manager");
  const request = async (url: string, init?: RequestInit) => {
    const response = await fetch(`${base}${url}`, init);
    return { status: response.status, value: await response.json() as any };
  };
  const send = (url: string, method: string, body?: unknown) => request(url, {
    method,
    ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });
  const car = await send("/api/cars", "POST", {
    name: "Synthetic notes car", make_model: "Test vehicle", year: 2026,
    purchase_date: "2026-01-02", purchase_price: 18000, current_value: 16500, odometer_km: 78200,
    depreciation_model: "mileage", depreciation_per_km: 0.17,
    loan_original_amount: 12000, loan_current_balance: 7600, loan_annual_interest_rate: 0.079,
    owner_entity_identification: 1, operating_entity_identification: 1,
    notes: "Original vehicle note", accounting_review_status: "confirmed",
  });
  assert.equal(car.status, 200, JSON.stringify(car.value));
  const vehicleId = Number(car.value.identification);
  const expense = await send("/api/expenses", "POST", {
    vehicle_identification: vehicleId, date: "2026-04-03", category: "Maintenance",
    description: "Synthetic linked maintenance expense", amount: 50, treatment: "operating", entity_identification: 1,
    accounting_review_status: "confirmed", notes: "Expense record remains unchanged",
  });
  assert.equal(expense.status, 200, JSON.stringify(expense.value));
  const expenseId = Number(expense.value.identification);
  const payment = await send(`/api/expenses/${expenseId}/payments`, "POST", {
    amount_cents: 1_000, transaction_date: "2026-04-04", payment_method: "Synthetic test",
    idempotency_key: "synthetic-vehicle-note-payment", funding_source: "business_account",
  });
  assert.equal(payment.status, 200, JSON.stringify(payment.value));
  const valuation = await send("/api/valuations", "POST", {
    vehicle_identification: vehicleId, date: "2026-04-05", odometer_km: 78200,
    market_value: 16500, notes: "Synthetic valuation record",
  });
  assert.equal(valuation.status, 200, JSON.stringify(valuation.value));

  const db = new Database(path.join(dataDir, "rental-ledger.sqlite"), { readonly: true, fileMustExist: true });
  try {
    const beforeFinancial = db.prepare("SELECT name,make_model,year,purchase_date,purchase_price,current_value,odometer_km,depreciation_model,depreciation_per_km,loan_original_amount,loan_current_balance,loan_annual_interest_rate,owner_entity_identification,operating_entity_identification FROM cars WHERE identification=?").get(vehicleId);
    const beforeExpense = db.prepare("SELECT * FROM expenses WHERE vehicle_identification=? ORDER BY identification").all(vehicleId);
    const beforeValuation = db.prepare("SELECT * FROM valuations WHERE vehicle_identification=? ORDER BY identification").all(vehicleId);
    const beforePayments = db.prepare("SELECT * FROM expense_payments WHERE expense_identification=? ORDER BY identification").all(expenseId);
    assert.equal(beforePayments.length, 1, "a synthetic linked payment must exist for history preservation");
    const beforeJournals = db.prepare("SELECT * FROM journal_entries WHERE source_type='expense' AND source_identification=? ORDER BY identification").all(expenseId);
    const beforeLines = db.prepare("SELECT jl.* FROM journal_lines jl JOIN journal_entries je ON je.identification=jl.journal_entry_identification WHERE je.source_type='expense' AND je.source_identification=? ORDER BY jl.identification").all(expenseId);

    const saved = await send(`/api/cars/${vehicleId}/notes`, "PATCH", { notes: "  Service history and spare key at shop  ", expected_notes: "Original vehicle note" });
    assert.equal(saved.status, 200, JSON.stringify(saved.value));
    assert.equal(saved.value.notes, "Service history and spare key at shop");
    const auditCountBeforeStale = (db.prepare("SELECT COUNT(*) AS count FROM source_record_audit WHERE source_type='cars' AND source_identification=?").get(vehicleId) as any).count;
    const stale = await send(`/api/cars/${vehicleId}/notes`, "PATCH", { notes: "Stale overwrite", expected_notes: "Original vehicle note" });
    assert.equal(stale.status, 409);
    assert.equal(db.prepare("SELECT notes FROM cars WHERE identification=?").get(vehicleId)?.notes, "Service history and spare key at shop");
    assert.equal((db.prepare("SELECT COUNT(*) AS count FROM source_record_audit WHERE source_type='cars' AND source_identification=?").get(vehicleId) as any).count, auditCountBeforeStale);
    const cleared = await send(`/api/cars/${vehicleId}/notes`, "PATCH", { notes: "   ", expected_notes: "Service history and spare key at shop" });
    assert.equal(cleared.status, 200, JSON.stringify(cleared.value));
    assert.equal(cleared.value.notes, "");

    const afterVehicle = db.prepare("SELECT name,make_model,year,purchase_date,purchase_price,current_value,odometer_km,depreciation_model,depreciation_per_km,loan_original_amount,loan_current_balance,loan_annual_interest_rate,owner_entity_identification,operating_entity_identification,notes FROM cars WHERE identification=?").get(vehicleId);
    assert.deepEqual(afterVehicle, { ...beforeFinancial as object, notes: "" });
    assert.deepEqual(db.prepare("SELECT * FROM expenses WHERE vehicle_identification=? ORDER BY identification").all(vehicleId), beforeExpense);
    assert.deepEqual(db.prepare("SELECT * FROM valuations WHERE vehicle_identification=? ORDER BY identification").all(vehicleId), beforeValuation);
    assert.deepEqual(db.prepare("SELECT * FROM expense_payments WHERE expense_identification=? ORDER BY identification").all(expenseId), beforePayments);
    assert.deepEqual(db.prepare("SELECT * FROM journal_entries WHERE source_type='expense' AND source_identification=? ORDER BY identification").all(expenseId), beforeJournals);
    assert.deepEqual(db.prepare("SELECT jl.* FROM journal_lines jl JOIN journal_entries je ON je.identification=jl.journal_entry_identification WHERE je.source_type='expense' AND je.source_identification=? ORDER BY jl.identification").all(expenseId), beforeLines);
    const audit = db.prepare("SELECT source_type,action,previous_payload,new_payload FROM source_record_audit WHERE source_type='cars' AND source_identification=? ORDER BY identification").all(vehicleId) as any[];
    assert.deepEqual(audit.slice(-2).map((row) => row.action), ["updated", "updated"]);
    assert.deepEqual(JSON.parse(audit[audit.length - 2].previous_payload), { notes: "Original vehicle note" });
    assert.deepEqual(JSON.parse(audit[audit.length - 2].new_payload), { notes: "Service history and spare key at shop" });
    assert.deepEqual(JSON.parse(audit[audit.length - 1].previous_payload), { notes: "Service history and spare key at shop" });
    assert.deepEqual(JSON.parse(audit[audit.length - 1].new_payload), { notes: "" });

    assert.equal((await send(`/api/cars/${vehicleId}/notes`, "PATCH", { notes: "x".repeat(2001), expected_notes: "" })).status, 400);
    assert.equal((await send(`/api/cars/${vehicleId}/notes`, "PATCH", { notes: 123, expected_notes: "" })).status, 400);
    assert.equal((await send("/api/cars/invalid/notes", "PATCH", { notes: "x", expected_notes: "" })).status, 400);
    assert.equal((await send("/api/cars/999999/notes", "PATCH", { notes: "x", expected_notes: "" })).status, 404);
  } finally {
    db.close();
  }
});

test("read-only server role cannot edit vehicle notes", async (t) => {
  const { base } = await startServer(t, "read-only");
  const response = await fetch(`${base}/api/cars/1/notes`, {
    method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ notes: "Should be denied", expected_notes: "" }),
  });
  assert.equal(response.status, 403);
});
