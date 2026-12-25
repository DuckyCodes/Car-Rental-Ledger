import assert from "node:assert/strict";
import test from "node:test";
import Database from "better-sqlite3";
import {
  getLedgerAccountBalanceCents,
  installAccountingSchema,
  postConfirmedRentalReceiptToClearing,
  postRentalRecognitionThrough,
  recordClearedRentalPayment,
  recordConfirmedUnreconciledRentalPayment,
  recordRentalPayment,
} from "../server/accounting";

function setup() {
  const db=new Database(":memory:");
  db.exec(`
    CREATE TABLE cars (identification INTEGER PRIMARY KEY,name TEXT NOT NULL);
    CREATE TABLE rentals (identification INTEGER PRIMARY KEY,vehicle_identification INTEGER,renter TEXT,start_date TEXT,end_date TEXT,deposit_collected REAL DEFAULT 0);
    CREATE TABLE expenses (identification INTEGER PRIMARY KEY,vehicle_identification INTEGER,rental_identification INTEGER,date TEXT,category TEXT,description TEXT,amount REAL,treatment TEXT,receipt_path TEXT,notes TEXT,recurring_monthly INTEGER DEFAULT 0);
    INSERT INTO cars VALUES (1,'Synthetic car');
    INSERT INTO rentals(identification,vehicle_identification,renter,start_date,end_date) VALUES (1,1,'Synthetic renter','2027-01-01','2027-04-01');
  `);
  installAccountingSchema(db);
  db.prepare("UPDATE rentals SET entity_identification=1,contract_amount_cents=540000,accounting_review_status='confirmed' WHERE identification=1").run();
  const rental=db.prepare("SELECT * FROM rentals WHERE identification=1").get() as any;
  return {db,rental};
}

test("confirmed rent and deposit move to noncash clearing and later match bank cash without reposting revenue",()=>{
  const {db,rental}=setup();
  postRentalRecognitionThrough(db,rental,"2027-01-05");
  const earnedRevenueBefore=-getLedgerAccountBalanceCents(db,"4000",1,1);
  assert.ok(earnedRevenueBefore>0);
  const save=db.transaction((input:any)=>recordConfirmedUnreconciledRentalPayment(db,input));
  const rent=save({rental_identification:1,confirmation_type:"payment_amount",payment_type:"rental_receipt",amount_cents:540000,
    notes:"Synthetic full rent receipt confirmed without payment date",idempotency_key:"synthetic-rent-confirmation"});
  const deposit=save({rental_identification:1,confirmation_type:"payment_amount",payment_type:"deposit_receipt",amount_cents:70000,
    notes:"Synthetic refundable deposit confirmed without payment date",idempotency_key:"synthetic-deposit-confirmation"});

  const clear=db.transaction((input:any)=>postConfirmedRentalReceiptToClearing(db,input));
  const rentClear=clear({rental_identification:1,reconciliation_identification:rent.identification,adjustment_date:"2027-01-06",reason:"Owner-confirmed rent held pending synthetic bank evidence"});
  const rentClearRetry=clear({rental_identification:1,reconciliation_identification:rent.identification,adjustment_date:"2027-01-07",reason:"Owner-confirmed rent held pending synthetic bank evidence"});
  const depositClear=clear({rental_identification:1,reconciliation_identification:deposit.identification,adjustment_date:"2027-01-06",reason:"Owner-confirmed deposit held pending synthetic bank evidence"});
  assert.equal(rentClear.journal_entry_identification,rentClearRetry.journal_entry_identification);
  assert.equal(rentClearRetry.replayed,true);
  assert.equal(getLedgerAccountBalanceCents(db,"1000",1),0,"noncash confirmation does not change cash");
  assert.equal(getLedgerAccountBalanceCents(db,"1190",1,1),610000);
  assert.equal(getLedgerAccountBalanceCents(db,"1100",1,1),0,"earned rental A/R is cleared");
  assert.equal(getLedgerAccountBalanceCents(db,"2100",1,1),-(540000-earnedRevenueBefore),"the unearned contract balance is deferred");
  assert.equal(getLedgerAccountBalanceCents(db,"2200",1,1),-70000,"deposit stays a liability");
  assert.equal(-getLedgerAccountBalanceCents(db,"4000",1,1),earnedRevenueBefore,"clearing preserves recognized revenue");
  assert.equal((db.prepare("SELECT COUNT(*) n FROM rental_payments").get() as any).n,0);
  assert.equal((db.prepare("SELECT COUNT(*) n FROM confirmed_receipt_clearings").get() as any).n,2);
  assert.throws(()=>db.transaction((input:any)=>recordRentalPayment(db,input))({rental_identification:1,entity_identification:1,payment_type:"rental_receipt",amount_cents:100000,
    transaction_date:"2027-01-06",payment_method:"bank transfer",idempotency_key:"synthetic-duplicate-partial-payment"}),/held in the receipt-clearing account/);
  assert.throws(()=>db.transaction((input:any)=>recordRentalPayment(db,input))({rental_identification:1,entity_identification:1,payment_type:"rental_receipt",amount_cents:25000,status:"pending",
    transaction_date:"2027-01-06",payment_method:"bank transfer",idempotency_key:"synthetic-duplicate-pending-payment"}),/held in the receipt-clearing account/);

  const match=db.transaction((input:any)=>recordClearedRentalPayment(db,input));
  const matchedRent=match({rental_identification:1,reconciliation_identification:rent.identification,transaction_date:"2027-01-07",payment_method:"bank transfer",
    transaction_reference:"SYNTHETIC-RENT",idempotency_key:"synthetic-bank-rent",notes:"Synthetic evidence match"});
  assert.equal(matchedRent.payment.status,"posted");
  assert.equal(matchedRent.reconciliation.status,"resolved");
  assert.equal(matchedRent.clearing.status,"matched");
  const clearedRetry=clear({rental_identification:1,reconciliation_identification:rent.identification,adjustment_date:"",reason:""});
  assert.equal(clearedRetry.replayed,true,"a retry after bank matching returns the original clearing journal without new request details");
  assert.equal(clearedRetry.journal_entry_identification,rentClear.journal_entry_identification);
  assert.equal((db.prepare("SELECT source_type FROM journal_entries WHERE identification=?").get(matchedRent.journal_entry_identification) as any).source_type,"rental_payment_clearing_match");
  const dashboardOtherCash=(db.prepare(`SELECT COUNT(*) n FROM journal_lines jl
    JOIN journal_entries je ON je.identification=jl.journal_entry_identification
    JOIN accounts a ON a.identification=jl.account_identification
    WHERE je.identification=? AND a.account_type='asset' AND a.code LIKE '10%'
      AND je.source_type NOT LIKE '%rental_payment%' AND je.source_type NOT LIKE '%expense_payment%'
      AND je.source_type NOT LIKE '%insurance_reimbursement%' AND je.source_type NOT LIKE '%expense%'
      AND je.status IN ('posted','reversal')`).get(matchedRent.journal_entry_identification) as any).n;
  assert.equal(dashboardOtherCash,0,"matched receipt cash is represented by its rental payment row, not dashboard other-cash rows");
  assert.equal((db.prepare("SELECT COUNT(*) n FROM rental_payments WHERE identification=? AND status='posted'").get(matchedRent.payment.identification) as any).n,1);
  assert.equal(getLedgerAccountBalanceCents(db,"1000",1),540000,"only the later evidenced transaction changes cash");
  assert.equal(getLedgerAccountBalanceCents(db,"1190",1,1),70000);
  assert.equal(getLedgerAccountBalanceCents(db,"1100",1,1),0);
  assert.equal(-getLedgerAccountBalanceCents(db,"4000",1,1),earnedRevenueBefore,"bank matching does not recognize rent again");
  const matchedDeposit=match({rental_identification:1,reconciliation_identification:deposit.identification,transaction_date:"2027-01-08",payment_method:"e-transfer",
    transaction_reference:"SYNTHETIC-DEPOSIT",idempotency_key:"synthetic-bank-deposit",notes:"Synthetic evidence match"});
  assert.equal(matchedDeposit.reconciliation.status,"resolved");
  assert.equal(getLedgerAccountBalanceCents(db,"1000",1),610000);
  assert.equal(getLedgerAccountBalanceCents(db,"1190",1,1),0);
  assert.equal(getLedgerAccountBalanceCents(db,"2200",1,1),-70000,"bank matching preserves the refundable deposit liability");
  const unbalanced=(db.prepare("SELECT COUNT(*) n FROM journal_entries je WHERE (SELECT SUM(debit_cents-credit_cents) FROM journal_lines WHERE journal_entry_identification=je.identification)!=0").get() as any).n;
  assert.equal(unbalanced,0);
  db.close();
});

test("clearing bank match requires actual transaction details and is idempotent",()=>{
  const {db}=setup();
  const confirmation=db.transaction((input:any)=>recordConfirmedUnreconciledRentalPayment(db,input))({rental_identification:1,confirmation_type:"payment_amount",payment_type:"rental_receipt",amount_cents:10000,
    notes:"Synthetic receipt",idempotency_key:"synthetic-clearing-confirmation"});
  db.transaction((input:any)=>postConfirmedRentalReceiptToClearing(db,input))({rental_identification:1,reconciliation_identification:confirmation.identification,adjustment_date:"2027-01-06",reason:"Synthetic clearing test"});
  assert.throws(()=>db.transaction((input:any)=>recordClearedRentalPayment(db,input))({rental_identification:1,reconciliation_identification:confirmation.identification,
    transaction_date:"",payment_method:"",idempotency_key:"synthetic-no-details"}),/actual transaction date/);
  const request={rental_identification:1,reconciliation_identification:confirmation.identification,transaction_date:"2027-01-07",payment_method:"e-transfer",
    transaction_reference:"SYNTHETIC-1",idempotency_key:"synthetic-idempotent-clearing-match",notes:"Synthetic match"};
  const match=db.transaction((input:any)=>recordClearedRentalPayment(db,input));
  const first=match(request),retry=match(request);
  assert.equal(retry.payment.identification,first.payment.identification);
  assert.equal(retry.replayed,true);
  assert.equal((db.prepare("SELECT COUNT(*) n FROM rental_payments").get() as any).n,1);
  assert.equal((db.prepare("SELECT COUNT(*) n FROM journal_entries WHERE source_type='rental_payment_clearing_match'").get() as any).n,1);
  db.close();
});

test("clearing rejects rental totals above contract and refundable deposits above a positive legacy cap",()=>{
  const {db}=setup();
  const save=db.transaction((input:any)=>recordConfirmedUnreconciledRentalPayment(db,input));
  const first=save({rental_identification:1,confirmation_type:"payment_amount",payment_type:"rental_receipt",amount_cents:270001,
    notes:"Synthetic first rent confirmation",idempotency_key:"synthetic-over-cap-rent-1"});
  save({rental_identification:1,confirmation_type:"payment_amount",payment_type:"rental_receipt",amount_cents:270000,
    notes:"Synthetic second rent confirmation",idempotency_key:"synthetic-over-cap-rent-2"});
  assert.throws(()=>db.transaction((input:any)=>postConfirmedRentalReceiptToClearing(db,input))({rental_identification:1,reconciliation_identification:first.identification,
    adjustment_date:"2027-01-06",reason:"Reject synthetic amount above contract"}),/exceed the verified contract amount/);
  db.prepare("UPDATE rentals SET deposit_collected=700 WHERE identification=1").run();
  const deposit1=save({rental_identification:1,confirmation_type:"payment_amount",payment_type:"deposit_receipt",amount_cents:35000,
    notes:"Synthetic deposit one",idempotency_key:"synthetic-over-cap-deposit-1"});
  save({rental_identification:1,confirmation_type:"payment_amount",payment_type:"deposit_receipt",amount_cents:35001,
    notes:"Synthetic deposit two",idempotency_key:"synthetic-over-cap-deposit-2"});
  assert.throws(()=>db.transaction((input:any)=>postConfirmedRentalReceiptToClearing(db,input))({rental_identification:1,reconciliation_identification:deposit1.identification,
    adjustment_date:"2027-01-06",reason:"Reject synthetic amount above legacy deposit cap"}),/exceed the rental's recorded deposit collected amount/);
  assert.equal((db.prepare("SELECT COUNT(*) n FROM confirmed_receipt_clearings").get() as any).n,0);
  assert.equal((db.prepare("SELECT COUNT(*) n FROM journal_entries WHERE source_type='confirmed_receipt_clearing'").get() as any).n,0);
  db.close();
});

test("clearing requires a verified contract amount for rental receipts",()=>{
  const {db}=setup();
  db.prepare("UPDATE rentals SET contract_amount_cents=NULL WHERE identification=1").run();
  const confirmation=db.transaction((input:any)=>recordConfirmedUnreconciledRentalPayment(db,input))({rental_identification:1,confirmation_type:"payment_amount",payment_type:"rental_receipt",amount_cents:10000,
    notes:"Synthetic rent with unknown contract amount",idempotency_key:"synthetic-unknown-contract"});
  assert.throws(()=>db.transaction((input:any)=>postConfirmedRentalReceiptToClearing(db,input))({rental_identification:1,reconciliation_identification:confirmation.identification,
    adjustment_date:"2027-01-06",reason:"Reject unknown synthetic contract total"}),/verified contract amount/);
  assert.equal((db.prepare("SELECT COUNT(*) n FROM confirmed_receipt_clearings").get() as any).n,0);
  db.close();
});
