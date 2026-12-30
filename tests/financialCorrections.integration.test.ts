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
import { ensureRentalBaseContractTerm, installAccountingSchema, recordRentalPayment } from "../server/accounting";
import { dateInTimeZone } from "../src/businessDate";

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
    } catch { /* Synthetic server is still starting. */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Synthetic server did not become ready.");
}

test("synthetic corrections split an existing receipt atomically and reconcile installment forecast without changing contract", async (t) => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "rental-ledger-financial-corrections-"));
  const databasePath = path.join(dataDir, "synthetic.sqlite");
  const port = await freePort();
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const seed = new Database(databasePath);
  seed.exec(`
    CREATE TABLE cars (identification INTEGER PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE rentals (identification INTEGER PRIMARY KEY, vehicle_identification INTEGER NOT NULL, renter TEXT NOT NULL, start_date TEXT NOT NULL, end_date TEXT NOT NULL);
    CREATE TABLE expenses (identification INTEGER PRIMARY KEY, amount REAL NOT NULL);
    CREATE TABLE valuations (identification INTEGER PRIMARY KEY, market_value REAL NOT NULL);
    INSERT INTO cars VALUES (1,'Synthetic Grey'),(3,'Synthetic Victoria'),(4,'Synthetic replacement');
    INSERT INTO rentals VALUES (20,1,'Synthetic Keemper','2026-12-01','2027-03-01'),(21,3,'Synthetic Huiwen','2026-12-21','2027-03-01');
  `);
  installAccountingSchema(seed);
  seed.exec(`ALTER TABLE rentals ADD COLUMN vehicle_assignments_json TEXT NOT NULL DEFAULT '[]'; ALTER TABLE rentals ADD COLUMN rental_type TEXT NOT NULL DEFAULT 'daily';`);
  seed.exec(`
    CREATE TABLE IF NOT EXISTS rental_installments (
      identification INTEGER PRIMARY KEY,
      rental_identification INTEGER NOT NULL REFERENCES rentals(identification) ON DELETE CASCADE,
      installment_number INTEGER NOT NULL, service_start TEXT NOT NULL, service_end TEXT NOT NULL,
      issue_date TEXT NOT NULL, due_date TEXT NOT NULL, original_amount_cents INTEGER NOT NULL CHECK(original_amount_cents>=0),
      status_override TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(rental_identification,installment_number));
    CREATE TABLE IF NOT EXISTS rental_installment_adjustments (
      identification INTEGER PRIMARY KEY, installment_identification INTEGER NOT NULL REFERENCES rental_installments(identification),
      effective_date TEXT NOT NULL, amount_cents INTEGER NOT NULL CHECK(amount_cents!=0), reason TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE IF NOT EXISTS rental_payment_allocations (
      identification INTEGER PRIMARY KEY, payment_identification INTEGER REFERENCES rental_payments(identification),
      installment_identification INTEGER NOT NULL REFERENCES rental_installments(identification), amount_cents INTEGER NOT NULL,
      allocation_type TEXT NOT NULL, reverses_allocation_identification INTEGER, reason TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE IF NOT EXISTS rental_billing_schedule (
      identification INTEGER PRIMARY KEY, rental_identification INTEGER NOT NULL REFERENCES rentals(identification) ON DELETE CASCADE,
      service_start TEXT NOT NULL, service_end TEXT NOT NULL, due_date TEXT NOT NULL, amount_cents INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'scheduled', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(rental_identification,service_start,service_end));
  `);
  seed.prepare("UPDATE rentals SET entity_identification=1,contract_amount_cents=495000,accounting_review_status='confirmed',rental_type='monthly',vehicle_assignments_json=? WHERE identification=20")
    .run(JSON.stringify([{vehicle_identification:1,start_date:"2026-12-01",end_date:"2026-12-18"},{vehicle_identification:4,start_date:"2026-12-18",end_date:"2027-03-01"}]));
  seed.prepare("UPDATE rentals SET entity_identification=1,contract_amount_cents=290000,accounting_review_status='confirmed',rental_type='monthly',vehicle_assignments_json=? WHERE identification=21")
    .run(JSON.stringify([{vehicle_identification:3,start_date:"2026-12-21",end_date:"2027-03-01"}]));
  ensureRentalBaseContractTerm(seed,seed.prepare("SELECT * FROM rentals WHERE identification=20").get());
  ensureRentalBaseContractTerm(seed,seed.prepare("SELECT * FROM rentals WHERE identification=21").get());
  for (const [id,number,start,end,amount] of [[20,1,"2026-12-01","2027-01-01",165000],[20,2,"2027-01-01","2027-02-01",165000],[20,3,"2027-02-01","2027-03-01",165000],[21,1,"2026-12-21","2027-01-01",45419],[21,2,"2027-01-01","2027-02-01",128000],[21,3,"2027-02-01","2027-03-01",128000]] as const) {
    seed.prepare("INSERT INTO rental_installments(rental_identification,installment_number,service_start,service_end,issue_date,due_date,original_amount_cents) VALUES (?,?,?,?,?,?,?)")
      .run(id,number,start,end,start,start,amount);
    seed.prepare("INSERT INTO rental_billing_schedule(rental_identification,service_start,service_end,due_date,amount_cents) VALUES (?,?,?,?,?)")
      .run(id,start,end,start,amount);
  }
  const oldPayment = recordRentalPayment(seed, { rental_identification:20,entity_identification:1,payment_type:"rental_receipt",amount_cents:570000,
    transaction_date:"2026-12-01",payment_method:"e-transfer",status:"posted",idempotency_key:"synthetic-keemper-original" });
  seed.close();

  const child = spawn(process.execPath, ["--import", "tsx", "server/index.ts"], {
    cwd: root,
    env: { ...process.env, PORT: String(port), RENTAL_LEDGER_DATA_DIR: dataDir, RENTAL_LEDGER_DB_PATH: databasePath, RENTAL_LEDGER_ROLE: "manager" },
    stdio: "pipe",
  });
  let childOutput = "";
  child.stdout?.on("data", chunk => { childOutput += String(chunk); });
  child.stderr?.on("data", chunk => { childOutput += String(chunk); });
  const base = `http://127.0.0.1:${port}`;
  t.after(async () => {
    if (child.exitCode == null && child.signalCode == null) child.kill("SIGTERM");
    if (child.exitCode == null && child.signalCode == null) await Promise.race([once(child, "exit"), new Promise(resolve => setTimeout(resolve, 5000))]);
    await rm(dataDir,{recursive:true,force:true});
  });
  try { await waitForServer(base,child); } catch(error) { throw new Error(`${String(error)}\n${childOutput}`); }

  const splitRequest={rental_amount_cents:495000,deposit_amount_cents:75000,idempotency_key:"synthetic-keemper-split",reason:"Synthetic verified contract and refundable deposit split"};
  const splitResponse=await fetch(`${base}/api/rentals/20/payments/${oldPayment.identification}/split-rental-and-deposit`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(splitRequest)});
  const split=await splitResponse.json();
  assert.equal(splitResponse.status,200,JSON.stringify(split));
  assert.equal(split.net_cash_change_cents,0);
  assert.equal(split.deposit_fields_after.deposit_collected,750);
  assert.equal(split.deposit_fields_after.deposit_returned,0);
  const splitRetry=await fetch(`${base}/api/rentals/20/payments/${oldPayment.identification}/split-rental-and-deposit`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(splitRequest)});
  assert.equal((await splitRetry.json()).replayed,true);

  const preReclass=new Database(databasePath,{readonly:true});
  const vehicleBalance=(code:string,vehicleId:number)=>Number((preReclass.prepare("SELECT COALESCE(SUM(jl.debit_cents-jl.credit_cents),0) AS n FROM journal_lines jl JOIN journal_entries je ON je.identification=jl.journal_entry_identification JOIN accounts a ON a.identification=jl.account_identification WHERE a.code=? AND je.entity_identification=1 AND jl.rental_identification=20 AND jl.vehicle_identification=?").get(code,vehicleId) as any).n);
  const fromDeferred=Math.max(0,-vehicleBalance("2100",1)),toReceivable=Math.max(0,vehicleBalance("1100",4)),toDeferred=Math.max(0,-vehicleBalance("2100",4));
  preReclass.close();
  const balanceRequest={from_vehicle_identification:1,to_vehicle_identification:4,expected_from_deferred_cents:fromDeferred,expected_to_receivable_cents:toReceivable,expected_to_deferred_cents:toDeferred,idempotency_key:"synthetic-keemper-balance-reclass",reason:"Synthetic paid rental balance correction across confirmed vehicle switch"};
  const balanceResponse=await fetch(`${base}/api/rentals/20/assignment-balance-reconciliation`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(balanceRequest)});
  const balanceResult=await balanceResponse.json();
  assert.equal(balanceResponse.status,200,JSON.stringify(balanceResult));
  assert.equal(balanceResult.receivable_cleared_cents,toReceivable);
  const balanceRetry=await fetch(`${base}/api/rentals/20/assignment-balance-reconciliation`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(balanceRequest)});
  assert.equal((await balanceRetry.json()).replayed,true);

  const scheduleItems=[
    {installment_identification:4,schedule_identification:4,expected_amount_cents:45419,corrected_amount_cents:45571,expected_schedule_amount_cents:45419},
    {installment_identification:5,schedule_identification:5,expected_amount_cents:128000,corrected_amount_cents:128429,expected_schedule_amount_cents:128000},
    {installment_identification:6,schedule_identification:6,expected_amount_cents:128000,corrected_amount_cents:116000,expected_schedule_amount_cents:128000},
  ];
  const scheduleRequest={idempotency_key:"synthetic-huiwen-schedule",reason:"Synthetic generated schedule correction to confirmed contract total",allocation_method:"day-weighted allocation across 70 service days",items:scheduleItems};
  const scheduleResponse=await fetch(`${base}/api/rentals/21/installment-schedule-reconciliation`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(scheduleRequest)});
  const schedule=await scheduleResponse.json();
  assert.equal(scheduleResponse.status,200,JSON.stringify(schedule));
  assert.equal(schedule.contract_amount_cents,290000);
  assert.deepEqual(schedule.installments.map((row:any)=>row.amount_cents),[45571,128429,116000]);
  const scheduleRetry=await fetch(`${base}/api/rentals/21/installment-schedule-reconciliation`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(scheduleRequest)});
  assert.equal((await scheduleRetry.json()).replayed,true);

  const termDb=new Database(databasePath,{readonly:true});
  const huiwenTerm=termDb.prepare("SELECT identification,revenue_allocation_method FROM rental_contract_terms WHERE rental_identification=21").get() as any;
  termDb.close();
  const allocationRequest={contract_term_identification:huiwenTerm.identification,expected_method:'calendar_month',revenue_allocation_method:'service_days',reason:'Use the owner-confirmed fixed $2,900 over the 70-day service term; this matches the corrected day-weighted schedule.',idempotency_key:'synthetic-huiwen-service-day-allocation'};
  const allocationResponse=await fetch(`${base}/api/rentals/21/revenue-allocation-method`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(allocationRequest)});
  const allocation=await allocationResponse.json();
  assert.equal(allocationResponse.status,200,JSON.stringify(allocation));
  const allocationRetry=await fetch(`${base}/api/rentals/21/revenue-allocation-method`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(allocationRequest)});
  assert.equal((await allocationRetry.json()).replayed,true);
  const revenueDb=new Database(databasePath,{readonly:true});
  const accruedBeforeRestore=Number((revenueDb.prepare("SELECT -SUM(jl.debit_cents-jl.credit_cents) AS n FROM journal_lines jl JOIN journal_entries je ON je.identification=jl.journal_entry_identification JOIN accounts a ON a.identification=jl.account_identification WHERE a.code='4000' AND je.entity_identification=1 AND jl.rental_identification=21").get() as any).n);
  revenueDb.close();
  const asOfDate=dateInTimeZone(new Date(),"America/Vancouver");
  const serviceStart="2026-12-21",serviceEnd="2027-03-01";
  const totalServiceDays=(Date.parse(`${serviceEnd}T00:00:00Z`)-Date.parse(`${serviceStart}T00:00:00Z`))/86_400_000;
  const elapsedServiceDays=Math.max(0,Math.min(totalServiceDays,(Date.parse(`${asOfDate}T00:00:00Z`)-Date.parse(`${serviceStart}T00:00:00Z`))/86_400_000+1));
  const expectedAccruedRevenue=Math.round(290000*elapsedServiceDays/totalServiceDays);
  assert.equal(accruedBeforeRestore,expectedAccruedRevenue);

  const exportResponse=await fetch(`${base}/api/backup`);
  assert.equal(exportResponse.status,200);
  const exportPayload=await exportResponse.json() as any;
  assert.equal(exportPayload.tables.rental_receipt_split_actions.length,1);
  assert.equal(exportPayload.tables.rental_schedule_reconciliations.length,1);
  assert.equal(exportPayload.tables.rental_assignment_balance_reconciliation_actions.length,1);
  assert.equal(exportPayload.tables.rental_revenue_allocation_actions.length,1);
  const restoreResponse=await fetch(`${base}/api/restore`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(exportPayload)});
  const restorePayload=await restoreResponse.json() as any;
  assert.equal(restoreResponse.status,200,JSON.stringify(restorePayload));
  assert.equal(restorePayload.ok,true);

  const check=new Database(databasePath,{readonly:true});
  assert.equal(check.pragma("integrity_check",{simple:true}),"ok");
  assert.equal(check.pragma("foreign_key_check").length,0);
  assert.equal(Number((check.prepare("SELECT contract_amount_cents FROM rentals WHERE identification=21").get() as any).contract_amount_cents),290000);
  assert.equal(Number((check.prepare("SELECT deposit_collected FROM rentals WHERE identification=20").get() as any).deposit_collected),750);
  assert.equal(Number((check.prepare("SELECT SUM(amount_cents) AS n FROM rental_payments WHERE rental_identification=20 AND status='posted'").get() as any).n),570000);
  assert.equal(Number((check.prepare("SELECT SUM(jl.debit_cents-jl.credit_cents) AS n FROM journal_lines jl JOIN accounts a ON a.identification=jl.account_identification WHERE a.code='1000'").get() as any).n),570000);
  assert.equal(Number((check.prepare("SELECT -SUM(jl.debit_cents-jl.credit_cents) AS n FROM journal_lines jl JOIN journal_entries je ON je.identification=jl.journal_entry_identification JOIN accounts a ON a.identification=jl.account_identification WHERE a.code='2200' AND je.source_type='rental_payment' AND je.source_identification=?").get(split.deposit_payment.identification) as any).n),75000);
  assert.equal(Number((check.prepare("SELECT COUNT(*) AS n FROM rental_receipt_split_actions").get() as any).n),1);
  assert.equal(Number((check.prepare("SELECT COUNT(*) AS n FROM rental_schedule_reconciliations").get() as any).n),1);
  assert.equal(Number((check.prepare("SELECT COUNT(*) AS n FROM rental_assignment_balance_reconciliation_actions").get() as any).n),1);
  assert.equal(Number((check.prepare("SELECT COUNT(*) AS n FROM rental_revenue_allocation_actions").get() as any).n),1);
  assert.equal(Number((check.prepare("SELECT -SUM(jl.debit_cents-jl.credit_cents) AS n FROM journal_lines jl JOIN journal_entries je ON je.identification=jl.journal_entry_identification JOIN accounts a ON a.identification=jl.account_identification WHERE a.code='4000' AND je.entity_identification=1 AND jl.rental_identification=21").get() as any).n),expectedAccruedRevenue);
  assert.equal(Number((check.prepare("SELECT COALESCE(SUM(jl.debit_cents-jl.credit_cents),0) AS n FROM journal_lines jl JOIN journal_entries je ON je.identification=jl.journal_entry_identification JOIN accounts a ON a.identification=jl.account_identification WHERE a.code='1100' AND je.entity_identification=1 AND jl.rental_identification=20 AND jl.vehicle_identification=4").get() as any).n),0);
  assert.equal(Number((check.prepare("SELECT -COALESCE(SUM(jl.debit_cents-jl.credit_cents),0) AS n FROM journal_lines jl JOIN journal_entries je ON je.identification=jl.journal_entry_identification JOIN accounts a ON a.identification=jl.account_identification WHERE a.code='2100' AND je.entity_identification=1 AND jl.rental_identification=20 AND jl.vehicle_identification=4").get() as any).n),fromDeferred-toReceivable+toDeferred);
  assert.equal(Number((check.prepare("SELECT COUNT(*) AS n FROM journal_entries je WHERE (SELECT SUM(debit_cents-credit_cents) FROM journal_lines WHERE journal_entry_identification=je.identification)!=0").get() as any).n),0);
  check.close();
});
