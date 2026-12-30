import type Database from "better-sqlite3";
import { postJournal, reverseActiveSourceJournals } from "./accounting";
import { isValidIsoDate } from "./dateValidation";

export function installCustomerReimbursementSchema(db: Database.Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS customer_reimbursement_receipts (
      identification INTEGER PRIMARY KEY,
      rental_identification INTEGER NOT NULL REFERENCES rentals(identification),
      entity_identification INTEGER NOT NULL REFERENCES accounting_entities(identification),
      amount_cents INTEGER NOT NULL CHECK(amount_cents>0),
      transaction_date TEXT NOT NULL,
      payment_method TEXT NOT NULL,
      receiving_bank TEXT NOT NULL,
      financial_account_identification INTEGER REFERENCES financial_accounts(identification),
      transaction_reference TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'posted' CHECK(status IN ('posted','void')),
      idempotency_key TEXT NOT NULL UNIQUE,
      void_reason TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS customer_reimbursement_allocations (
      identification INTEGER PRIMARY KEY,
      receipt_identification INTEGER NOT NULL REFERENCES customer_reimbursement_receipts(identification),
      allocation_type TEXT NOT NULL CHECK(allocation_type IN ('insurance','electricity')),
      amount_cents INTEGER NOT NULL CHECK(amount_cents>0),
      insurance_identification INTEGER REFERENCES insurance_records(identification),
      description TEXT NOT NULL DEFAULT '',
      CHECK((allocation_type='insurance' AND insurance_identification IS NOT NULL) OR
            (allocation_type='electricity' AND insurance_identification IS NULL))
    );
    CREATE INDEX IF NOT EXISTS customer_reimbursement_receipts_rental_idx ON customer_reimbursement_receipts(rental_identification,transaction_date,identification);
    CREATE INDEX IF NOT EXISTS customer_reimbursement_allocations_insurance_idx ON customer_reimbursement_allocations(insurance_identification,receipt_identification);
    CREATE TABLE IF NOT EXISTS customer_reimbursement_receipt_audit (
      identification INTEGER PRIMARY KEY,
      receipt_identification INTEGER NOT NULL REFERENCES customer_reimbursement_receipts(identification),
      action TEXT NOT NULL CHECK(action IN ('created','voided')),
      previous_payload TEXT,
      new_payload TEXT NOT NULL,
      reason TEXT NOT NULL DEFAULT '',
      recorded_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    INSERT OR IGNORE INTO schema_migrations(version,name) VALUES (114,'customer reimbursement receipts with split allocations');
  `);
}

type AllocationInput = { allocation_type: "insurance" | "electricity"; amount_cents: number; insurance_identification?: number | null; description?: string };

export function recordCustomerReimbursementReceipt(db: Database.Database, input: any) {
  const rentalId=Number(input.rental_identification), amount=Number(input.amount_cents);
  const date=String(input.transaction_date||""), method=String(input.payment_method||"").trim();
  const bank=String(input.receiving_bank||"").trim(), key=String(input.idempotency_key||"").trim();
  const transactionReference=String(input.transaction_reference||"").slice(0,120), notes=String(input.notes||"").slice(0,1000);
  const financialAccountId=input.financial_account_identification==null?null:Number(input.financial_account_identification);
  const allocations=input.allocations as AllocationInput[];
  if(!Number.isSafeInteger(rentalId)||rentalId<=0) throw new Error("Choose a valid rental");
  if(!Number.isSafeInteger(amount)||amount<=0) throw new Error("Receipt amount must be positive whole cents");
  if(!isValidIsoDate(date)) throw new Error("Enter the actual payment date");
  if(!method||method.length>60||!bank||bank.length>100) throw new Error("Enter the confirmed payment method and receiving bank");
  if(!key||key.length>120) throw new Error("Receipt request is missing an idempotency key");
  if(!Array.isArray(allocations)||allocations.length<1||allocations.length>10) throw new Error("Add one or more receipt allocations");
  const normalized=allocations.map((row)=>({allocation_type:row?.allocation_type,amount_cents:Number(row?.amount_cents),insurance_identification:row?.insurance_identification==null?null:Number(row.insurance_identification),description:String(row?.description||"").trim().slice(0,200)}));
  if(normalized.some((row)=>!['insurance','electricity'].includes(String(row.allocation_type))||!Number.isSafeInteger(row.amount_cents)||row.amount_cents<=0)) throw new Error("Receipt allocations must use supported categories and positive whole cents");
  if(normalized.reduce((sum,row)=>sum+row.amount_cents,0)!==amount) throw new Error("Receipt allocations must equal the total receipt exactly");
  if(normalized.some((row)=>row.allocation_type==='insurance'&&!row.insurance_identification)||normalized.some((row)=>row.allocation_type==='electricity'&&row.insurance_identification!=null)) throw new Error("Insurance allocations need an insurance record; electricity allocations cannot use one");
  const insuranceIds=normalized.filter((row)=>row.allocation_type==='insurance').map((row)=>row.insurance_identification);
  if(new Set(insuranceIds).size!==insuranceIds.length) throw new Error("Use one insurance allocation per insurance record");

  const prior=db.prepare("SELECT * FROM customer_reimbursement_receipts WHERE idempotency_key=?").get(key) as any;
  if(prior) {
    const oldAllocations=db.prepare("SELECT allocation_type,amount_cents,insurance_identification,description FROM customer_reimbursement_allocations WHERE receipt_identification=? ORDER BY identification").all(prior.identification) as any[];
    const same=Number(prior.rental_identification)===rentalId&&Number(prior.amount_cents)===amount&&prior.transaction_date===date&&prior.payment_method===method&&prior.receiving_bank===bank&&
      Number(prior.financial_account_identification||0)===Number(financialAccountId||0)&&prior.transaction_reference===transactionReference&&prior.notes===notes&&
      oldAllocations.length===normalized.length&&oldAllocations.every((row,index)=>row.allocation_type===normalized[index].allocation_type&&Number(row.amount_cents)===normalized[index].amount_cents&&Number(row.insurance_identification||0)===Number(normalized[index].insurance_identification||0)&&row.description===normalized[index].description);
    if(!same) throw new Error("This idempotency key is already used for a different receipt");
    return {receipt:prior,allocations:oldAllocations,replayed:true};
  }

  const rental=db.prepare("SELECT * FROM rentals WHERE identification=? AND deleted_at IS NULL").get(rentalId) as any;
  if(!rental||!rental.entity_identification||rental.accounting_review_status!=="confirmed") throw new Error("A confirmed rental and accounting entity are required");
  for(const row of normalized) if(row.allocation_type==='insurance') {
    const insurance=db.prepare("SELECT * FROM insurance_records WHERE identification=? AND rental_identification=?").get(row.insurance_identification,rentalId) as any;
    if(!insurance||row.amount_cents>Number(insurance.reimbursement_expected_cents||0)) throw new Error("The insurance allocation must match an existing reimbursement record and cannot exceed its confirmed amount");
    const already=Number((db.prepare(`SELECT
      COALESCE((SELECT SUM(ir.amount_cents) FROM insurance_reimbursements ir WHERE ir.insurance_identification=? AND ir.status='posted'),0)+
      COALESCE((SELECT SUM(a.amount_cents) FROM customer_reimbursement_allocations a JOIN customer_reimbursement_receipts r ON r.identification=a.receipt_identification WHERE a.insurance_identification=? AND r.status='posted'),0) AS total`).get(row.insurance_identification,row.insurance_identification) as any).total);
    if(already+row.amount_cents>Number(insurance.reimbursement_expected_cents||0)) throw new Error("Insurance allocation exceeds its outstanding reimbursement balance");
  }
  if(financialAccountId!=null&&!db.prepare("SELECT 1 FROM financial_accounts f JOIN accounts a ON a.identification=f.ledger_account_identification WHERE f.identification=? AND f.entity_identification=? AND f.active=1 AND f.account_kind IN ('cash','bank') AND a.account_type='asset'").get(financialAccountId,rental.entity_identification)) throw new Error("Choose an active cash or bank account for this accounting entity");
  const accountCode=financialAccountId==null?"1000":String((db.prepare("SELECT a.code FROM financial_accounts f JOIN accounts a ON a.identification=f.ledger_account_identification WHERE f.identification=?").get(financialAccountId) as any).code);
  const inserted=db.prepare(`INSERT INTO customer_reimbursement_receipts
    (rental_identification,entity_identification,amount_cents,transaction_date,payment_method,receiving_bank,financial_account_identification,transaction_reference,idempotency_key,notes)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).run(rentalId,rental.entity_identification,amount,date,method,bank,financialAccountId,transactionReference,key,notes);
  const receiptId=Number(inserted.lastInsertRowid);
  const insertAllocation=db.prepare("INSERT INTO customer_reimbursement_allocations(receipt_identification,allocation_type,amount_cents,insurance_identification,description) VALUES (?,?,?,?,?)");
  for(const row of normalized) insertAllocation.run(receiptId,row.allocation_type,row.amount_cents,row.insurance_identification,row.description);
  const vehicleId=Number(rental.vehicle_identification||0)||null;
  postJournal(db,{entityId:Number(rental.entity_identification),date,memo:`Customer reimbursement receipt · Rental #${rentalId}`,sourceType:"customer_reimbursement_receipt",sourceId:receiptId,idempotencyKey:`customer-reimbursement-receipt:${receiptId}:v1`,lines:[
    {accountCode,debitCents:amount,creditCents:0,vehicleId,rentalId},
    {accountCode:"2220",debitCents:0,creditCents:amount,vehicleId,rentalId},
  ]});
  const receipt=db.prepare("SELECT * FROM customer_reimbursement_receipts WHERE identification=?").get(receiptId) as any;
  const saved=db.prepare("SELECT * FROM customer_reimbursement_allocations WHERE receipt_identification=? ORDER BY identification").all(receiptId) as any[];
  db.prepare("INSERT INTO customer_reimbursement_receipt_audit(receipt_identification,action,new_payload) VALUES (?,'created',?)").run(receiptId,JSON.stringify({receipt,allocations:saved}));
  return {receipt,allocations:saved,replayed:false};
}

export function voidCustomerReimbursementReceipt(db:Database.Database,receiptId:number,reason:string,reversalDate:string){
  const receipt=db.prepare("SELECT * FROM customer_reimbursement_receipts WHERE identification=?").get(receiptId) as any;
  if(!receipt) throw new Error("Customer reimbursement receipt was not found");
  if(receipt.status==='void') throw new Error("Customer reimbursement receipt is already void");
  if(!String(reason||"").trim()) throw new Error("Enter a reason for voiding this receipt");
  if(!isValidIsoDate(reversalDate)) throw new Error("Enter a valid reversal date");
  reverseActiveSourceJournals(db,"customer_reimbursement_receipt",receiptId,reversalDate,String(reason).trim());
  db.prepare("UPDATE customer_reimbursement_receipts SET status='void',void_reason=? WHERE identification=?").run(String(reason).trim().slice(0,1000),receiptId);
  const after=db.prepare("SELECT * FROM customer_reimbursement_receipts WHERE identification=?").get(receiptId) as any;
  db.prepare("INSERT INTO customer_reimbursement_receipt_audit(receipt_identification,action,previous_payload,new_payload,reason) VALUES (?,'voided',?,?,?)").run(receiptId,JSON.stringify(receipt),JSON.stringify(after),String(reason).trim().slice(0,1000));
  return after;
}

export const customerReimbursementBackupTables=["customer_reimbursement_receipts","customer_reimbursement_allocations","customer_reimbursement_receipt_audit"] as const;
