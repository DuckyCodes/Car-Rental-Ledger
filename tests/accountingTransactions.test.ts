import assert from "node:assert/strict";
import test from "node:test";
import Database from "better-sqlite3";
import {
  ensureRentalBaseContractTerm,
  getLedgerAccountBalanceCents,
  installAccountingSchema,
  postRentalRecognitionThrough,
  recordRentalPayment,
  postExpenseAccrual,
  recordExpensePayment,
  recordConfirmedUnreconciledRentalPayment,
  resolveConfirmedRentalPaymentReconciliation,
  summarizeUnreconciledRentalConfirmations,
  reverseActiveSourceJournals,
} from "../server/accounting";

function setup() {
  const db = new Database(":memory:");
  db.exec(`
    CREATE TABLE cars (identification INTEGER PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE rentals (identification INTEGER PRIMARY KEY, vehicle_identification INTEGER, renter TEXT, start_date TEXT, end_date TEXT);
    CREATE TABLE expenses (identification INTEGER PRIMARY KEY, vehicle_identification INTEGER, rental_identification INTEGER, date TEXT, category TEXT, description TEXT, amount REAL, treatment TEXT, receipt_path TEXT, notes TEXT, recurring_monthly INTEGER DEFAULT 0);
    INSERT INTO cars VALUES (1,'Car');
    INSERT INTO rentals VALUES (1,1,'Customer','2027-01-01','2027-04-01');
    INSERT INTO expenses VALUES (1,1,NULL,'2027-01-01','Maintenance','Repair',100,NULL,NULL,'',0);
  `);
  installAccountingSchema(db);
  db.prepare(`UPDATE rentals SET entity_identification=1,contract_amount_cents=540000,accounting_review_status='confirmed' WHERE identification=1`).run();
  db.prepare(`UPDATE expenses SET entity_identification=1,accounting_review_status='confirmed',account_identification=(SELECT identification FROM accounts WHERE code='5000') WHERE identification=1`).run();
  const rental = db.prepare("SELECT * FROM rentals WHERE identification=1").get() as any;
  ensureRentalBaseContractTerm(db,rental);
  return {db,rental};
}

test("advance receipts defer cash, dated service releases revenue, and partial payment leaves AR", () => {
  const {db,rental}=setup();
  recordRentalPayment(db,{rental_identification:1,entity_identification:1,payment_type:"rental_receipt",amount_cents:200000,transaction_date:"2026-12-20",payment_method:"bank transfer",idempotency_key:"r1"});
  assert.equal(getLedgerAccountBalanceCents(db,"2100",1,1),-200000);
  assert.equal(getLedgerAccountBalanceCents(db,"4000",1,1),0);
  postRentalRecognitionThrough(db,rental,"2027-02-28");
  assert.equal(getLedgerAccountBalanceCents(db,"4000",1,1),-360000);
  assert.equal(getLedgerAccountBalanceCents(db,"1100",1,1),160000);
  const unbalanced = db.prepare(`SELECT COUNT(*) AS n FROM journal_entries je WHERE (SELECT SUM(debit_cents-credit_cents) FROM journal_lines WHERE journal_entry_identification=je.identification) != 0`).get() as any;
  assert.equal(unbalanced.n,0);
  db.close();
});

test("rental payment retries with one idempotency key return the original payment and journal", () => {
  const {db}=setup();
  const request={rental_identification:1,entity_identification:1,payment_type:"rental_receipt",amount_cents:25000,
    transaction_date:"2026-12-20",payment_method:"bank transfer",transaction_reference:"REF-1",status:"posted",notes:"First installment",idempotency_key:"retry-payment-1"};
  const save=db.transaction((input:any)=>recordRentalPayment(db,input));
  const first=save(request);
  const retried=save({...request});
  assert.equal(retried.identification,first.identification);
  assert.equal((db.prepare("SELECT COUNT(*) AS count FROM rental_payments WHERE idempotency_key='retry-payment-1'").get() as any).count,1);
  assert.equal((db.prepare("SELECT COUNT(*) AS count FROM journal_entries WHERE source_type='rental_payment' AND source_identification=?").get(first.identification) as any).count,1);
  assert.throws(()=>save({...request,amount_cents:26000}),/already used for a different payment/);
  assert.equal((db.prepare("SELECT COUNT(*) AS count FROM rental_payments").get() as any).count,1);
  db.close();
});

test("confirmed rental payment amount can be preserved without date, method, cash, or journal", () => {
  const {db}=setup();
  const save=db.transaction((input:any)=>recordConfirmedUnreconciledRentalPayment(db,input));
  const request={rental_identification:1,confirmation_type:"payment_amount",payment_type:"rental_receipt",amount_cents:290000,
    confirmed_transaction_date:null,confirmed_payment_method:"",confirmed_reference:"",notes:"Confirmed amount; date and method not available",idempotency_key:"reconcile-receipt-1"};
  const first=save(request), retried=save({...request});
  assert.equal(first.identification,retried.identification);
  assert.equal(first.status,"confirmed_unreconciled");
  assert.equal(first.confirmed_transaction_date,null);
  assert.equal((db.prepare("SELECT COUNT(*) n FROM rental_payments").get() as any).n,0);
  assert.equal((db.prepare("SELECT COUNT(*) n FROM journal_entries").get() as any).n,0);
  assert.throws(()=>save({...request,amount_cents:290001}),/different information/);
  assert.equal((db.prepare("SELECT COUNT(*) n FROM rental_payment_reconciliations").get() as any).n,1);
  db.close();
});

test("confirmed balance due stays separate from receivable until an exact dated receipt is posted and linked", () => {
  const {db}=setup();
  const record=db.transaction((input:any)=>recordConfirmedUnreconciledRentalPayment(db,input));
  const due=record({rental_identification:1,confirmation_type:"balance_due",payment_type:"rental_receipt",amount_cents:79631,
    notes:"Owner confirmed balance due; components are not yet reconciled",idempotency_key:"balance-due-1"});
  assert.equal(due.status,"confirmed_unreconciled");
  assert.equal(getLedgerAccountBalanceCents(db,"1100",1,1),0);
  assert.equal(getLedgerAccountBalanceCents(db,"1000",1,1),0);
  assert.throws(()=>record({rental_identification:1,confirmation_type:"balance_due",payment_type:"rental_receipt",amount_cents:5000,
    confirmed_transaction_date:"2027-01-01",notes:"not a payment",idempotency_key:"balance-due-invalid"}),/cannot have payment details/);

  const receipt=db.transaction((input:any)=>recordRentalPayment(db,input))({rental_identification:1,entity_identification:1,payment_type:"rental_receipt",amount_cents:79631,
    transaction_date:"2027-01-15",payment_method:"e-transfer",transaction_reference:"actual-confirmed-ref",idempotency_key:"actual-receipt-79631"});
  const journalCountBeforeResolve=Number((db.prepare("SELECT COUNT(*) n FROM journal_entries").get() as any).n);
  const resolve=db.transaction((input:any)=>resolveConfirmedRentalPaymentReconciliation(db,input));
  assert.throws(()=>resolve({rental_identification:1,reconciliation_identification:due.identification,payment_identification:receipt.identification+100,reason:"Match actual payment"}),/existing posted dated payment/);
  const resolved=resolve({rental_identification:1,reconciliation_identification:due.identification,payment_identification:receipt.identification,reason:"Match actual payment details"});
  assert.equal(resolved.status,"resolved");
  assert.equal(Number(resolved.resolution_payment_identification),Number(receipt.identification));
  assert.equal(Number((db.prepare("SELECT COUNT(*) n FROM journal_entries").get() as any).n),journalCountBeforeResolve,"linking does not add a journal beyond the dated payment workflow");
  assert.equal(resolve({rental_identification:1,reconciliation_identification:due.identification,payment_identification:receipt.identification,reason:"Retry same match"}).status,"resolved");
  db.close();
});

test("management balance snapshots reduce only by explicitly linked confirmed partial receipts",()=>{
  const {db}=setup();
  const record=db.transaction((input:any)=>recordConfirmedUnreconciledRentalPayment(db,input));
  const due=record({rental_identification:1,confirmation_type:"balance_due",payment_type:"rental_receipt",amount_cents:79631,
    notes:"Owner-confirmed management balance, not posted receivable",idempotency_key:"management-due-79631"});
  const partial={rental_identification:1,confirmation_type:"payment_amount",payment_type:"rental_receipt",amount_cents:25000,
    confirmed_transaction_date:"2026-12-25",confirmed_payment_method:"",confirmed_reference:"",applies_to_reconciliation_identification:due.identification,
    notes:"Confirmed partial receipt applied to management balance; bank details unknown",idempotency_key:"management-partial-25000"};
  const first=record(partial),retry=record({...partial});
  assert.equal(first.identification,retry.identification);
  const rows=db.prepare("SELECT * FROM rental_payment_reconciliations WHERE rental_identification=1 ORDER BY identification").all() as any[];
  const summary=summarizeUnreconciledRentalConfirmations(rows,null);
  assert.equal(summary.managementBalanceSnapshotCents,79631);
  assert.equal(summary.managementBalancePaymentsCents,25000);
  assert.equal(summary.managementBalanceRemainingCents,54631);
  assert.equal(summary.renterDueAfterConfirmedReceiptsCents,54631);
  const postedArSummary=summarizeUnreconciledRentalConfirmations(rows,12500);
  assert.equal(postedArSummary.rentalReceiptCents,0,"a management-linked receipt is not allocated to posted contract A/R");
  assert.equal(postedArSummary.renterDueAfterConfirmedReceiptsCents,12500,"the linked payment does not reduce a separate posted receivable");
  assert.equal(getLedgerAccountBalanceCents(db,"1100",1,1),0,"a management balance does not create posted A/R");
  assert.equal(getLedgerAccountBalanceCents(db,"1000",1),0,"a confirmation does not create cash");
  assert.equal((db.prepare("SELECT COUNT(*) n FROM rental_payments").get() as any).n,0);
  assert.equal((db.prepare("SELECT COUNT(*) n FROM journal_entries").get() as any).n,0);
  record({rental_identification:1,confirmation_type:"payment_amount",payment_type:"rental_receipt",amount_cents:54631,
    applies_to_reconciliation_identification:due.identification,notes:"Synthetic later confirmed payment",idempotency_key:"management-partial-remainder"});
  assert.equal(record({...partial}).identification,first.identification,"an identical retry remains idempotent after the linked balance is fully allocated");
  assert.equal(summarizeUnreconciledRentalConfirmations(db.prepare("SELECT * FROM rental_payment_reconciliations WHERE rental_identification=1 ORDER BY identification").all() as any[],null).managementBalanceRemainingCents,0);
  assert.throws(()=>record({rental_identification:1,confirmation_type:"payment_amount",payment_type:"rental_receipt",amount_cents:54632,
    applies_to_reconciliation_identification:due.identification,notes:"Exceeds management balance",idempotency_key:"management-over-alloc"}),/cannot exceed/);
  assert.throws(()=>record({rental_identification:1,confirmation_type:"payment_amount",payment_type:"rental_receipt",amount_cents:100,
    applies_to_reconciliation_identification:999,notes:"Wrong balance",idempotency_key:"management-wrong-target"}),/open confirmed balance/);
  db.close();
});

test("confirmed rental receipts reduce only the renter-facing due view while deposits, refunds, balance due, and posted AR stay separate", () => {
  const rows=[
    {status:"confirmed_unreconciled",confirmation_type:"payment_amount",payment_type:"rental_receipt",amount_cents:290000},
    {status:"confirmed_unreconciled",confirmation_type:"payment_amount",payment_type:"deposit_receipt",amount_cents:70000},
    {status:"confirmed_unreconciled",confirmation_type:"payment_amount",payment_type:"rental_refund",amount_cents:10000},
    {status:"confirmed_unreconciled",confirmation_type:"payment_amount",payment_type:"deposit_refund",amount_cents:5000},
    {status:"confirmed_unreconciled",confirmation_type:"balance_due",payment_type:"rental_receipt",amount_cents:79631},
    {status:"resolved",confirmation_type:"payment_amount",payment_type:"rental_receipt",amount_cents:50000},
  ];
  const summary=summarizeUnreconciledRentalConfirmations(rows,290000);
  assert.equal(summary.renterDueAfterConfirmedReceiptsCents,10000,"confirmed rental refunds increase the renter-facing due amount");
  assert.equal(summary.rentalReceiptCents,290000);
  assert.equal(summary.rentalRefundCents,10000);
  assert.equal(summary.depositReceiptCents,70000);
  assert.equal(summary.confirmedBalanceDueCents,79631);
  assert.equal(summary.confirmedPaymentCents,375000,"all confirmed payment amounts are displayed while rent refunds increase only renter balance");
  assert.equal(summarizeUnreconciledRentalConfirmations(rows,null).renterDueAfterConfirmedReceiptsCents,79631,"without a posted contract, the management-confirmed due remains separately visible");
});

test("recognition allocates switched rental revenue by service days and vehicle", () => {
  const {db}=setup();
  db.prepare("INSERT INTO cars(identification,name) VALUES (2,'Replacement car')").run();
  db.exec("ALTER TABLE rentals ADD COLUMN vehicle_assignments_json TEXT NOT NULL DEFAULT '[]'");
  db.prepare("UPDATE rentals SET start_date='2027-01-01',end_date='2027-01-11',contract_amount_cents=100000,vehicle_assignments_json=? WHERE identification=1")
    .run(JSON.stringify([
      {vehicle_identification:1,start_date:"2027-01-01",end_date:"2027-01-05"},
      {vehicle_identification:2,start_date:"2027-01-05",end_date:"2027-01-11"},
    ]));
  db.prepare("DELETE FROM rental_contract_terms WHERE rental_identification=1").run();
  db.prepare("INSERT INTO rental_contract_terms(rental_identification,effective_date,service_start_date,service_end_date,amount_cents,adjustment_reason) VALUES (1,'2027-01-01','2027-01-01','2027-01-11',100000,'test')").run();
  const rental=db.prepare("SELECT * FROM rentals WHERE identification=1").get() as any;
  postRentalRecognitionThrough(db,rental,"2027-01-11");
  const rows=db.prepare(`SELECT jl.vehicle_identification,SUM(jl.credit_cents-jl.debit_cents) AS cents FROM journal_lines jl JOIN journal_entries je ON je.identification=jl.journal_entry_identification JOIN accounts a ON a.identification=jl.account_identification WHERE a.code='4000' AND jl.rental_identification=1 GROUP BY jl.vehicle_identification ORDER BY jl.vehicle_identification`).all() as any[];
  assert.deepEqual(rows.map((row)=>[row.vehicle_identification,row.cents]),[[1,40000],[2,60000]]);
  assert.equal(rows.reduce((sum,row)=>sum+row.cents,0),100000);
  db.close();
});

test("switched recognition allocates rounding residual deterministically and holds invalid history", () => {
  const {db}=setup();
  db.prepare("INSERT INTO cars(identification,name) VALUES (2,'Replacement car')").run();
  db.exec("ALTER TABLE rentals ADD COLUMN vehicle_assignments_json TEXT NOT NULL DEFAULT '[]'");
  db.prepare("UPDATE rentals SET start_date='2027-01-01',end_date='2027-01-04',contract_amount_cents=10001,vehicle_assignments_json=? WHERE identification=1")
    .run(JSON.stringify([
      {vehicle_identification:1,start_date:"2027-01-01",end_date:"2027-01-02"},
      {vehicle_identification:2,start_date:"2027-01-02",end_date:"2027-01-04"},
    ]));
  db.prepare("DELETE FROM rental_contract_terms WHERE rental_identification=1").run();
  db.prepare("INSERT INTO rental_contract_terms(rental_identification,effective_date,service_start_date,service_end_date,amount_cents,adjustment_reason) VALUES (1,'2027-01-01','2027-01-01','2027-01-04',10001,'test')").run();
  let rental=db.prepare("SELECT * FROM rentals WHERE identification=1").get() as any;
  postRentalRecognitionThrough(db,rental,"2027-01-04");
  let rows=db.prepare(`SELECT jl.vehicle_identification,SUM(jl.credit_cents-jl.debit_cents) AS cents FROM journal_lines jl JOIN journal_entries je ON je.identification=jl.journal_entry_identification JOIN accounts a ON a.identification=jl.account_identification WHERE a.code='4000' AND jl.rental_identification=1 GROUP BY jl.vehicle_identification ORDER BY jl.vehicle_identification`).all() as any[];
  assert.deepEqual(rows.map((row)=>[row.vehicle_identification,row.cents]),[[1,3334],[2,6667]]);
  assert.equal(rows.reduce((sum,row)=>sum+row.cents,0),10001);

  db.prepare("UPDATE rentals SET vehicle_assignments_json='not-json' WHERE identification=1").run();
  rental=db.prepare("SELECT * FROM rentals WHERE identification=1").get() as any;
  postRentalRecognitionThrough(db,rental,"2027-02-01");
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM accounting_review_flags WHERE source_type='rental' AND source_identification=1 AND status='open' AND reason LIKE 'Invalid vehicle assignment%' ").get() as any).n,1);
  db.close();
});

test("changing an already-recognized vehicle assignment reclassifies revenue without rewriting history", () => {
  const {db}=setup();
  db.prepare("INSERT INTO cars(identification,name) VALUES (2,'Replacement car')").run();
  db.exec("ALTER TABLE rentals ADD COLUMN vehicle_assignments_json TEXT NOT NULL DEFAULT '[]'");
  db.prepare("UPDATE rentals SET start_date='2027-01-01',end_date='2027-01-11',contract_amount_cents=100000 WHERE identification=1").run();
  db.prepare("DELETE FROM rental_contract_terms WHERE rental_identification=1").run();
  db.prepare("INSERT INTO rental_contract_terms(rental_identification,effective_date,service_start_date,service_end_date,amount_cents,adjustment_reason) VALUES (1,'2027-01-01','2027-01-01','2027-01-11',100000,'test')").run();
  let rental=db.prepare("SELECT * FROM rentals WHERE identification=1").get() as any;
  postRentalRecognitionThrough(db,rental,"2027-01-11");
  const original=db.prepare("SELECT identification FROM journal_entries WHERE source_type='rental_recognition' AND source_identification=1").get() as any;
  const originalLines=db.prepare("SELECT COUNT(*) AS n FROM journal_lines WHERE journal_entry_identification=?").get(original.identification) as any;

  db.prepare("UPDATE rentals SET vehicle_assignments_json=? WHERE identification=1").run(JSON.stringify([
    {vehicle_identification:1,start_date:"2027-01-01",end_date:"2027-01-05"},
    {vehicle_identification:2,start_date:"2027-01-05",end_date:"2027-01-11"},
  ]));
  rental=db.prepare("SELECT * FROM rentals WHERE identification=1").get() as any;
  postRentalRecognitionThrough(db,rental,"2027-01-11");

  assert.equal((db.prepare("SELECT status FROM journal_entries WHERE identification=?").get(original.identification) as any).status,"posted");
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM journal_lines WHERE journal_entry_identification=?").get(original.identification) as any).n,originalLines.n);
  const rows=db.prepare(`SELECT jl.vehicle_identification,SUM(jl.credit_cents-jl.debit_cents) AS cents FROM journal_lines jl JOIN journal_entries je ON je.identification=jl.journal_entry_identification JOIN accounts a ON a.identification=jl.account_identification WHERE a.code='4000' AND jl.rental_identification=1 AND substr(je.entry_date,1,7)='2027-01' GROUP BY jl.vehicle_identification ORDER BY jl.vehicle_identification`).all() as any[];
  assert.deepEqual(rows.map((row)=>[row.vehicle_identification,row.cents]),[[1,40000],[2,60000]]);
  assert.equal(rows.reduce((sum,row)=>sum+row.cents,0),100000);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM journal_entries WHERE source_type='rental_recognition' AND source_identification=1").get() as any).n,2);
  db.close();
});

test("negative assignment contract adjustment reduces a vehicle without skipping the month", () => {
  const {db}=setup();
  db.prepare("INSERT INTO cars(identification,name) VALUES (2,'Replacement car')").run();
  db.exec("ALTER TABLE rentals ADD COLUMN vehicle_assignments_json TEXT NOT NULL DEFAULT '[]'");
  db.prepare("UPDATE rentals SET start_date='2027-01-01',end_date='2027-01-11',contract_amount_cents=20000,vehicle_assignments_json=? WHERE identification=1")
    .run(JSON.stringify([
      {vehicle_identification:1,start_date:"2027-01-01",end_date:"2027-01-05"},
      {vehicle_identification:2,start_date:"2027-01-05",end_date:"2027-01-11"},
    ]));
  db.prepare("DELETE FROM rental_contract_terms WHERE rental_identification=1").run();
  db.prepare("INSERT INTO rental_contract_terms(rental_identification,effective_date,service_start_date,service_end_date,amount_cents,adjustment_reason) VALUES (1,'2027-01-01','2027-01-01','2027-01-11',100000,'base')").run();
  let rental=db.prepare("SELECT * FROM rentals WHERE identification=1").get() as any;
  postRentalRecognitionThrough(db,rental,"2027-01-11");
  const originalCount=(db.prepare("SELECT COUNT(*) AS n FROM journal_entries WHERE source_type='rental_recognition' AND source_identification=1").get() as any).n;
  db.prepare("INSERT INTO rental_contract_terms(rental_identification,effective_date,service_start_date,service_end_date,amount_cents,adjustment_reason) VALUES (1,'2027-01-11','2027-01-05','2027-01-11',-80000,'Refund adjustment')").run();
  rental=db.prepare("SELECT * FROM rentals WHERE identification=1").get() as any;
  postRentalRecognitionThrough(db,rental,"2027-01-11");

  const rows=db.prepare(`SELECT jl.vehicle_identification,SUM(jl.credit_cents-jl.debit_cents) AS cents FROM journal_lines jl JOIN journal_entries je ON je.identification=jl.journal_entry_identification JOIN accounts a ON a.identification=jl.account_identification WHERE a.code='4000' AND jl.rental_identification=1 AND substr(je.entry_date,1,7)='2027-01' GROUP BY jl.vehicle_identification ORDER BY jl.vehicle_identification`).all() as any[];
  assert.deepEqual(rows.map((row)=>[row.vehicle_identification,row.cents]),[[1,40000],[2,-20000]]);
  assert.equal(rows.reduce((sum,row)=>sum+row.cents,0),20000);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM journal_entries WHERE source_type='rental_recognition' AND source_identification=1").get() as any).n,originalCount+1);
  assert.equal(getLedgerAccountBalanceCents(db,"4000",1,1),-20000);
  db.close();
});

test("expense accrual creates AP; multiple dated payments reduce AP and shareholder funding is a liability", () => {
  const {db}=setup();
  const expense=db.prepare("SELECT * FROM expenses WHERE identification=1").get() as any;
  postExpenseAccrual(db,expense);
  assert.equal(getLedgerAccountBalanceCents(db,"2000",1),-10000);
  recordExpensePayment(db,{expense_identification:1,entity_identification:1,amount_cents:4000,transaction_date:"2027-01-10",payment_method:"e-transfer",funding_source:"shareholder_loan",idempotency_key:"e1"});
  recordExpensePayment(db,{expense_identification:1,entity_identification:1,amount_cents:6000,transaction_date:"2027-01-11",payment_method:"bank transfer",funding_source:"business_account",idempotency_key:"e2"});
  assert.equal(getLedgerAccountBalanceCents(db,"2000",1),0);
  assert.equal(getLedgerAccountBalanceCents(db,"2400",1),-4000);
  assert.equal(getLedgerAccountBalanceCents(db,"5000",1),10000);
  const totals=db.prepare(`SELECT COUNT(*) AS count FROM journal_entries`).get() as any;
  assert.equal(totals.count,3);
  db.close();
});

test("editing an accrued expense reverses and reposts it without deleting payment history",()=>{
  const {db}=setup();
  let expense=db.prepare("SELECT * FROM expenses WHERE identification=1").get() as any;
  postExpenseAccrual(db,expense);
  recordExpensePayment(db,{expense_identification:1,entity_identification:1,amount_cents:2500,transaction_date:"2027-01-10",payment_method:"bank transfer",funding_source:"business_account",idempotency_key:"expense-edit-history"});
  const originalAccrual=db.prepare("SELECT identification FROM journal_entries WHERE source_type='expense' AND source_identification=1 AND status='posted'").get() as any;
  reverseActiveSourceJournals(db,"expense",1,"2027-01-12","Expense edited");
  db.prepare("UPDATE expenses SET amount=125,accounting_version=2 WHERE identification=1").run();
  expense=db.prepare("SELECT * FROM expenses WHERE identification=1").get() as any;
  postExpenseAccrual(db,expense,"2027-01-12");
  const payment=(db.prepare("SELECT * FROM expense_payments WHERE expense_identification=1 AND status='posted'").get() as any);
  assert.equal(payment.amount_cents,2500);
  assert.equal((db.prepare("SELECT status FROM journal_entries WHERE identification=?").get(originalAccrual.identification) as any).status,"posted");
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM journal_entries WHERE reverses_entry_identification=? AND status='reversal'").get(originalAccrual.identification) as any).n,1);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM journal_entries WHERE source_type='expense' AND source_identification=1 AND source_version=2 AND status='posted'").get() as any).n,1);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM journal_entries WHERE source_type='expense_payment'").get() as any).n,1);
  db.close();
});

test("pending payments are stored without changing cash or revenue", () => {
  const {db}=setup();
  const payment=recordRentalPayment(db,{rental_identification:1,entity_identification:1,payment_type:"rental_receipt",amount_cents:10000,transaction_date:"2026-12-20",payment_method:"credit card",idempotency_key:"pending1",status:"pending"}) as any;
  assert.equal(payment.status,"pending");
  assert.equal(getLedgerAccountBalanceCents(db,"1000",1),0);
  assert.equal(getLedgerAccountBalanceCents(db,"2100",1),0);
  db.close();
});

test("refundable deposits remain liabilities; refunds and documented retention reduce the liability", () => {
  const {db}=setup();
  recordRentalPayment(db,{rental_identification:1,entity_identification:1,payment_type:"deposit_receipt",amount_cents:50000,transaction_date:"2026-12-20",payment_method:"e-transfer",idempotency_key:"d1"});
  recordRentalPayment(db,{rental_identification:1,entity_identification:1,payment_type:"deposit_refund",amount_cents:10000,transaction_date:"2026-12-30",payment_method:"e-transfer",idempotency_key:"d2"});
  recordRentalPayment(db,{rental_identification:1,entity_identification:1,payment_type:"deposit_retained",amount_cents:5000,transaction_date:"2027-04-01",payment_method:"journal",idempotency_key:"d3",notes:"Documented damage deduction"});
  assert.equal(getLedgerAccountBalanceCents(db,"2200",1,1),-35000);
  assert.equal(getLedgerAccountBalanceCents(db,"4100",1,1),-5000);
  assert.equal(getLedgerAccountBalanceCents(db,"4000",1,1),0);
  db.close();
});

test("voiding a posted receipt uses a balanced reversal and preserves the original journal", () => {
  const {db}=setup();
  const payment=recordRentalPayment(db,{rental_identification:1,entity_identification:1,payment_type:"rental_receipt",amount_cents:25000,transaction_date:"2026-12-20",payment_method:"cash",idempotency_key:"void-receipt"}) as any;
  assert.equal(getLedgerAccountBalanceCents(db,"1000",1),25000);
  reverseActiveSourceJournals(db,"rental_payment",payment.identification,"2026-12-21","Duplicate receipt");
  assert.equal(getLedgerAccountBalanceCents(db,"1000",1),0);
  const entries=db.prepare("SELECT identification,status,reverses_entry_identification FROM journal_entries ORDER BY identification").all() as any[];
  assert.equal(entries.length,2);
  assert.equal(entries[0].status,"posted");
  assert.equal(entries[1].status,"reversal");
  assert.equal(entries[1].reverses_entry_identification,entries[0].identification);
  db.close();
});
