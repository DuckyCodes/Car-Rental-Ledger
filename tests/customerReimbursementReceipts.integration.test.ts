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

async function freePort(){const server=createServer();server.listen(0,"127.0.0.1");await once(server,"listening");const port=(server.address() as {port:number}).port;await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));return port;}
async function startServer(dataDir:string){const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),"..");const port=await freePort();const child=spawn(process.execPath,["--import","tsx","server/index.ts"],{cwd:root,env:{...process.env,PORT:String(port),RENTAL_LEDGER_DATA_DIR:dataDir,RENTAL_LEDGER_ROLE:"manager"},stdio:"pipe"});let output="";child.stdout?.on("data",chunk=>output+=String(chunk));child.stderr?.on("data",chunk=>output+=String(chunk));const base=`http://127.0.0.1:${port}`;for(let attempt=0;attempt<80;attempt++){if(child.exitCode!=null)throw new Error(`Synthetic server exited early: ${output}`);try{if((await fetch(`${base}/api/health`)).ok)return {base,child};}catch{}await new Promise(resolve=>setTimeout(resolve,100));}child.kill("SIGTERM");throw new Error(`Synthetic server did not start\n${output}`);}

test("one customer reimbursement receipt posts once with exact split allocations and settles insurance reminder",async t=>{
  const dataDir=await mkdtemp(path.join(os.tmpdir(),"rental-ledger-reimbursement-test-"));
  const {base,child}=await startServer(dataDir);t.after(async()=>{if(child.exitCode==null&&child.signalCode==null)child.kill("SIGTERM");if(child.exitCode==null&&child.signalCode==null)await Promise.race([once(child,"close"),new Promise(resolve=>setTimeout(resolve,5000))]);await new Promise(resolve=>setTimeout(resolve,200));await rm(dataDir,{recursive:true,force:true,maxRetries:5,retryDelay:150});});
  const post=async(url:string,body:unknown)=>{const response=await fetch(`${base}${url}`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});return {status:response.status,value:await response.json() as any};};
  const car=await post("/api/cars",{name:"Synthetic Vehicle"});assert.equal(car.status,200);
  const rental=await post("/api/rentals",{vehicle_identification:car.value.identification,renter:"Synthetic Renter",start_date:"2027-02-01",end_date:"2027-02-28",contract_amount_cents:123456,accounting_review_status:"confirmed",entity_identification:1});assert.equal(rental.status,200,JSON.stringify(rental.value));
  const dbPath=path.join(dataDir,"rental-ledger.sqlite");const setup=new Database(dbPath);
  const insurance=Number(setup.prepare(`INSERT INTO insurance_records(vehicle_identification,rental_identification,period_start,period_end,coverage_start,coverage_end,provider,amount_cents,responsibility,actual_payer,payment_status,reimbursement_expected_cents,notes) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(car.value.identification,rental.value.identification,"2027-02-01","2027-02-28","2027-02-01","2027-02-28","Synthetic insurer",5300,"renter","Renter","direct",5300,"Synthetic contracted reimbursement").lastInsertRowid);setup.close();
  await fetch(`${base}/api/customer-collections/sync`,{method:"POST"});
  const request={amount_cents:5498,transaction_date:"2027-02-11",payment_method:"Interac e-Transfer",receiving_bank:"Synthetic Credit Union",idempotency_key:"synthetic-reimbursement-001",notes:"Synthetic automatic deposit confirmation",allocations:[{allocation_type:"insurance",amount_cents:5300,insurance_identification:insurance,description:"Insurance reimbursement"},{allocation_type:"electricity",amount_cents:198,description:"Electricity reimbursement"}]};
  const saved=await post(`/api/rentals/${rental.value.identification}/reimbursement-receipts`,request);assert.equal(saved.status,200,JSON.stringify(saved.value));assert.equal(saved.value.receipt.amount_cents,5498);assert.deepEqual(saved.value.allocations.map((row:any)=>row.amount_cents),[5300,198]);
  const replay=await post(`/api/rentals/${rental.value.identification}/reimbursement-receipts`,request);assert.equal(replay.status,200);assert.equal(replay.value.replayed,true);
  const mismatch=await post(`/api/rentals/${rental.value.identification}/reimbursement-receipts`,{...request,amount_cents:5499});assert.equal(mismatch.status,400);
  const referenceMismatch=await post(`/api/rentals/${rental.value.identification}/reimbursement-receipts`,{...request,transaction_reference:"different reference"});assert.equal(referenceMismatch.status,400);
  const backupResponse=await fetch(`${base}/api/backup`);assert.equal(backupResponse.status,200);const backup=await backupResponse.json() as any;assert.equal(backup.tables.customer_reimbursement_receipts.length,1);assert.equal(backup.tables.customer_reimbursement_allocations.length,2);assert.equal(backup.tables.customer_reimbursement_receipt_audit.length,1);
  const oldBackup=structuredClone(backup);delete oldBackup.tables.customer_reimbursement_receipts;delete oldBackup.tables.customer_reimbursement_allocations;delete oldBackup.tables.customer_reimbursement_receipt_audit;const rejectedOld=await fetch(`${base}/api/restore`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(oldBackup)});assert.equal(rejectedOld.status,409);
  const restored=await fetch(`${base}/api/restore`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(backup)});assert.equal(restored.status,200,await restored.clone().text());
  const records=await (await fetch(`${base}/api/insurance-records`)).json() as any[];assert.equal(records.find(row=>row.identification===insurance).reimbursement_recorded_cents,5300);
  const cashData=await (await fetch(`${base}/api/dashboard/cash-transactions`)).json() as any;assert.equal(cashData.transactions.filter((row:any)=>row.source_type==="customer_reimbursement"&&row.amount_cents===5498).length,1);
  const paymentHistory=await (await fetch(`${base}/api/accounting/payment-history?entity_identification=1&from=2027-02-01&to=2027-02-28`)).json() as any[];assert.equal(paymentHistory.filter(row=>row.type==="customer_reimbursement"&&row.amount_cents===5498).length,1);
  const receiptRows=await (await fetch(`${base}/api/rentals/${rental.value.identification}/reimbursement-receipts`)).json() as any[];assert.equal(receiptRows.length,2);assert.equal(receiptRows[0].allocation_amount_cents+receiptRows[1].allocation_amount_cents,5498);
  const collections=await (await fetch(`${base}/api/customer-collections`)).json() as any;assert.equal(collections.collection_items.some((row:any)=>row.source_type==="insurance_reimbursement"&&row.remaining_amount_cents>0),false);assert.equal(collections.review_items.some((row:any)=>row.source_identification===insurance&&row.remaining_amount_cents>0),false);
  const db=new Database(dbPath,{readonly:true,fileMustExist:true});try{
    assert.equal((db.prepare("SELECT COUNT(*) n FROM customer_reimbursement_receipts").get() as any).n,1);
    assert.equal((db.prepare("SELECT COUNT(*) n FROM customer_reimbursement_allocations").get() as any).n,2);
    assert.equal((db.prepare("SELECT COUNT(*) n FROM journal_entries WHERE source_type='customer_reimbursement_receipt'").get() as any).n,1);
    assert.equal((db.prepare("SELECT COUNT(*) n FROM rental_payments").get() as any).n,0);
    assert.equal((db.prepare("SELECT COUNT(*) n FROM expenses").get() as any).n,0);
    assert.equal((db.prepare("SELECT COUNT(*) n FROM insurance_reimbursements").get() as any).n,0);
    assert.equal((db.prepare("SELECT COALESCE(SUM(debit_cents),0) AS total FROM journal_lines jl JOIN journal_entries je ON je.identification=jl.journal_entry_identification WHERE je.source_type='customer_reimbursement_receipt'").get() as any).total,5498);
    assert.equal((db.prepare("SELECT COALESCE(SUM(credit_cents),0) AS total FROM journal_lines jl JOIN journal_entries je ON je.identification=jl.journal_entry_identification WHERE je.source_type='customer_reimbursement_receipt'").get() as any).total,5498);
    assert.equal((db.prepare("SELECT SUM(credit_cents) AS total FROM journal_lines jl JOIN journal_entries je ON je.identification=jl.journal_entry_identification JOIN accounts a ON a.identification=jl.account_identification WHERE je.source_type='customer_reimbursement_receipt' AND a.code='4000'").get() as any).total,null);
    assert.equal((db.prepare("SELECT SUM(credit_cents) AS total FROM journal_lines jl JOIN journal_entries je ON je.identification=jl.journal_entry_identification JOIN accounts a ON a.identification=jl.account_identification WHERE je.source_type='customer_reimbursement_receipt' AND a.code IN ('4100','5000')").get() as any).total,null);
    assert.equal((db.prepare("SELECT SUM(credit_cents) AS total FROM journal_lines jl JOIN journal_entries je ON je.identification=jl.journal_entry_identification JOIN accounts a ON a.identification=jl.account_identification WHERE je.source_type='customer_reimbursement_receipt' AND a.code='2220'").get() as any).total,5498);
    assert.equal(db.pragma("integrity_check")[0].integrity_check,"ok");assert.deepEqual(db.pragma("foreign_key_check"),[]);
  }finally{db.close();}
  const preVoidReminderDb=new Database(dbPath,{readonly:true,fileMustExist:true});try{assert.equal((preVoidReminderDb.prepare("SELECT status FROM customer_collection_reminders WHERE obligation_key=?").get(`insurance-reimbursement:${insurance}`) as any).status,"resolved");}finally{preVoidReminderDb.close();}
  const voided=await post(`/api/rentals/${rental.value.identification}/reimbursement-receipts/${saved.value.receipt.identification}/void`,{reason:"Synthetic correction test"});assert.equal(voided.status,200,JSON.stringify(voided.value));
  const afterVoid=await (await fetch(`${base}/api/insurance-records`)).json() as any[];assert.equal(afterVoid.find(row=>row.identification===insurance).reimbursement_recorded_cents,0);
  const voidDb=new Database(dbPath,{readonly:true,fileMustExist:true});try{assert.equal((voidDb.prepare("SELECT COUNT(*) n FROM journal_entries WHERE source_type='reversal:customer_reimbursement_receipt'").get() as any).n,1);assert.equal((voidDb.prepare("SELECT COUNT(*) n FROM customer_reimbursement_receipt_audit WHERE action='voided'").get() as any).n,1);assert.equal((voidDb.prepare("SELECT status FROM customer_collection_reminders WHERE obligation_key=?").get(`insurance-reimbursement:${insurance}`) as any).status,"active");}finally{voidDb.close();}
});
