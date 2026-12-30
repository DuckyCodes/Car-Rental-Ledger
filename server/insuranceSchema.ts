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
    CREATE TABLE IF NOT EXISTS vehicle_insurance_premiums (
      identification INTEGER PRIMARY KEY, vehicle_identification INTEGER NOT NULL REFERENCES cars(identification),
      policy_reference TEXT NOT NULL DEFAULT '', effective_start TEXT NOT NULL, effective_end TEXT,
      actual_monthly_premium_cents INTEGER NOT NULL CHECK(actual_monthly_premium_cents>=0),
      payment_frequency TEXT NOT NULL CHECK(payment_frequency IN ('monthly','quarterly','semiannual','annual','other')),
      notes TEXT NOT NULL DEFAULT '', actor_name TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CHECK(effective_end IS NULL OR effective_end>=effective_start)
    );
    CREATE INDEX IF NOT EXISTS vehicle_insurance_premiums_effective_idx ON vehicle_insurance_premiums(vehicle_identification,effective_start,effective_end);
    CREATE TABLE IF NOT EXISTS rental_insurance_charges (
      identification INTEGER PRIMARY KEY, rental_identification INTEGER NOT NULL REFERENCES rentals(identification),
      installment_identification INTEGER NOT NULL REFERENCES rental_installments(identification),
      premium_identification INTEGER REFERENCES vehicle_insurance_premiums(identification),
      charge_type TEXT NOT NULL CHECK(charge_type IN ('actual_premium_passthrough','fixed_contribution')),
      service_start TEXT NOT NULL, service_end TEXT NOT NULL, amount_cents INTEGER NOT NULL CHECK(amount_cents>=0),
      status TEXT NOT NULL DEFAULT 'scheduled' CHECK(status IN ('scheduled','posted','cancelled')),
      adjustment_identification INTEGER REFERENCES rental_installment_adjustments(identification),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(installment_identification,premium_identification,charge_type)
    );
    CREATE INDEX IF NOT EXISTS rental_insurance_charges_period_idx ON rental_insurance_charges(rental_identification,service_start);
    INSERT OR IGNORE INTO schema_migrations(version,name) VALUES (3,'insurance reimbursement payments and audit');`);
    const premiumColumns = db.prepare('PRAGMA table_info(vehicle_insurance_premiums)').all() as { name: string }[];
    const premiumFields: ReadonlyArray<readonly [string, string]> = [
      ['coverage_type', "TEXT NOT NULL DEFAULT 'regular' CHECK(coverage_type IN ('regular','pd_protect'))"],
      ['provider', "TEXT NOT NULL DEFAULT ''"], ['underwriter', "TEXT NOT NULL DEFAULT ''"],
      ['financing_provider', "TEXT NOT NULL DEFAULT ''"], ['policy_expiry', 'TEXT'],
      ['policy_purchase_odometer_km', 'REAL'],
      ['base_premium_cents', 'INTEGER'], ['referral_fee_cents', 'INTEGER'], ['policy_fee_cents', 'INTEGER'], ['total_policy_cost_cents', 'INTEGER'],
      ['financed_principal_cents', 'INTEGER'], ['financed_fees_cents', 'INTEGER'], ['financing_term_months', 'INTEGER'],
      ['annual_interest_rate_bps', 'INTEGER'], ['apr_bps', 'INTEGER'],
      ['total_cost_of_credit_cents', 'INTEGER'], ['total_scheduled_payments_cents', 'INTEGER'],
      ['financing_effective_date', 'TEXT'], ['monthly_installment_cents', 'INTEGER'],
      ['rideshare_delivery_endorsement', "TEXT NOT NULL DEFAULT 'unknown' CHECK(rideshare_delivery_endorsement IN ('yes','no','unknown'))"],
    ];
    for (const [name, definition] of premiumFields) {
      if (!premiumColumns.some((column) => column.name === name)) db.exec(`ALTER TABLE vehicle_insurance_premiums ADD COLUMN ${name} ${definition}`);
    }
    db.exec(`CREATE INDEX IF NOT EXISTS vehicle_insurance_premiums_type_effective_idx ON vehicle_insurance_premiums(vehicle_identification,coverage_type,effective_start,effective_end);
    CREATE TABLE IF NOT EXISTS insurance_reimbursement_obligations (
      identification INTEGER PRIMARY KEY,
      insurance_identification INTEGER NOT NULL UNIQUE REFERENCES insurance_records(identification) ON DELETE RESTRICT,
      rental_identification INTEGER NOT NULL REFERENCES rentals(identification) ON DELETE RESTRICT,
      amount_cents INTEGER NOT NULL CHECK(amount_cents>0),
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','cancelled')),
      idempotency_key TEXT NOT NULL UNIQUE,
      confirmation_reason TEXT NOT NULL,
      confirmed_by TEXT NOT NULL DEFAULT '',
      confirmed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS insurance_reimbursement_obligations_rental_idx ON insurance_reimbursement_obligations(rental_identification,status,identification);
    CREATE TABLE IF NOT EXISTS insurance_reimbursement_receipt_confirmations (
      identification INTEGER PRIMARY KEY,
      obligation_identification INTEGER NOT NULL REFERENCES insurance_reimbursement_obligations(identification) ON DELETE RESTRICT,
      amount_cents INTEGER NOT NULL CHECK(amount_cents>0),
      confirmed_transaction_date TEXT,
      confirmed_payment_method TEXT NOT NULL DEFAULT '',
      confirmed_reference TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'confirmed_unreconciled' CHECK(status IN ('confirmed_unreconciled','matched','voided')),
      matched_reimbursement_identification INTEGER UNIQUE REFERENCES insurance_reimbursements(identification) ON DELETE RESTRICT,
      idempotency_key TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      resolved_at TEXT
    );
    CREATE INDEX IF NOT EXISTS insurance_reimbursement_receipts_obligation_idx ON insurance_reimbursement_receipt_confirmations(obligation_identification,status,identification);
    CREATE TABLE IF NOT EXISTS insurance_reimbursement_collection_events (
      identification INTEGER PRIMARY KEY,
      obligation_identification INTEGER NOT NULL REFERENCES insurance_reimbursement_obligations(identification) ON DELETE RESTRICT,
      event_type TEXT NOT NULL CHECK(event_type IN ('owner_confirmed','receipt_confirmed','receipt_matched','plan_saved')),
      detail TEXT NOT NULL DEFAULT '',
      idempotency_key TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS insurance_reimbursement_collection_plans (
      identification INTEGER PRIMARY KEY,
      obligation_identification INTEGER NOT NULL REFERENCES insurance_reimbursement_obligations(identification) ON DELETE RESTRICT,
      current_version INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','completed','cancelled')),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE UNIQUE INDEX IF NOT EXISTS insurance_reimbursement_collection_plans_one_active_idx
      ON insurance_reimbursement_collection_plans(obligation_identification) WHERE status='active';
    CREATE TABLE IF NOT EXISTS insurance_reimbursement_collection_plan_versions (
      identification INTEGER PRIMARY KEY,
      plan_identification INTEGER NOT NULL REFERENCES insurance_reimbursement_collection_plans(identification) ON DELETE RESTRICT,
      version INTEGER NOT NULL CHECK(version>0),
      total_cents INTEGER NOT NULL CHECK(total_cents>0),
      request_hash TEXT NOT NULL,
      idempotency_key TEXT NOT NULL UNIQUE,
      reason TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(plan_identification,version)
    );
    CREATE TABLE IF NOT EXISTS insurance_reimbursement_collection_plan_installments (
      identification INTEGER PRIMARY KEY,
      plan_version_identification INTEGER NOT NULL REFERENCES insurance_reimbursement_collection_plan_versions(identification) ON DELETE RESTRICT,
      installment_ordinal INTEGER NOT NULL CHECK(installment_ordinal>0),
      amount_cents INTEGER NOT NULL CHECK(amount_cents>0),
      due_date TEXT,
      UNIQUE(plan_version_identification,installment_ordinal)
    );
    CREATE TABLE IF NOT EXISTS insurance_reimbursement_collection_plan_allocations (
      identification INTEGER PRIMARY KEY,
      plan_identification INTEGER NOT NULL REFERENCES insurance_reimbursement_collection_plans(identification) ON DELETE RESTRICT,
      installment_identification INTEGER NOT NULL REFERENCES insurance_reimbursement_collection_plan_installments(identification) ON DELETE RESTRICT,
      receipt_confirmation_identification INTEGER NOT NULL REFERENCES insurance_reimbursement_receipt_confirmations(identification) ON DELETE RESTRICT,
      amount_cents INTEGER NOT NULL CHECK(amount_cents>0),
      idempotency_key TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','voided')),
      void_reason TEXT NOT NULL DEFAULT '',
      voided_at TEXT,
      UNIQUE(receipt_confirmation_identification,installment_identification)
    );
    CREATE TABLE IF NOT EXISTS insurance_reimbursement_receipt_corrections (
      identification INTEGER PRIMARY KEY,
      obligation_identification INTEGER NOT NULL REFERENCES insurance_reimbursement_obligations(identification) ON DELETE RESTRICT,
      receipt_confirmation_identification INTEGER NOT NULL UNIQUE REFERENCES insurance_reimbursement_receipt_confirmations(identification) ON DELETE RESTRICT,
      reason TEXT NOT NULL,
      idempotency_key TEXT NOT NULL UNIQUE,
      corrected_by TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS insurance_reimbursement_plan_installments_idx ON insurance_reimbursement_collection_plan_installments(plan_version_identification,installment_ordinal);
    CREATE INDEX IF NOT EXISTS insurance_reimbursement_plan_allocations_installment_idx ON insurance_reimbursement_collection_plan_allocations(installment_identification,identification);
    INSERT OR IGNORE INTO schema_migrations(version,name) VALUES (4,'effective-dated regular and PD Protect policy terms');
    INSERT OR IGNORE INTO schema_migrations(version,name) VALUES (5,'owner-confirmed insurance reimbursement collections');
    INSERT OR IGNORE INTO schema_migrations(version,name) VALUES (6,'audited insurance receipt corrections');`);
    const allocationColumns = db.prepare('PRAGMA table_info(insurance_reimbursement_collection_plan_allocations)').all() as { name: string }[];
    if (!allocationColumns.some((column) => column.name === 'status')) db.exec("ALTER TABLE insurance_reimbursement_collection_plan_allocations ADD COLUMN status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','voided'))");
    if (!allocationColumns.some((column) => column.name === 'void_reason')) db.exec("ALTER TABLE insurance_reimbursement_collection_plan_allocations ADD COLUMN void_reason TEXT NOT NULL DEFAULT ''");
    if (!allocationColumns.some((column) => column.name === 'voided_at')) db.exec('ALTER TABLE insurance_reimbursement_collection_plan_allocations ADD COLUMN voided_at TEXT');
  })();
}

export const insuranceBackupTables = [
  "insurance_records","insurance_record_audit","insurance_reimbursements","insurance_reimbursement_audit","vehicle_insurance_premiums",
  "insurance_reimbursement_obligations","insurance_reimbursement_receipt_confirmations","insurance_reimbursement_collection_events",
  "insurance_reimbursement_collection_plans","insurance_reimbursement_collection_plan_versions",
  "insurance_reimbursement_collection_plan_installments","insurance_reimbursement_collection_plan_allocations",
  "insurance_reimbursement_receipt_corrections",
] as const;
