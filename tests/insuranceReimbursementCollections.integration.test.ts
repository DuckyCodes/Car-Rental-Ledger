import assert from "node:assert/strict";
import test from "node:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import Database from "better-sqlite3";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

async function freePort() {
  const server = createServer(); server.listen(0, "127.0.0.1"); await once(server, "listening");
  const port = (server.address() as { port: number }).port;
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); return port;
}

async function startServer(dataDir: string) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."); const port = await freePort();
  const child = spawn(process.execPath, ["--import", "tsx", "server/index.ts"], { cwd: root, env: { ...process.env, PORT: String(port), RENTAL_LEDGER_DATA_DIR: dataDir, RENTAL_LEDGER_ROLE: "manager" }, stdio: "pipe" });
  let output = ""; child.stdout?.on("data", chunk => output += String(chunk)); child.stderr?.on("data", chunk => output += String(chunk));
  const base = `http://127.0.0.1:${port}`;
  for (let attempt = 0; attempt < 80; attempt++) {
    if (child.exitCode != null) throw new Error(`Synthetic server exited early: ${output}`);
    try { if ((await fetch(`${base}/api/customer-collections`)).ok) return { base, child }; } catch {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  child.kill("SIGTERM"); throw new Error(`Synthetic server did not start\n${output}`);
}

test("insurance reimbursement collection and bank matching endpoints stay separate and non-posting", async t => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "rental-ledger-insurance-collection-"));
  const { base, child } = await startServer(dataDir);
  t.after(async () => {
    if (child.exitCode == null && child.signalCode == null) child.kill("SIGTERM");
    if (child.exitCode == null && child.signalCode == null) await Promise.race([once(child, "close"), new Promise(resolve => setTimeout(resolve, 5000))]);
    await new Promise(resolve => setTimeout(resolve, 250)); await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  });
  const post = async (url: string, body: unknown) => {
    const response = await fetch(`${base}${url}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return { status: response.status, value: await response.json() as any };
  };
  const car = await post("/api/cars", { name: "Synthetic insurance vehicle" }); assert.equal(car.status, 200, JSON.stringify(car.value));
  const rental = await post("/api/rentals", { vehicle_identification: car.value.identification, renter: "Synthetic insurance customer", start_date: "2027-01-01", end_date: "2027-01-31", accounting_review_status: "confirmed" });
  assert.equal(rental.status, 200, JSON.stringify(rental.value));
  const db = new Database(path.join(dataDir, "rental-ledger.sqlite")); db.pragma("foreign_keys = ON");
  let insuranceId: number;
  try {
    insuranceId = Number(db.prepare(`INSERT INTO insurance_records(vehicle_identification,rental_identification,period_start,period_end,coverage_start,coverage_end,amount_cents,responsibility,actual_payer,payment_status,reimbursement_expected_cents)
      VALUES(?,?, '2027-01-01','2027-01-31','2027-01-01','2027-01-31',60000,'renter','Renter directly to insurer','direct',53703)`).run(car.value.identification, rental.value.identification).lastInsertRowid);
  } finally { db.close(); }
  const confirm = await post(`/api/insurance-records/${insuranceId}/reimbursement-obligation/confirm`, { amount_cents: 53703, idempotency_key: "synthetic-api-owner-confirmation", reason: "Synthetic owner-confirmed obligation" });
  assert.equal(confirm.status, 201, JSON.stringify(confirm.value));
  const obligationId = confirm.value.obligation.identification;
  const forecast = await fetch(`${base}/api/dashboard/cash-transactions`); assert.equal(forecast.status, 200);
  const forecastData = await forecast.json() as any;
  assert.deepEqual(forecastData.ownerConfirmedInsuranceReimbursementCollections, [{ identification: obligationId, insurance_identification: insuranceId, rental_identification: rental.value.identification, vehicle_identification: car.value.identification, amount_cents: 53703, paid_amount_cents: 0, remaining_amount_cents: 53703 }]);
  const partial = await post(`/api/insurance-reimbursement-obligations/${obligationId}/receipts`, { amount_cents: 20000, idempotency_key: "synthetic-api-partial", notes: "No payment date or method stated" });
  assert.equal(partial.status, 201, JSON.stringify(partial.value)); assert.equal(partial.value.obligation.remaining_amount_cents, 33703);
  const partialForecastResponse = await fetch(`${base}/api/dashboard/cash-transactions`);
  const partialForecast = await partialForecastResponse.json() as any;
  assert.equal(partialForecast.ownerConfirmedInsuranceReimbursementCollections[0].paid_amount_cents, 20000);
  assert.equal(partialForecast.ownerConfirmedInsuranceReimbursementCollections[0].remaining_amount_cents, 33703);
  const sync = await post("/api/customer-collections/sync", {}); assert.equal(sync.status, 200, JSON.stringify(sync.value));
  assert.ok(sync.value.collection_items.some((item: any) => item.source_type === "insurance_reimbursement" && item.source_identification === obligationId && item.remaining_amount_cents === 33703));
  assert.ok(sync.value.bank_reconciliation_items.some((item: any) => item.source_type === "bank_reconciliation" && item.source_identification === partial.value.confirmation.identification && item.confirmed_amount_cents === 20000));
  assert.equal(sync.value.collection_items.some((item: any) => item.renter === "Synthetic insurance customer" && item.source_type === "classification_review"), false);
  const full = await post(`/api/insurance-reimbursement-obligations/${obligationId}/receipts`, { amount_cents: 33703, idempotency_key: "synthetic-api-final" });
  assert.equal(full.status, 201, JSON.stringify(full.value)); assert.equal(full.value.obligation.remaining_amount_cents, 0);
  const resolved = await post("/api/customer-collections/sync", {}); assert.equal(resolved.status, 200);
  assert.equal(resolved.value.collection_items.some((item: any) => item.source_type === "insurance_reimbursement"), false);
  assert.equal(resolved.value.bank_reconciliation_items.filter((item: any) => item.source_type === "bank_reconciliation" && item.insurance_identification === insuranceId).length, 2);
  const voided = await post(`/api/insurance-reimbursement-obligations/${obligationId}/receipt-confirmations/${partial.value.confirmation.identification}/void`, { idempotency_key: "synthetic-api-receipt-void", reason: "Synthetic owner corrected this confirmed amount" });
  assert.equal(voided.status, 200, JSON.stringify(voided.value)); assert.equal(voided.value.confirmation.status, "voided"); assert.equal(voided.value.obligation.remaining_amount_cents, 20000);
  const afterVoid = await post("/api/customer-collections/sync", {}); assert.equal(afterVoid.status, 200);
  assert.ok(afterVoid.value.collection_items.some((item: any) => item.source_type === "insurance_reimbursement" && item.remaining_amount_cents === 20000));
  assert.equal(afterVoid.value.bank_reconciliation_items.filter((item: any) => item.insurance_identification === insuranceId).length, 1);
  const readonly = new Database(path.join(dataDir, "rental-ledger.sqlite"), { readonly: true, fileMustExist: true });
  try {
    assert.equal((readonly.prepare("SELECT COUNT(*) n FROM journal_entries").get() as any).n, 0);
    assert.equal((readonly.prepare("SELECT COUNT(*) n FROM insurance_reimbursements").get() as any).n, 0);
    const policy = readonly.prepare("SELECT responsibility,actual_payer,payment_status FROM insurance_records WHERE identification=?").get(insuranceId) as any;
    assert.deepEqual(policy, { responsibility: "renter", actual_payer: "Renter directly to insurer", payment_status: "direct" });
    assert.equal(readonly.pragma("integrity_check")[0].integrity_check, "ok"); assert.deepEqual(readonly.pragma("foreign_key_check"), []);
  } finally { readonly.close(); }
});
