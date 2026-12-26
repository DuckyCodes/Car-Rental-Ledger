import assert from "node:assert/strict";
import test from "node:test";
import Database from "better-sqlite3";
import {
  allocateRentalCollectionPlanPayment,
  getLedgerAccountBalanceCents,
  installAccountingSchema,
  recordConfirmedUnreconciledRentalPayment,
  recordRentalPayment,
  resolveConfirmedRentalPaymentReconciliation,
  saveRentalCollectionPlan,
} from "../server/accounting";

function setup() {
  const db=new Database(":memory:");
  db.exec(`
    CREATE TABLE cars (identification INTEGER PRIMARY KEY,name TEXT NOT NULL);
    CREATE TABLE rentals (identification INTEGER PRIMARY KEY,vehicle_identification INTEGER,renter TEXT,start_date TEXT,end_date TEXT,deposit_collected REAL DEFAULT 0);
    CREATE TABLE expenses (identification INTEGER PRIMARY KEY,vehicle_identification INTEGER,rental_identification INTEGER,date TEXT,category TEXT,description TEXT,amount REAL,treatment TEXT,receipt_path TEXT,notes TEXT,recurring_monthly INTEGER DEFAULT 0);
    CREATE TABLE rental_installments (identification INTEGER PRIMARY KEY,rental_identification INTEGER,installment_number INTEGER,service_start TEXT,service_end TEXT,issue_date TEXT,due_date TEXT,original_amount_cents INTEGER,status_override TEXT DEFAULT 'scheduled');
    CREATE TABLE rental_payment_allocations (identification INTEGER PRIMARY KEY,payment_identification INTEGER,installment_identification INTEGER,amount_cents INTEGER);
    INSERT INTO cars VALUES (1,'Synthetic car');
    INSERT INTO rentals(identification,vehicle_identification,renter,start_date,end_date) VALUES (1,1,'Synthetic renter','2027-01-01','2027-04-01');
  `);
  installAccountingSchema(db);
  db.prepare("UPDATE rentals SET entity_identification=1,contract_amount_cents=540000,accounting_review_status='confirmed' WHERE identification=1").run();
  return db;
}
const due=(db:Database.Database,amount=10000)=>db.transaction(()=>recordConfirmedUnreconciledRentalPayment(db,{
  rental_identification:1,confirmation_type:"balance_due",payment_type:"rental_receipt",amount_cents:amount,
  notes:"Synthetic management balance",idempotency_key:`synthetic-due-${amount}`,
}))();
const planRequest=(balanceId:number,items:any[],key="synthetic-plan-v1",planId?:number)=>({
  rental_identification:1,management_balance_reconciliation_identification:balanceId,plan_identification:planId,
  installments:items,idempotency_key:key,reason:"Synthetic agreed collection schedule",today:"2027-01-01",
});

test("agreed plan allows irregular cents and undated installments, exact total, and idempotent replay",()=>{
  const db=setup(),balance=due(db,10000);
  const before={cash:getLedgerAccountBalanceCents(db,"1000",1),receivable:getLedgerAccountBalanceCents(db,"1100",1,1),journal:Number((db.prepare("SELECT COUNT(*) n FROM journal_entries").get() as any).n)};
  const request=planRequest(balance.identification,[{amount_cents:3333,due_date:"2027-01-15"},{amount_cents:1667,due_date:null},{amount_cents:5000,due_date:"2027-03-01"}]);
  const first=db.transaction(()=>saveRentalCollectionPlan(db,request))();
  const retry=db.transaction(()=>saveRentalCollectionPlan(db,request))();
  assert.equal(retry.replayed,true);assert.equal(retry.plan.identification,first.plan.identification);
  assert.equal(first.plan.total_cents,10000);assert.equal(first.plan.installments[0].amount_cents+first.plan.installments[1].amount_cents+first.plan.installments[2].amount_cents,10000);
  assert.equal(first.plan.installments[1].due_date,null);assert.equal(first.plan.installments[1].status,"scheduled");
  assert.deepEqual({cash:getLedgerAccountBalanceCents(db,"1000",1),receivable:getLedgerAccountBalanceCents(db,"1100",1,1),journal:Number((db.prepare("SELECT COUNT(*) n FROM journal_entries").get() as any).n)},before);
  assert.equal((db.prepare("SELECT COUNT(*) n FROM rental_installments").get() as any).n,0,"a management collection plan does not create service installments");
  db.close();
});

test("plan total must equal open balance and amendments append a version",()=>{
  const db=setup(),balance=due(db,10000);
  assert.throws(()=>db.transaction(()=>saveRentalCollectionPlan(db,planRequest(balance.identification,[{amount_cents:9999,due_date:null}],"wrong-total")))(),/must total the open management balance/);
  const first=db.transaction(()=>saveRentalCollectionPlan(db,planRequest(balance.identification,[{amount_cents:6000,due_date:null},{amount_cents:4000,due_date:null}],"plan-v1")))();
  const second=db.transaction(()=>saveRentalCollectionPlan(db,planRequest(balance.identification,[{amount_cents:2500,due_date:"2027-01-20"},{amount_cents:2500,due_date:null},{amount_cents:5000,due_date:"2027-03-20"}],"plan-v2",first.plan.identification)))();
  assert.equal(second.plan.version,2);assert.equal(second.plan.total_cents,10000);
  assert.equal((db.prepare("SELECT COUNT(*) n FROM rental_collection_plan_versions WHERE plan_identification=?").get(first.plan.identification) as any).n,2);
  assert.equal((db.prepare("SELECT COUNT(*) n FROM rental_collection_plan_installments").get() as any).n,5,"prior schedule remains available as history");
  db.close();
});

test("confirmed and posted receipt allocations are explicit, bounded, replay-safe, and nonaccounting",()=>{
  const db=setup(),balance=due(db,10000);
  const plan=db.transaction(()=>saveRentalCollectionPlan(db,planRequest(balance.identification,[{amount_cents:6000,due_date:null},{amount_cents:4000,due_date:null}],"alloc-plan")))().plan;
  const confirmed=db.transaction((input:any)=>recordConfirmedUnreconciledRentalPayment(db,input))({rental_identification:1,confirmation_type:"payment_amount",payment_type:"rental_receipt",amount_cents:2500,
    confirmed_transaction_date:"2027-01-02",confirmed_payment_method:"",confirmed_reference:"",applies_to_reconciliation_identification:balance.identification,
    notes:"Synthetic confirmed receipt",idempotency_key:"plan-confirmed-receipt"});
  const payment=db.transaction((input:any)=>recordRentalPayment(db,input))({rental_identification:1,entity_identification:1,payment_type:"rental_receipt",amount_cents:3000,
    transaction_date:"2027-01-03",payment_method:"e-transfer",idempotency_key:"plan-posted-receipt"});
  const before={cash:getLedgerAccountBalanceCents(db,"1000",1),receivable:getLedgerAccountBalanceCents(db,"1100",1,1),journal:Number((db.prepare("SELECT COUNT(*) n FROM journal_entries").get() as any).n)};
  const allocate=db.transaction((input:any)=>allocateRentalCollectionPlanPayment(db,input));
  const posted={rental_identification:1,plan_identification:plan.identification,installment_identification:plan.installments[0].identification,source_type:"posted_payment",source_identification:payment.identification,amount_cents:3000,idempotency_key:"alloc-posted",reason:"Synthetic posted payment allocation"};
  const first=allocate(posted),retry=allocate({...posted});assert.equal(retry.replayed,true);assert.equal(retry.allocation.identification,first.allocation.identification);
  const confirmedAllocation=allocate({rental_identification:1,plan_identification:plan.identification,installment_identification:plan.installments[0].identification,source_type:"confirmed_receipt",source_identification:confirmed.identification,amount_cents:2500,idempotency_key:"alloc-confirmed",reason:"Synthetic confirmed payment allocation"});
  assert.equal(confirmedAllocation.replayed,false);
  const secondConfirmed=db.transaction((input:any)=>recordConfirmedUnreconciledRentalPayment(db,input))({rental_identification:1,confirmation_type:"payment_amount",payment_type:"rental_receipt",amount_cents:4500,
    confirmed_transaction_date:"2027-01-04",applies_to_reconciliation_identification:balance.identification,notes:"Synthetic second confirmed receipt",idempotency_key:"plan-confirmed-receipt-2"});
  assert.throws(()=>allocate({rental_identification:1,plan_identification:plan.identification,installment_identification:plan.installments[0].identification,source_type:"posted_payment",source_identification:payment.identification,amount_cents:1,idempotency_key:"alloc-over-source",reason:"Exceeds posted payment"}),/unallocated amount/);
  assert.throws(()=>allocate({rental_identification:1,plan_identification:plan.identification,installment_identification:plan.installments[1].identification,source_type:"confirmed_receipt",source_identification:secondConfirmed.identification,amount_cents:4001,idempotency_key:"alloc-over-installment",reason:"Exceeds installment"}),/installment's remaining amount/);
  assert.deepEqual({cash:getLedgerAccountBalanceCents(db,"1000",1),receivable:getLedgerAccountBalanceCents(db,"1100",1,1),journal:Number((db.prepare("SELECT COUNT(*) n FROM journal_entries").get() as any).n)},before,"allocations do not create cash, A/R, or journal activity");
  const detail=db.prepare(`SELECT SUM(amount_cents) total FROM rental_collection_plan_allocations WHERE plan_identification=?`).get(plan.identification) as any;
  assert.equal(Number(detail.total),5500);
  db.close();
});

test("a resolved confirmation cannot be allocated again after its posted receipt is allocated to contract installments",()=>{
  const db=setup(),balance=due(db,10000);
  const plan=db.transaction(()=>saveRentalCollectionPlan(db,planRequest(balance.identification,[{amount_cents:10000,due_date:null}],"resolved-allocation-plan")))().plan;
  db.prepare("INSERT INTO rental_installments(identification,rental_identification,installment_number,service_start,service_end,issue_date,due_date,original_amount_cents) VALUES (1,1,1,'2027-01-01','2027-02-01','2027-01-01','2027-01-15',2500)").run();
  const confirmed=db.transaction((input:any)=>recordConfirmedUnreconciledRentalPayment(db,input))({rental_identification:1,confirmation_type:"payment_amount",payment_type:"rental_receipt",amount_cents:2500,
    confirmed_transaction_date:"2027-01-02",applies_to_reconciliation_identification:balance.identification,notes:"Synthetic receipt",idempotency_key:"resolved-confirmation"});
  const payment=db.transaction((input:any)=>recordRentalPayment(db,input))({rental_identification:1,entity_identification:1,payment_type:"rental_receipt",amount_cents:2500,
    transaction_date:"2027-01-02",payment_method:"e-transfer",idempotency_key:"resolved-posted-payment"});
  db.transaction(()=>resolveConfirmedRentalPaymentReconciliation(db,{rental_identification:1,reconciliation_identification:confirmed.identification,payment_identification:payment.identification,reason:"Match posted receipt"}))();
  db.prepare("INSERT INTO rental_payment_allocations(payment_identification,installment_identification,amount_cents) VALUES (?,?,?)").run(payment.identification,1,2500);
  assert.throws(()=>db.transaction(()=>allocateRentalCollectionPlanPayment(db,{rental_identification:1,plan_identification:plan.identification,
    installment_identification:plan.installments[0].identification,source_type:"confirmed_receipt",source_identification:confirmed.identification,
    amount_cents:1,idempotency_key:"double-allocation",reason:"Must not reuse allocated receipt"}))(),/unallocated amount/);
  db.close();
});
