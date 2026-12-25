import assert from "node:assert/strict";
import test from "node:test";
import Database from "better-sqlite3";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { installAccountingSchema } from "../server/accounting";

async function freePort() {
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const port = (probe.address() as { port: number }).port;
  await new Promise<void>((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()));
  return port;
}

async function waitForServer(base: string, child: ChildProcess) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (child.exitCode != null) throw new Error(`Synthetic server exited early with ${child.exitCode}`);
    try {
      const response = await fetch(`${base}/api/health`);
      if (response.ok && (await response.json()).service === "rental-ledger-api") return;
    } catch { /* The synthetic server is still starting. */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Synthetic server did not become ready.");
}

test("v1 database missing switch terms upgrades, exports valid JSON, restores, and returns JSON on export failure", async (t) => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "rental-ledger-backup-migration-"));
  const databasePath = path.join(dataDir, "rental-ledger.sqlite");
  const port = await freePort();
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

  const legacy = new Database(databasePath);
  legacy.exec(`
    CREATE TABLE cars (identification INTEGER PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE rentals (identification INTEGER PRIMARY KEY, vehicle_identification INTEGER NOT NULL, renter TEXT NOT NULL, start_date TEXT NOT NULL, end_date TEXT NOT NULL);
    CREATE TABLE expenses (identification INTEGER PRIMARY KEY, amount REAL NOT NULL);
    CREATE TABLE valuations (identification INTEGER PRIMARY KEY, market_value REAL NOT NULL);
    INSERT INTO cars VALUES (31,'Synthetic preserved vehicle');
    INSERT INTO rentals VALUES (41,31,'Synthetic preserved renter','2026-12-01','2026-12-03');
  `);
  installAccountingSchema(legacy);
  legacy.exec("DROP TABLE rental_switch_price_terms; DELETE FROM schema_migrations WHERE version=103");
  legacy.close();

  const child = spawn(process.execPath, ["--import", "tsx", "server/index.ts"], {
    cwd: root,
    env: { ...process.env, PORT: String(port), RENTAL_LEDGER_DATA_DIR: dataDir, RENTAL_LEDGER_DB_PATH: databasePath, RENTAL_LEDGER_ROLE: "manager" },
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

  const response = await fetch(`${base}/api/backup`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") || "", /^application\/json\b/i);
  assert.match(response.headers.get("content-disposition") || "", /rental-ledger-backup\.json/);
  const backupText = await response.text();
  const backup = JSON.parse(backupText);
  assert.equal(backup.version, 2);
  assert.ok(Array.isArray(backup.tables.rental_schedule_reconciliations));
  assert.ok(Array.isArray(backup.tables.rental_receipt_split_actions));
  assert.ok(Array.isArray(backup.tables.rental_assignment_balance_reconciliation_actions));
  assert.ok(Array.isArray(backup.tables.rental_revenue_allocation_actions));
  assert.ok(Array.isArray(backup.tables.confirmed_receipt_clearings));
  assert.equal(backup.tables.rental_switch_price_terms.length, 0);
  assert.equal(backup.tables.cars.find((car: any) => car.identification === 31)?.name, "Synthetic preserved vehicle");
  assert.equal(backup.tables.rentals.find((rental: any) => rental.identification === 41)?.renter, "Synthetic preserved renter");

  const integrity = new Database(databasePath, { readonly: true });
  assert.equal((integrity.pragma("integrity_check") as Array<{ integrity_check: string }>)[0].integrity_check, "ok");
  assert.equal((integrity.prepare("SELECT COUNT(*) AS count FROM schema_migrations WHERE version=103").get() as any).count, 1);
  integrity.close();

  const legacyV2Backup={...backup,tables:{...backup.tables}};
  delete legacyV2Backup.tables.rental_payment_reconciliations;
  delete legacyV2Backup.tables.rental_schedule_reconciliations;
  delete legacyV2Backup.tables.rental_receipt_split_actions;
  delete legacyV2Backup.tables.rental_assignment_balance_reconciliation_actions;
  delete legacyV2Backup.tables.rental_revenue_allocation_actions;
  const restoredResponse = await fetch(`${base}/api/restore`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(legacyV2Backup),
  });
  const restored = await restoredResponse.json();
  assert.equal(restoredResponse.status, 200, JSON.stringify(restored));
  assert.equal(restored.ok, true);

  const confirmedResponse=await fetch(`${base}/api/rentals/41/payment-reconciliations`,{
    method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({confirmation_type:"payment_amount",payment_type:"rental_receipt",amount_cents:12345,idempotency_key:"manager-confirmed-12345",notes:"Synthetic manager authorization check"}),
  });
  const confirmed=await confirmedResponse.json();
  assert.equal(confirmedResponse.status,201,JSON.stringify(confirmed));
  const rentalEntity=new Database(databasePath);
  rentalEntity.prepare("UPDATE rentals SET entity_identification=1,contract_amount_cents=12345 WHERE identification=41").run();
  rentalEntity.close();
  const confirmedSummaryResponse=await fetch(`${base}/api/rentals/41/payments`);
  const confirmedSummary=await confirmedSummaryResponse.json();
  assert.equal(confirmedSummary.summary.payment_status,"confirmed_paid_unreconciled");
  assert.equal(confirmedSummary.summary.renter_balance_after_confirmed_receipts_cents,0);
  assert.equal(confirmedSummary.summary.total_received_cents,0,"an unreconciled confirmation is not cash");
  const entityId=1;
  const paymentResponse=await fetch(`${base}/api/rentals/41/payments`,{
    method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({entity_identification:entityId,payment_type:"rental_receipt",amount_cents:12345,transaction_date:"2026-12-02",payment_method:"e-transfer",transaction_reference:"synthetic-manager-check",idempotency_key:"manager-posted-12345"}),
  });
  const posted=await paymentResponse.json();
  assert.equal(paymentResponse.status,200,JSON.stringify(posted));
  const resolutionResponse=await fetch(`${base}/api/rentals/41/payment-reconciliations/${confirmed.identification}/resolve`,{
    method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({payment_identification:posted.payment.identification,reason:"Synthetic manager authorization check"}),
  });
  const resolution=await resolutionResponse.json();
  assert.equal(resolutionResponse.status,200,JSON.stringify(resolution));

  const depositConfirmationResponse=await fetch(`${base}/api/rentals/41/payment-reconciliations`,{
    method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({confirmation_type:"payment_amount",payment_type:"deposit_receipt",amount_cents:7000,idempotency_key:"synthetic-clearing-deposit",notes:"Synthetic confirmed refundable deposit"}),
  });
  const depositConfirmation=await depositConfirmationResponse.json();
  assert.equal(depositConfirmationResponse.status,201,JSON.stringify(depositConfirmation));
  const clearingResponse=await fetch(`${base}/api/rentals/41/payment-reconciliations/${depositConfirmation.identification}/clear`,{
    method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({reason:"Synthetic receipt clearing backup round-trip"}),
  });
  const clearing=await clearingResponse.json();
  assert.equal(clearingResponse.status,201,JSON.stringify(clearing));
  assert.equal(clearing.clearing.status,"awaiting_bank");
  const populatedBackupResponse=await fetch(`${base}/api/backup`);
  assert.equal(populatedBackupResponse.status,200);
  const populatedBackup=await populatedBackupResponse.json();
  assert.equal(populatedBackup.tables.confirmed_receipt_clearings.length,1);
  assert.equal(populatedBackup.tables.confirmed_receipt_clearings[0].identification,clearing.clearing.identification);
  const populatedRestoreResponse=await fetch(`${base}/api/restore`,{
    method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(populatedBackup),
  });
  const populatedRestore=await populatedRestoreResponse.json();
  assert.equal(populatedRestoreResponse.status,200,JSON.stringify(populatedRestore));
  const afterRoundTripResponse=await fetch(`${base}/api/backup`);
  const afterRoundTrip=await afterRoundTripResponse.json();
  assert.equal(afterRoundTripResponse.status,200);
  assert.equal(afterRoundTrip.tables.confirmed_receipt_clearings.length,1);
  assert.equal(afterRoundTrip.tables.confirmed_receipt_clearings[0].identification,clearing.clearing.identification);
  assert.equal(afterRoundTrip.tables.confirmed_receipt_clearings[0].status,"awaiting_bank");

  const brokenSchema = new Database(databasePath);
  brokenSchema.exec("DROP TABLE rental_switch_price_terms");
  brokenSchema.close();
  const failedExport = await fetch(`${base}/api/backup`);
  assert.equal(failedExport.status, 500);
  assert.match(failedExport.headers.get("content-type") || "", /^application\/json\b/i);
  assert.equal(failedExport.headers.get("content-disposition"), null);
  assert.match((await failedExport.json()).error, /No backup file was generated/);
});
