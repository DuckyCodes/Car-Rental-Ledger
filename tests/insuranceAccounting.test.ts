import assert from "node:assert/strict";
import test from "node:test";
import Database from "better-sqlite3";
import { getLedgerAccountBalanceCents, installAccountingSchema, postExpenseAccrual, recordExpensePayment, recordInsuranceReimbursement, reverseActiveSourceJournals, voidInsuranceReimbursement } from "../server/accounting";
import { insuranceBackupTables, installInsuranceSchema } from "../server/insuranceSchema";

function setup() {
  const db=new Database(":memory:");
  db.pragma("foreign_keys = ON");
  db.exec(`CREATE TABLE cars(identification INTEGER PRIMARY KEY,name TEXT NOT NULL);
    CREATE TABLE rentals(identification INTEGER PRIMARY KEY,vehicle_identification INTEGER,renter TEXT,start_date TEXT,end_date TEXT);
    CREATE TABLE expenses(identification INTEGER PRIMARY KEY,vehicle_identification INTEGER,rental_identification INTEGER,date TEXT,category TEXT,description TEXT,amount REAL,treatment TEXT,receipt_path TEXT,notes TEXT,recurring_monthly INTEGER DEFAULT 0);
    CREATE TABLE valuations(identification INTEGER PRIMARY KEY,vehicle_identification INTEGER,market_value REAL);
    INSERT INTO cars VALUES(1,'Test vehicle');
    INSERT INTO rentals VALUES(1,1,'Monthly renter','2027-01-15','2027-02-14');`);
  installAccountingSchema(db); installInsuranceSchema(db);
  return db;
}

function addCompanyInsurance(db:Database.Database, expected=150000) {
  const accountId=(db.prepare("SELECT identification FROM accounts WHERE code='5000'").get() as any).identification;
  db.prepare(`INSERT INTO expenses(identification,vehicle_identification,rental_identification,date,category,description,amount,treatment,entity_identification,account_identification,accounting_review_status)
    VALUES(2,1,1,'2027-01-15','Insurance — fixed','Monthly policy',1500,'operating',1,?,'confirmed')`).run(accountId);
  const expense=db.prepare("SELECT * FROM expenses WHERE identification=2").get() as any;
  postExpenseAccrual(db,expense);
  db.prepare(`INSERT INTO insurance_records(vehicle_identification,rental_identification,period_start,period_end,coverage_start,coverage_end,provider,amount_cents,responsibility,actual_payer,recipient,reimbursement_expected_cents,expense_identification)
    VALUES(1,1,'2027-01-15','2027-02-14','2027-01-15','2027-02-14','Test insurer',150000,'company','Corporation','Test insurer',?,2)`).run(expected);
  return Number((db.prepare("SELECT last_insert_rowid() AS id").get() as any).id);
}

const reimbursement=(insuranceId:number,amount:number,date:string,key:string)=>({insurance_identification:insuranceId,amount_cents:amount,transaction_date:date,payment_method:"e-transfer",transaction_reference:key,idempotency_key:key});

test("company-paid insurance posts expense, AP and the later cash payment",()=>{
  const db=setup();
  const id=addCompanyInsurance(db);
  recordExpensePayment(db,{expense_identification:2,entity_identification:1,amount_cents:150000,transaction_date:"2027-01-20",payment_method:"bank transfer",funding_source:"business_account",idempotency_key:"insurance-premium"});
  assert.equal(getLedgerAccountBalanceCents(db,"5000",1),150000);
  assert.equal(getLedgerAccountBalanceCents(db,"2000",1),0);
  assert.equal(getLedgerAccountBalanceCents(db,"1000",1),-150000);
  assert.equal((db.prepare("SELECT expense_identification FROM insurance_records WHERE identification=?").get(id) as any).expense_identification,2);
  const unbalanced=db.prepare("SELECT COUNT(*) n FROM journal_entries je WHERE (SELECT SUM(debit_cents-credit_cents) FROM journal_lines WHERE journal_entry_identification=je.identification)!=0").get() as any;
  assert.equal(unbalanced.n,0); db.close();
});

test("company insurance with full reimbursement is a contra-expense, not rental revenue",()=>{
  const db=setup(); const id=addCompanyInsurance(db);
  recordExpensePayment(db,{expense_identification:2,entity_identification:1,amount_cents:150000,transaction_date:"2027-01-20",payment_method:"bank transfer",funding_source:"business_account",idempotency_key:"full-premium"});
  db.transaction(()=>recordInsuranceReimbursement(db,reimbursement(id,150000,"2027-03-01","full-r1")))();
  assert.equal(getLedgerAccountBalanceCents(db,"5000",1),0);
  assert.equal(getLedgerAccountBalanceCents(db,"4000",1),0);
  assert.equal(getLedgerAccountBalanceCents(db,"1000",1),0);
  assert.equal((db.prepare("SELECT COUNT(*) n FROM journal_entries WHERE source_type='insurance_reimbursement'").get() as any).n,1);
  db.close();
});

test("multiple partial reimbursements support late receipts, outstanding balance, duplicate prevention and void reversal",()=>{
  const db=setup(); const id=addCompanyInsurance(db,100000);
  recordExpensePayment(db,{expense_identification:2,entity_identification:1,amount_cents:150000,transaction_date:"2027-01-20",payment_method:"bank transfer",funding_source:"business_account",idempotency_key:"partial-premium"});
  const first=db.transaction(()=>recordInsuranceReimbursement(db,reimbursement(id,40000,"2027-02-20","partial-r1")))() as any;
  const second=db.transaction(()=>recordInsuranceReimbursement(db,reimbursement(id,35000,"2027-04-20","partial-r2")))() as any;
  assert.throws(()=>db.transaction(()=>recordInsuranceReimbursement(db,reimbursement(id,30000,"2027-05-01","too-much")))(),/outstanding expected balance/);
  assert.equal((db.prepare("SELECT 100000-COALESCE(SUM(amount_cents),0) outstanding FROM insurance_reimbursements WHERE insurance_identification=? AND status='posted'").get(id) as any).outstanding,25000);
  assert.throws(()=>db.transaction(()=>recordInsuranceReimbursement(db,reimbursement(id,1000,"2027-05-01","partial-r1")))());
  db.transaction(()=>voidInsuranceReimbursement(db,first.identification,"Duplicate receipt","2027-05-02"))();
  assert.equal(getLedgerAccountBalanceCents(db,"5000",1),115000);
  assert.equal(getLedgerAccountBalanceCents(db,"1000",1),-115000);
  assert.equal((db.prepare("SELECT status FROM insurance_reimbursements WHERE identification=?").get(first.identification) as any).status,"void");
  assert.equal((db.prepare("SELECT COUNT(*) n FROM insurance_reimbursement_audit WHERE reimbursement_identification=?").get(first.identification) as any).n,2);
  assert.equal((db.prepare("SELECT COUNT(*) n FROM journal_entries WHERE source_type='rental_recognition'").get() as any).n,0);
  assert.equal(second.transaction_date,"2027-04-20"); db.close();
});

test("unpaid insurance remains accounts payable until paid",()=>{
  const db=setup(); addCompanyInsurance(db,0);
  assert.equal(getLedgerAccountBalanceCents(db,"2000",1),-150000);
  assert.equal(getLedgerAccountBalanceCents(db,"1000",1),0); db.close();
});

test("shareholder-funded company insurance clears AP to shareholder payable, not corporate cash",()=>{
  const db=setup(); addCompanyInsurance(db,0);
  recordExpensePayment(db,{expense_identification:2,entity_identification:1,amount_cents:150000,transaction_date:"2027-01-20",payment_method:"personal card",funding_source:"shareholder_loan",idempotency_key:"shareholder-premium"});
  assert.equal(getLedgerAccountBalanceCents(db,"5000",1),150000);
  assert.equal(getLedgerAccountBalanceCents(db,"2000",1),0);
  assert.equal(getLedgerAccountBalanceCents(db,"2400",1),-150000);
  assert.equal(getLedgerAccountBalanceCents(db,"1000",1),0); db.close();
});

test("renter-direct insurance creates no expense, company receipt, or company journal",()=>{
  const db=setup();
  db.prepare(`INSERT INTO insurance_records(vehicle_identification,rental_identification,period_start,period_end,coverage_start,coverage_end,provider,amount_cents,responsibility,actual_payer,recipient,payment_status)
    VALUES(1,1,'2027-02-15','2027-03-14','2027-02-15','2027-03-14','Renter insurer',165000,'renter','Renter','Renter insurer','direct')`).run();
  assert.equal((db.prepare("SELECT COUNT(*) n FROM expenses WHERE category LIKE '%Insurance%'").get() as any).n,0);
  assert.equal((db.prepare("SELECT COUNT(*) n FROM journal_entries").get() as any).n,0);
  assert.equal(getLedgerAccountBalanceCents(db,"4000",1),0); db.close();
});

test("insurance migrations are repeat-safe and backup table round trip preserves records and reimbursement history",()=>{
  const db=setup(); const id=addCompanyInsurance(db);
  db.transaction(()=>recordInsuranceReimbursement(db,reimbursement(id,50000,"2027-03-01","backup-r1")))();
  const backupTables=[...insuranceBackupTables,"journal_entries","journal_lines"];
  const snapshot=Object.fromEntries(backupTables.map(table=>[table,db.prepare(`SELECT * FROM ${table}`).all()]));
  installInsuranceSchema(db); installInsuranceSchema(db);
  const clean=setup();
  const original=db.prepare("SELECT * FROM expenses WHERE identification=2").get() as any;
  clean.prepare(`INSERT INTO expenses(identification,vehicle_identification,rental_identification,date,category,description,amount,treatment,entity_identification,account_identification,accounting_review_status) VALUES(@identification,@vehicle_identification,@rental_identification,@date,@category,@description,@amount,@treatment,@entity_identification,@account_identification,@accounting_review_status)`).run(original);
  for(const table of backupTables) for(const row of snapshot[table] as any[]) {
    const columns=Object.keys(row); clean.prepare(`INSERT INTO ${table}(${columns.join(',')}) VALUES(${columns.map(c=>`@${c}`).join(',')})`).run(row);
  }
  assert.equal((clean.prepare("SELECT COUNT(*) n FROM insurance_records").get() as any).n,1);
  assert.equal((clean.prepare("SELECT COUNT(*) n FROM insurance_reimbursements").get() as any).n,1);
  assert.equal((clean.prepare("SELECT COUNT(*) n FROM insurance_reimbursement_audit").get() as any).n,1);
  assert.equal((clean.prepare("SELECT amount_cents FROM insurance_reimbursements").get() as any).amount_cents,50000);
  assert.equal(getLedgerAccountBalanceCents(clean,"5000",1),100000);
  db.close(); clean.close();
});

test("effective-dated PD Protect policy schema keeps premium, financing disclosures, and endorsement separate",()=>{
  const db=setup();
  const columns=new Set((db.prepare("PRAGMA table_info(vehicle_insurance_premiums)").all() as {name:string}[]).map(row=>row.name));
  for(const column of ["coverage_type","provider","underwriter","financing_provider","policy_expiry","policy_purchase_odometer_km","base_premium_cents","policy_fee_cents","total_policy_cost_cents","financed_principal_cents","financed_fees_cents","financing_term_months","annual_interest_rate_bps","apr_bps","total_cost_of_credit_cents","total_scheduled_payments_cents","monthly_installment_cents","rideshare_delivery_endorsement"])
    assert.ok(columns.has(column),`missing ${column}`);
  const row={vehicle_identification:1,policy_reference:"SYNTHETIC-PD-1",effective_start:"2026-12-18",effective_end:"2030-12-17",actual_monthly_premium_cents:7521,payment_frequency:"monthly",notes:"Scheduled only",actor_name:"Test",coverage_type:"pd_protect",provider:"Pitcher & Doyle Protect",underwriter:"Northbridge Insurance",financing_provider:"FIRST Insurance Funding of Canada",policy_expiry:"2030-12-17",base_premium_cents:276200,referral_fee_cents:0,policy_fee_cents:10000,total_policy_cost_cents:286200,financed_principal_cents:286200,financing_term_months:48,annual_interest_rate_bps:1099,apr_bps:1181,total_cost_of_credit_cents:72287,total_scheduled_payments_cents:358487,financing_effective_date:"2026-12-18",monthly_installment_cents:7521,rideshare_delivery_endorsement:"no"};
  db.prepare(`INSERT INTO vehicle_insurance_premiums(vehicle_identification,policy_reference,effective_start,effective_end,actual_monthly_premium_cents,payment_frequency,notes,actor_name,coverage_type,provider,underwriter,financing_provider,policy_expiry,base_premium_cents,referral_fee_cents,policy_fee_cents,total_policy_cost_cents,financed_principal_cents,financing_term_months,annual_interest_rate_bps,apr_bps,total_cost_of_credit_cents,total_scheduled_payments_cents,financing_effective_date,monthly_installment_cents,rideshare_delivery_endorsement) VALUES (@vehicle_identification,@policy_reference,@effective_start,@effective_end,@actual_monthly_premium_cents,@payment_frequency,@notes,@actor_name,@coverage_type,@provider,@underwriter,@financing_provider,@policy_expiry,@base_premium_cents,@referral_fee_cents,@policy_fee_cents,@total_policy_cost_cents,@financed_principal_cents,@financing_term_months,@annual_interest_rate_bps,@apr_bps,@total_cost_of_credit_cents,@total_scheduled_payments_cents,@financing_effective_date,@monthly_installment_cents,@rideshare_delivery_endorsement)`).run(row);
  installInsuranceSchema(db);
  const saved=db.prepare("SELECT * FROM vehicle_insurance_premiums WHERE policy_reference='SYNTHETIC-PD-1'").get() as any;
  assert.equal(saved.total_policy_cost_cents,286200);
  assert.equal(saved.total_scheduled_payments_cents,358487);
  assert.equal(saved.monthly_installment_cents*saved.financing_term_months-saved.total_scheduled_payments_cents,2521);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM expense_payments").get() as any).n,0);
  db.close();
});
