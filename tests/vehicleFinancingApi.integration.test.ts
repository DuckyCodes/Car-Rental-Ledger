import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import express from "express";
import Database from "better-sqlite3";
import { installVehicleFinancingSchema, registerVehicleFinancingApi } from "../server/vehicleFinancingApi";

test("loan transactions, statement reconciliation and document preview are audited and repeat-safe", async (t) => {
  const db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  db.exec(`CREATE TABLE cars(
    identification INTEGER PRIMARY KEY,name TEXT NOT NULL,vin TEXT,trim TEXT NOT NULL DEFAULT '',deleted_at TEXT,
    purchase_price REAL NOT NULL DEFAULT 0,vehicle_sales_taxes REAL NOT NULL DEFAULT 0,vehicle_registration_fees REAL NOT NULL DEFAULT 0,
    vehicle_administration_fees REAL NOT NULL DEFAULT 0,gross_acquisition_outlay REAL NOT NULL DEFAULT 0,cash_down_payment REAL NOT NULL DEFAULT 0,
    manufacturer_rebate REAL NOT NULL DEFAULT 0,net_acquisition_outlay REAL NOT NULL DEFAULT 0,loan_lender TEXT NOT NULL DEFAULT '',
    loan_borrower TEXT NOT NULL DEFAULT '',loan_co_borrower TEXT NOT NULL DEFAULT '',loan_agreement_reference TEXT NOT NULL DEFAULT '',
    loan_rate_type TEXT NOT NULL DEFAULT '',loan_original_amount REAL NOT NULL DEFAULT 0,loan_annual_interest_rate REAL NOT NULL DEFAULT 0,
    loan_term_months INTEGER NOT NULL DEFAULT 0,loan_amortization_months INTEGER NOT NULL DEFAULT 0,loan_start_date TEXT,
    loan_monthly_payment REAL NOT NULL DEFAULT 0,loan_payment_frequency TEXT NOT NULL DEFAULT '',loan_payment_day INTEGER NOT NULL DEFAULT 0,
    loan_first_payment_date TEXT,loan_maturity_date TEXT,loan_balloon_payment REAL NOT NULL DEFAULT 0,loan_total_interest REAL NOT NULL DEFAULT 0,
    loan_contractual_total_interest REAL NOT NULL DEFAULT 0,loan_contractual_total_repayments REAL NOT NULL DEFAULT 0,
    loan_payment_bank TEXT NOT NULL DEFAULT '',loan_interest_method TEXT NOT NULL DEFAULT '',loan_current_balance REAL NOT NULL DEFAULT 0,
    loan_balance_effective_date TEXT);
    CREATE TABLE expenses(identification INTEGER PRIMARY KEY,vehicle_identification INTEGER,deleted_at TEXT,date TEXT,category TEXT,description TEXT,amount REAL,treatment TEXT);
    CREATE TABLE source_record_audit(identification INTEGER PRIMARY KEY,source_type TEXT,source_identification INTEGER,action TEXT,previous_payload TEXT,new_payload TEXT,reason TEXT);
    INSERT INTO cars(identification,name,vin,loan_lender,loan_agreement_reference,loan_original_amount) VALUES(1,'Test vehicle','AAAAAAAAAAAAAAAAA','Synthetic lender','TEST-REF-001',10000);
    INSERT INTO expenses(identification,vehicle_identification,date,category,description,amount,treatment) VALUES(1,1,'2026-04-05','Finance payment — principal','Legacy finance entry',661,'loan_principal');
    INSERT INTO expenses(identification,vehicle_identification,date,category,description,amount,treatment) VALUES(2,1,'2026-04-05','Insurance','Unrelated expense',661,'operating');`);
  installVehicleFinancingSchema(db);
  installVehicleFinancingSchema(db);
  const app = express();
  app.use(express.json({ limit: "18mb" }));
  registerVehicleFinancingApi(app, db, () => {}, { name: "Test operator", role: "administrator" });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); db.close(); });
  const port = (server.address() as any).port;
  const call = async (path: string, method: string, body?: unknown) => {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, value: await response.json() as any };
  };
  const base = "/api/cars/1";

  const pending = await call(`${base}/loan-transactions`, "POST", { transaction_date: "2027-01-16", type: "scheduled_payment", principal_cents: 60000, interest_cents: 4000, fees_cents: 100, status: "pending", idempotency_key: "payment-a" });
  assert.equal(pending.status, 201);
  assert.equal(pending.value.status, "pending");
  const posted = await call(`${base}/loan-transactions/${pending.value.identification}/post`, "POST", { payment_reference: "Statement line 7" });
  assert.equal(posted.status, 200);
  assert.equal(posted.value.status, "posted");
  const retry = await call(`${base}/loan-transactions`, "POST", { transaction_date: "2027-01-16", type: "scheduled_payment", principal_cents: 60000, interest_cents: 4000, fees_cents: 100, status: "posted", payment_reference: "Statement line 7", idempotency_key: "payment-a" });
  assert.equal(retry.status, 201);
  assert.equal(retry.value.identification, pending.value.identification);
  const badExtra = await call(`${base}/loan-transactions`, "POST", { transaction_date: "2027-01-17", type: "extra_principal", principal_cents: 10000, interest_cents: 1, idempotency_key: "bad-extra" });
  assert.equal(badExtra.status, 400);

  const reconciliation = await call(`${base}/loan-reconciliations`, "POST", { effective_date: "2027-01-31", balance_cents: 935000, source_reference: "Statement 2027-01", notes: "Month end" });
  assert.equal(reconciliation.status, 201);
  assert.equal(db.prepare("SELECT loan_current_balance FROM cars WHERE identification=1").get()?.loan_current_balance, 9350);

  const bytes = Buffer.from("synthetic agreement bytes for integration test");
  const terms = { vin: "AAAAAAAAAAAAAAAAA", loan_lender: "Synthetic lender", loan_agreement_reference: "TEST-REF-001", loan_monthly_payment: 650 };
  const preview = await call(`${base}/financing-import-preview`, "POST", { filename: "agreement.pdf", content_base64: bytes.toString("base64"), terms });
  assert.equal(preview.status, 200);
  assert.equal(preview.value.document_sha256, createHash("sha256").update(bytes).digest("hex"));
  assert.equal(preview.value.duplicate, false);
  assert.equal(db.prepare("SELECT COUNT(identification) n FROM vehicle_financing_documents").get()?.n, 0);
  const applied = await call(`${base}/financing-import-apply`, "POST", { preview_token: preview.value.preview_token });
  assert.equal(applied.status, 200);
  assert.equal(db.prepare("SELECT loan_monthly_payment FROM cars WHERE identification=1").get()?.loan_monthly_payment, 650);
  const duplicate = await call(`${base}/financing-import-preview`, "POST", { filename: "agreement-copy.pdf", content_base64: bytes.toString("base64"), terms });
  assert.equal(duplicate.value.duplicate, true);
  assert.equal(duplicate.value.preview_token, null);
  assert.equal(db.prepare("SELECT COUNT(identification) n FROM vehicle_financing_documents").get()?.n, 1);

  const changedTerms = { ...terms, loan_monthly_payment: 651 };
  const stale = await call(`${base}/financing-import-preview`, "POST", { filename: "updated-agreement.pdf", content_base64: Buffer.from("different file").toString("base64"), terms: changedTerms });
  db.prepare("UPDATE cars SET loan_monthly_payment=652 WHERE identification=1").run();
  const staleApply = await call(`${base}/financing-import-apply`, "POST", { preview_token: stale.value.preview_token });
  assert.equal(staleApply.status, 409);
  assert.equal(db.prepare("SELECT loan_monthly_payment FROM cars WHERE identification=1").get()?.loan_monthly_payment, 652);
  const badLegacyLink = await call(`${base}/loan-transactions`, "POST", { transaction_date: "2026-04-05", type: "scheduled_payment", principal_cents: 66000, interest_cents: 0, fees_cents: 0, status: "pending", expense_identification: 1, idempotency_key: "legacy-expense-bad" });
  assert.equal(badLegacyLink.status, 400);
  const unrelatedExpenseLink = await call(`${base}/loan-transactions`, "POST", { transaction_date: "2026-04-05", type: "scheduled_payment", principal_cents: 66100, interest_cents: 0, fees_cents: 0, status: "pending", expense_identification: 2, idempotency_key: "legacy-unrelated-expense" });
  assert.equal(unrelatedExpenseLink.status, 400);
  const legacyLink = await call(`${base}/loan-transactions`, "POST", { transaction_date: "2026-04-05", type: "scheduled_payment", principal_cents: 66100, interest_cents: 0, fees_cents: 0, status: "pending", expense_identification: 1, idempotency_key: "legacy-expense-linked" });
  assert.equal(legacyLink.status, 201);
  assert.equal(legacyLink.value.funding_source, "unknown", "funding source is never assumed for an actual loan transaction");
  const duplicateExpenseLink = await call(`${base}/loan-transactions`, "POST", { transaction_date: "2026-04-05", type: "scheduled_payment", principal_cents: 66100, interest_cents: 0, fees_cents: 0, status: "pending", expense_identification: 1, idempotency_key: "legacy-expense-linked-again" });
  assert.equal(duplicateExpenseLink.status, 409, "one legacy expense cannot be counted by multiple loan transactions");
  const voidedLink = await call(`${base}/loan-transactions/${legacyLink.value.identification}/void`, "POST", { reason: "Correcting an entry" });
  assert.equal(voidedLink.status, 200);
  const visibleAfterVoid = await call(`${base}/financing-ledger`, "GET");
  assert.equal(visibleAfterVoid.value.legacy_expenses.some((row: any) => row.identification === 1), true, "voided links release the legacy expense for correction");
  const replacementLink = await call(`${base}/loan-transactions`, "POST", { transaction_date: "2026-04-05", type: "scheduled_payment", principal_cents: 65000, interest_cents: 1100, fees_cents: 0, status: "pending", expense_identification: 1, idempotency_key: "legacy-expense-replacement" });
  assert.equal(replacementLink.status, 201, "a voided link can be replaced without deleting its audit history");
  const ledger = await call(`${base}/financing-ledger`, "GET");
  assert.equal(ledger.value.transactions.length, 3);
  assert.equal(ledger.value.legacy_expenses.length, 0, "linked legacy expense is visible in the pending transaction ledger, not duplicated in the unlinked list");
  assert.equal(ledger.value.reconciliations.length, 1);
  assert.equal(ledger.value.documents.length, 1);
  assert.equal(ledger.value.revisions.length, 2);
  assert.equal(db.prepare("SELECT COUNT(identification) n FROM source_record_audit").get()?.n, 7, "void and replacement actions are both audited");
});

test("financing revision migration preserves history and enables audited manual edits", () => {
  const db = new Database(":memory:");
  db.exec(`CREATE TABLE cars(identification INTEGER PRIMARY KEY,name TEXT NOT NULL,vin TEXT,loan_processing_delay_rule TEXT NOT NULL DEFAULT 'unresolved',loan_bank_holidays_json TEXT NOT NULL DEFAULT '[]');
    CREATE TABLE expenses(identification INTEGER PRIMARY KEY,vehicle_identification INTEGER,deleted_at TEXT);
    CREATE TABLE vehicle_financing_revisions(identification INTEGER PRIMARY KEY,vehicle_identification INTEGER NOT NULL REFERENCES cars(identification) ON DELETE RESTRICT,
      revision_number INTEGER NOT NULL CHECK(revision_number>0),action TEXT NOT NULL CHECK(action IN ('imported','reconciled')),document_identification INTEGER,
      previous_payload TEXT,new_payload TEXT NOT NULL,actor_name TEXT NOT NULL DEFAULT 'Local operator',actor_role TEXT NOT NULL DEFAULT 'administrator',
      reason TEXT NOT NULL DEFAULT '',created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,UNIQUE(vehicle_identification,revision_number));
    CREATE INDEX vehicle_financing_revision_vehicle_idx ON vehicle_financing_revisions(vehicle_identification,revision_number);
    INSERT INTO cars(identification,name) VALUES(1,'Test');
    INSERT INTO vehicle_financing_revisions(identification,vehicle_identification,revision_number,action,new_payload) VALUES(1,1,1,'imported','{}');`);
  installVehicleFinancingSchema(db);
  installVehicleFinancingSchema(db);
  db.prepare("INSERT INTO vehicle_financing_revisions(vehicle_identification,revision_number,action,new_payload,reason) VALUES(1,2,'manual_edit','{}','Manual test')").run();
  assert.deepEqual(db.prepare("SELECT revision_number,action FROM vehicle_financing_revisions ORDER BY revision_number").all(), [
    { revision_number: 1, action: "imported" }, { revision_number: 2, action: "manual_edit" },
  ]);
  db.close();
});

test("transaction schema migration adds linked expense and funding fields before installing the unique index", () => {
  const db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  db.exec(`CREATE TABLE cars(identification INTEGER PRIMARY KEY,name TEXT NOT NULL,vin TEXT);
    CREATE TABLE expenses(identification INTEGER PRIMARY KEY,vehicle_identification INTEGER,deleted_at TEXT);
    CREATE TABLE vehicle_loan_transactions(
      identification INTEGER PRIMARY KEY,vehicle_identification INTEGER NOT NULL REFERENCES cars(identification),transaction_date TEXT NOT NULL,
      transaction_type TEXT NOT NULL,principal_cents INTEGER NOT NULL DEFAULT 0,interest_cents INTEGER NOT NULL DEFAULT 0,fees_cents INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'posted',payment_reference TEXT NOT NULL DEFAULT '',notes TEXT NOT NULL DEFAULT '',idempotency_key TEXT NOT NULL UNIQUE,
      void_reason TEXT NOT NULL DEFAULT '',created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
    INSERT INTO cars(identification,name) VALUES(1,'Older schema vehicle');
    INSERT INTO vehicle_loan_transactions(identification,vehicle_identification,transaction_date,transaction_type,principal_cents,idempotency_key)
      VALUES(1,1,'2026-01-01','scheduled_payment',10000,'old-schema-transaction');`);
  installVehicleFinancingSchema(db);
  installVehicleFinancingSchema(db);
  const columns = db.prepare("PRAGMA table_info(vehicle_loan_transactions)").all().map((row: any) => row.name);
  assert.ok(columns.includes("expense_identification"));
  assert.ok(columns.includes("funding_source"));
  assert.equal(db.prepare("SELECT funding_source FROM vehicle_loan_transactions WHERE identification=1").get()?.funding_source, "unknown");
  assert.equal(db.prepare("SELECT COUNT(*) n FROM vehicle_loan_transactions").get()?.n, 1, "migration preserves the existing transaction");
  assert.equal(db.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE type='index' AND name='vehicle_loan_tx_expense_unique'").get()?.n, 1);
  db.close();
});
