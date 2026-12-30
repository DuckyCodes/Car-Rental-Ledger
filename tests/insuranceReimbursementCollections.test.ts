import assert from "node:assert/strict";
import test from "node:test";
import Database from "better-sqlite3";
import { installAccountingSchema } from "../server/accounting";
import { installInsuranceSchema, insuranceBackupTables } from "../server/insuranceSchema";
import {
  confirmInsuranceReimbursementReceipt,
  confirmOwnerInsuranceReimbursementObligation,
  getInsuranceReimbursementCollection,
  matchInsuranceReimbursementReceipt,
  saveInsuranceReimbursementCollectionPlan,
  voidInsuranceReimbursementReceiptConfirmation,
} from "../server/insuranceReimbursementCollections";

function fixture() {
  const db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  db.exec(`CREATE TABLE cars(identification INTEGER PRIMARY KEY,name TEXT NOT NULL);
    CREATE TABLE rentals(identification INTEGER PRIMARY KEY,vehicle_identification INTEGER NOT NULL REFERENCES cars(identification));
    CREATE TABLE expenses(identification INTEGER PRIMARY KEY,amount REAL NOT NULL DEFAULT 0,deleted_at TEXT);`);
  installAccountingSchema(db);
  installInsuranceSchema(db);
  db.prepare("INSERT INTO cars(identification,name) VALUES(1,'Synthetic vehicle')").run();
  db.prepare("INSERT INTO rentals(identification,vehicle_identification) VALUES(1,1)").run();
  db.prepare(`INSERT INTO insurance_records(identification,vehicle_identification,rental_identification,period_start,period_end,coverage_start,coverage_end,amount_cents,responsibility,actual_payer,reimbursement_expected_cents)
    VALUES(1,1,1,'2027-01-01','2027-01-31','2027-01-01','2027-01-31',60000,'renter','Renter directly to insurer',53703)`).run();
  return db;
}

const confirm = (db: Database.Database) => confirmOwnerInsuranceReimbursementObligation(db, {
  insurance_identification: 1, amount_cents: 53703, idempotency_key: "synthetic-owner-confirmation",
  reason: "Synthetic owner-confirmed reimbursement obligation", actor_name: "Synthetic owner",
});

test("owner-confirmed obligation is idempotent and does not alter policy, cash, A/R, or journals", () => {
  const db = fixture();
  try {
    const result = confirm(db);
    assert.equal(result.replayed, false);
    assert.equal(result.obligation.remaining_amount_cents, 53703);
    assert.equal(confirm(db).replayed, true);
    const policy = db.prepare("SELECT responsibility,actual_payer,payment_status,reimbursement_expected_cents FROM insurance_records WHERE identification=1").get() as any;
    assert.deepEqual(policy, { responsibility: "renter", actual_payer: "Renter directly to insurer", payment_status: "unpaid", reimbursement_expected_cents: 53703 });
    assert.equal((db.prepare("SELECT COUNT(*) n FROM journal_entries").get() as any).n, 0);
    assert.equal((db.prepare("SELECT COUNT(*) n FROM insurance_reimbursements").get() as any).n, 0);
    assert.equal((db.prepare("SELECT COUNT(*) n FROM rental_payments").get() as any).n, 0);
    assert.throws(() => confirmOwnerInsuranceReimbursementObligation(db, { insurance_identification: 1, amount_cents: 53704, idempotency_key: "synthetic-too-large", reason: "Synthetic over expected amount" }), /cannot exceed/);
  } finally { db.close(); }
});

test("owner obligation balance includes an existing linked legacy reimbursement expense once", () => {
  const db = fixture();
  try {
    db.prepare("INSERT INTO expenses(identification,amount) VALUES(1,100)").run();
    db.prepare("UPDATE insurance_records SET reimbursement_expense_identification=1 WHERE identification=1").run();
    const { obligation } = confirm(db);
    assert.equal(obligation.paid_amount_cents, 10000);
    assert.equal(obligation.remaining_amount_cents, 43703);
    assert.equal((db.prepare("SELECT COUNT(*) n FROM insurance_reimbursements").get() as any).n, 0);
    assert.equal((db.prepare("SELECT COUNT(*) n FROM journal_entries").get() as any).n, 0);
  } finally { db.close(); }
});

test("partial and full confirmed receipts reduce collection separately from bank matching and are idempotent", () => {
  const db = fixture();
  try {
    const { obligation } = confirm(db);
    const partial = confirmInsuranceReimbursementReceipt(db, { obligation_identification: obligation.identification, amount_cents: 20000, idempotency_key: "synthetic-partial", notes: "No date or method asserted" });
    assert.equal(partial.obligation.remaining_amount_cents, 33703);
    assert.equal(partial.confirmation.status, "confirmed_unreconciled");
    assert.equal(partial.confirmation.confirmed_transaction_date, null);
    assert.equal(partial.confirmation.confirmed_payment_method, "");
    assert.equal(confirmInsuranceReimbursementReceipt(db, { obligation_identification: obligation.identification, amount_cents: 20000, idempotency_key: "synthetic-partial", notes: "No date or method asserted" }).replayed, true);
    const full = confirmInsuranceReimbursementReceipt(db, { obligation_identification: obligation.identification, amount_cents: 33703, idempotency_key: "synthetic-final" });
    assert.equal(full.obligation.remaining_amount_cents, 0);
    assert.equal(full.obligation.receipt_confirmations.length, 2);
    assert.equal(full.obligation.receipt_confirmations.filter((item: any) => item.status === "confirmed_unreconciled").length, 2);
    assert.equal((db.prepare("SELECT COUNT(*) n FROM journal_entries").get() as any).n, 0);
    assert.equal((db.prepare("SELECT COUNT(*) n FROM insurance_reimbursements").get() as any).n, 0);
  } finally { db.close(); }
});

test("existing posted reimbursement can match a confirmed receipt without another payment or journal", () => {
  const db = fixture();
  try {
    const { obligation } = confirm(db);
    const entityId = Number(db.prepare("INSERT INTO accounting_entities(name,entity_type) VALUES('Synthetic entity','corporation')").run().lastInsertRowid);
    const confirmation = confirmInsuranceReimbursementReceipt(db, { obligation_identification: obligation.identification, amount_cents: 10000, confirmed_transaction_date: "2027-01-10", confirmed_payment_method: "bank transfer", confirmed_reference: "synthetic-reference", idempotency_key: "synthetic-match" });
    const wrongReferenceId = Number(db.prepare(`INSERT INTO insurance_reimbursements(insurance_identification,entity_identification,amount_cents,transaction_date,payment_method,transaction_reference,idempotency_key)
      VALUES(?, ?,10000,'2027-01-10','bank transfer','different-reference','synthetic-posted-wrong-reference')`).run(1, entityId).lastInsertRowid);
    assert.throws(() => matchInsuranceReimbursementReceipt(db, { obligation_identification: obligation.identification, confirmation_identification: confirmation.confirmation.identification, reimbursement_identification: wrongReferenceId }), /reference does not match/);
    db.prepare("DELETE FROM insurance_reimbursements WHERE identification=?").run(wrongReferenceId);
    const postedId = Number(db.prepare(`INSERT INTO insurance_reimbursements(insurance_identification,entity_identification,amount_cents,transaction_date,payment_method,transaction_reference,idempotency_key)
      VALUES(1,?,10000,'2027-01-10','bank transfer','synthetic-reference','synthetic-posted-existing')`).run(entityId).lastInsertRowid);
    const matched = matchInsuranceReimbursementReceipt(db, { obligation_identification: obligation.identification, confirmation_identification: confirmation.confirmation.identification, reimbursement_identification: postedId });
    assert.equal(matched.confirmation.status, "matched");
    assert.equal(matchInsuranceReimbursementReceipt(db, { obligation_identification: obligation.identification, confirmation_identification: confirmation.confirmation.identification, reimbursement_identification: postedId }).replayed, true);
    assert.equal(getInsuranceReimbursementCollection(db, obligation.identification)?.paid_amount_cents, 10000);
    assert.equal(getInsuranceReimbursementCollection(db, obligation.identification)?.remaining_amount_cents, 43703);
    assert.equal((db.prepare("SELECT COUNT(*) n FROM insurance_reimbursements").get() as any).n, 1);
    assert.equal((db.prepare("SELECT COUNT(*) n FROM journal_entries").get() as any).n, 0);
    assert.throws(() => voidInsuranceReimbursementReceiptConfirmation(db, { obligation_identification: obligation.identification, confirmation_identification: confirmation.confirmation.identification, idempotency_key: "synthetic-void-matched", reason: "Synthetic correction after match" }), /bank-matched receipt cannot be voided/);
  } finally { db.close(); }
});

test("voiding a mistaken unmatched receipt restores collection and plan balances without posting cash or journals", () => {
  const db = fixture();
  try {
    const { obligation } = confirm(db);
    const plan = saveInsuranceReimbursementCollectionPlan(db, { obligation_identification: obligation.identification, idempotency_key: "synthetic-void-plan", reason: "Synthetic agreed payment plan", installments: [{ amount_cents: 30000, due_date: "2027-02-01" }, { amount_cents: 23703, due_date: "2027-03-01" }] });
    const receipt = confirmInsuranceReimbursementReceipt(db, { obligation_identification: obligation.identification, amount_cents: 12000, idempotency_key: "synthetic-receipt-to-void" });
    assert.equal(receipt.obligation.remaining_amount_cents, 41703);
    assert.equal(receipt.obligation.collection_plan?.installments[0].allocated_cents, 12000);
    const correctionInput = { obligation_identification: obligation.identification, confirmation_identification: receipt.confirmation.identification, idempotency_key: "synthetic-receipt-void-correction", reason: "Owner corrected an inaccurate payment confirmation", actor_name: "Synthetic owner" };
    const voided = voidInsuranceReimbursementReceiptConfirmation(db, correctionInput);
    assert.equal(voided.replayed, false);
    assert.equal(voided.confirmation.status, "voided");
    assert.equal(voided.obligation.remaining_amount_cents, 53703);
    assert.equal(voided.obligation.collection_plan?.identification, plan.plan.identification);
    assert.equal(voided.obligation.collection_plan?.installments.reduce((sum: number, item: any) => sum + item.remaining_cents, 0), 53703);
    assert.ok(voided.obligation.collection_plan?.installments.every((item: any) => item.allocated_cents === 0));
    const replay = voidInsuranceReimbursementReceiptConfirmation(db, correctionInput);
    assert.equal(replay.replayed, true);
    assert.equal((db.prepare("SELECT status,void_reason FROM insurance_reimbursement_collection_plan_allocations WHERE receipt_confirmation_identification=?").get(receipt.confirmation.identification) as any).status, "voided");
    assert.equal((db.prepare("SELECT COUNT(*) n FROM insurance_reimbursement_receipt_corrections WHERE receipt_confirmation_identification=?").get(receipt.confirmation.identification) as any).n, 1);
    const replacementReceipt = confirmInsuranceReimbursementReceipt(db, { obligation_identification: obligation.identification, amount_cents: 40000, idempotency_key: "synthetic-replacement-partial-after-void" });
    assert.equal(replacementReceipt.obligation.remaining_amount_cents, 13703);
    assert.equal(replacementReceipt.obligation.collection_plan?.installments.reduce((sum: number, item: any) => sum + item.allocated_cents, 0), 40000);
    assert.equal((db.prepare("SELECT SUM(amount_cents) amount FROM insurance_reimbursement_collection_plan_allocations WHERE status='active'").get() as any).amount, 40000);
    assert.equal((db.prepare("SELECT COUNT(*) n FROM insurance_reimbursements").get() as any).n, 0);
    assert.equal((db.prepare("SELECT COUNT(*) n FROM journal_entries").get() as any).n, 0);
  } finally { db.close(); }
});

test("flexible plan installments total only the remaining balance and allocate confirmed partial receipts", () => {
  const db = fixture();
  try {
    const { obligation } = confirm(db);
    const firstReceipt = confirmInsuranceReimbursementReceipt(db, { obligation_identification: obligation.identification, amount_cents: 15000, idempotency_key: "synthetic-plan-receipt" });
    const plan = saveInsuranceReimbursementCollectionPlan(db, { obligation_identification: obligation.identification, idempotency_key: "synthetic-plan", reason: "Synthetic agreed flexible plan", installments: [{ amount_cents: 20000, due_date: "2027-02-01" }, { amount_cents: 18703, due_date: null }] });
    assert.equal(plan.plan.total_cents, 38703);
    assert.equal(plan.plan.installments[0].allocated_cents, 0);
    assert.equal(plan.plan.installments[1].allocated_cents, 0);
    assert.equal(plan.plan.installments.reduce((sum: number, item: any) => sum + item.remaining_cents, 0), firstReceipt.obligation.remaining_amount_cents);
    assert.equal(firstReceipt.obligation.remaining_amount_cents, 38703);
    assert.throws(() => saveInsuranceReimbursementCollectionPlan(db, { obligation_identification: obligation.identification, idempotency_key: "synthetic-invalid-plan", reason: "Wrong total check", installments: [{ amount_cents: 53703, due_date: null }] }), /total the remaining/);
    assert.equal(insuranceBackupTables.includes("insurance_reimbursement_collection_plan_allocations" as any), true);
  } finally { db.close(); }
});

test("amending a plan after a partial receipt preserves the old allocation without subtracting it from the new version", () => {
  const db = fixture();
  try {
    const { obligation } = confirm(db);
    const original = saveInsuranceReimbursementCollectionPlan(db, { obligation_identification: obligation.identification, idempotency_key: "synthetic-amend-original", reason: "Synthetic original agreed plan", installments: [{ amount_cents: 27000, due_date: "2027-02-01" }, { amount_cents: 26703, due_date: "2027-03-01" }] });
    const receipt = confirmInsuranceReimbursementReceipt(db, { obligation_identification: obligation.identification, amount_cents: 15000, idempotency_key: "synthetic-amend-receipt" });
    assert.equal(original.plan.installments[0].allocated_cents, 0);
    assert.equal(receipt.obligation.collection_plan?.installments[0].allocated_cents, 15000);
    const amended = saveInsuranceReimbursementCollectionPlan(db, { obligation_identification: obligation.identification, plan_identification: original.plan.identification, idempotency_key: "synthetic-amend-revised", reason: "Synthetic revised remaining balance plan", installments: [{ amount_cents: 20000, due_date: "2027-02-15" }, { amount_cents: 18703, due_date: null }] });
    assert.equal(amended.plan.total_cents, 38703);
    assert.equal(amended.plan.installments.reduce((sum: number, item: any) => sum + item.remaining_cents, 0), 38703);
    assert.ok(amended.plan.installments.every((item: any) => item.allocated_cents === 0));
    assert.equal((db.prepare("SELECT SUM(amount_cents) amount FROM insurance_reimbursement_collection_plan_allocations WHERE plan_identification=?").get(original.plan.identification) as any).amount, 15000);
  } finally { db.close(); }
});

test("insurance schema migration is repeatable", () => {
  const db = fixture();
  try {
    installInsuranceSchema(db);
    assert.equal((db.prepare("SELECT COUNT(*) n FROM schema_migrations WHERE version=5").get() as any).n, 1);
    assert.equal((db.prepare("SELECT COUNT(*) n FROM schema_migrations WHERE version=6").get() as any).n, 1);
    assert.equal((db.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE type='table' AND name LIKE 'insurance_reimbursement_%'").get() as any).n >= 8, true);
  } finally { db.close(); }
});
