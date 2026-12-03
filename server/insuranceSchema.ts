import type Database from "better-sqlite3";

export function installInsuranceSchema(db: Database.Database) {
  db.transaction(() => {
    db.exec(`CREATE TABLE IF NOT EXISTS insurance_records (
      identification INTEGER PRIMARY KEY,
      vehicle_identification INTEGER NOT NULL REFERENCES cars(identification),
      rental_identification INTEGER REFERENCES rentals(identification) ON DELETE SET NULL,
      period_start TEXT NOT NULL, period_end TEXT NOT NULL, coverage_start TEXT NOT NULL, coverage_end TEXT NOT NULL,
      provider TEXT NOT NULL DEFAULT '', policy_reference TEXT NOT NULL DEFAULT '',
      amount_cents INTEGER NOT NULL CHECK(amount_cents >= 0), currency TEXT NOT NULL DEFAULT 'CAD',
      responsibility TEXT NOT NULL CHECK(responsibility IN ('company','renter','shareholder')),
      actual_payer TEXT NOT NULL DEFAULT '', recipient TEXT NOT NULL DEFAULT '', payment_date TEXT,
      payment_status TEXT NOT NULL DEFAULT 'unpaid' CHECK(payment_status IN ('unpaid','partial','paid','direct','not_applicable')),
      payment_method TEXT NOT NULL DEFAULT '', reimbursement_expected_cents INTEGER NOT NULL DEFAULT 0 CHECK(reimbursement_expected_cents >= 0),
      expense_identification INTEGER REFERENCES expenses(identification) ON DELETE SET NULL,
      reimbursement_expense_identification INTEGER REFERENCES expenses(identification) ON DELETE SET NULL,
      receipt_path TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CHECK(period_end >= period_start), CHECK(coverage_end >= coverage_start)
    );
    CREATE INDEX IF NOT EXISTS insurance_records_vehicle_period_idx ON insurance_records(vehicle_identification,period_start,period_end);
    CREATE INDEX IF NOT EXISTS insurance_records_rental_idx ON insurance_records(rental_identification);
    CREATE TABLE IF NOT EXISTS insurance_record_audit (
      identification INTEGER PRIMARY KEY, insurance_identification INTEGER NOT NULL REFERENCES insurance_records(identification),
      action TEXT NOT NULL CHECK(action IN ('created','updated')), previous_payload TEXT, new_payload TEXT NOT NULL,
      recorded_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    INSERT OR IGNORE INTO schema_migrations(version,name) VALUES (2,'monthly insurance records and audit');
    CREATE TABLE IF NOT EXISTS insurance_reimbursements (
      identification INTEGER PRIMARY KEY, insurance_identification INTEGER NOT NULL REFERENCES insurance_records(identification),
      entity_identification INTEGER NOT NULL REFERENCES accounting_entities(identification), amount_cents INTEGER NOT NULL CHECK(amount_cents > 0),
      transaction_date TEXT NOT NULL, payment_method TEXT NOT NULL, transaction_reference TEXT NOT NULL DEFAULT '',
      financial_account_identification INTEGER REFERENCES financial_accounts(identification),
      status TEXT NOT NULL DEFAULT 'posted' CHECK(status IN ('posted','void')), idempotency_key TEXT NOT NULL UNIQUE,
      void_reason TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS insurance_reimbursements_record_idx ON insurance_reimbursements(insurance_identification,transaction_date);
    CREATE TABLE IF NOT EXISTS insurance_reimbursement_audit (
      identification INTEGER PRIMARY KEY, reimbursement_identification INTEGER NOT NULL REFERENCES insurance_reimbursements(identification),
      action TEXT NOT NULL CHECK(action IN ('created','voided')), previous_payload TEXT, new_payload TEXT NOT NULL,
      reason TEXT NOT NULL DEFAULT '', recorded_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    INSERT OR IGNORE INTO schema_migrations(version,name) VALUES (3,'insurance reimbursement payments and audit');`);
  })();
}

export const insuranceBackupTables = ["insurance_records","insurance_record_audit","insurance_reimbursements","insurance_reimbursement_audit"] as const;
