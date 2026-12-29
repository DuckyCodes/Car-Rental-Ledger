import type Database from "better-sqlite3";
import { createHash } from "node:crypto";
import { validateJournalLines, reverseJournalLines, recognizeRentalRevenueByMonth, allocateFixedRentalContractByMonth, type JournalLine } from "../src/accountingCore";
import { validateVehicleAssignments, type VehicleAssignment } from "../src/rentalAssignments";
import { isValidIsoDate as validDate } from "./dateValidation";

const columnExists = (db: Database.Database, table: string, column: string) =>
  (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).some(
    (item) => item.name === column,
  );

const addColumn = (
  db: Database.Database,
  table: string,
  column: string,
  definition: string,
) => {
  if (!columnExists(db, table, column))
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
};

const defaultAccounts = [
  ["1000", "Cash and bank", "asset", "debit"],
  ["1100", "Accounts receivable", "asset", "debit"],
  ["1150", "GST/HST input tax credits to review", "asset", "debit"],
  ["1500", "Vehicles and capital improvements", "asset", "debit"],
  ["1590", "Accumulated depreciation", "contra_asset", "credit"],
  ["2000", "Accounts payable", "liability", "credit"],
  ["2100", "Deferred rental revenue", "liability", "credit"],
  ["2200", "Refundable security deposits", "liability", "credit"],
  ["2210", "Customer refunds payable", "liability", "credit"],
  ["2220", "Customer reimbursements awaiting expense reconciliation", "liability", "credit"],
  ["2300", "Vehicle loans payable", "liability", "credit"],
  ["2400", "Shareholder loan payable", "liability", "credit"],
  ["2410", "Due to shareholder for business costs", "liability", "credit"],
  ["2420", "Due from shareholder", "asset", "debit"],
  ["2500", "GST/HST collected", "liability", "credit"],
  ["3000", "Shareholder equity and contributions", "equity", "credit"],
  ["3100", "Opening balance equity", "equity", "credit"],
  ["4000", "Rental revenue", "revenue", "credit"],
  ["4100", "Other revenue", "revenue", "credit"],
  ["5000", "Operating expenses", "expense", "debit"],
  ["6100", "Loan interest expense", "expense", "debit"],
  ["6200", "Depreciation expense", "expense", "debit"],
];

export function installAccountingSchema(db: Database.Database) {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`);
  const applied = new Set(
    (db.prepare("SELECT version FROM schema_migrations").all() as { version: number }[]).map(
      (row) => row.version,
    ),
  );
  if (!applied.has(1)) {
  const migrate = db.transaction(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS accounting_entities (
        identification INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        entity_type TEXT NOT NULL CHECK(entity_type IN ('corporation','shareholder','other')),
        active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS accounts (
        identification INTEGER PRIMARY KEY,
        code TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        account_type TEXT NOT NULL CHECK(account_type IN ('asset','contra_asset','liability','equity','revenue','expense')),
        normal_balance TEXT NOT NULL CHECK(normal_balance IN ('debit','credit')),
        active INTEGER NOT NULL DEFAULT 1
      );
      CREATE TABLE IF NOT EXISTS financial_accounts (
        identification INTEGER PRIMARY KEY,
        entity_identification INTEGER NOT NULL REFERENCES accounting_entities(identification),
        ledger_account_identification INTEGER NOT NULL REFERENCES accounts(identification),
        name TEXT NOT NULL,
        account_kind TEXT NOT NULL CHECK(account_kind IN ('cash','bank','credit_card','other')),
        opening_balance_cents INTEGER,
        opening_balance_date TEXT,
        reconciliation_status TEXT NOT NULL DEFAULT 'needs_review',
        active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS journal_entries (
        identification INTEGER PRIMARY KEY,
        entity_identification INTEGER NOT NULL REFERENCES accounting_entities(identification),
        entry_date TEXT NOT NULL,
        memo TEXT NOT NULL,
        source_type TEXT NOT NULL,
        source_identification INTEGER NOT NULL,
        source_version INTEGER NOT NULL DEFAULT 1,
        idempotency_key TEXT NOT NULL UNIQUE,
        reverses_entry_identification INTEGER REFERENCES journal_entries(identification),
        status TEXT NOT NULL DEFAULT 'posted' CHECK(status IN ('posted','reversal')),
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS journal_entries_date_idx ON journal_entries(entry_date);
      CREATE INDEX IF NOT EXISTS journal_entries_source_idx ON journal_entries(source_type,source_identification);
      CREATE TABLE IF NOT EXISTS journal_lines (
        identification INTEGER PRIMARY KEY,
        journal_entry_identification INTEGER NOT NULL REFERENCES journal_entries(identification),
        account_identification INTEGER NOT NULL REFERENCES accounts(identification),
        debit_cents INTEGER NOT NULL DEFAULT 0 CHECK(debit_cents >= 0),
        credit_cents INTEGER NOT NULL DEFAULT 0 CHECK(credit_cents >= 0),
        vehicle_identification INTEGER,
        rental_identification INTEGER,
        expense_identification INTEGER,
        shareholder_entity_identification INTEGER REFERENCES accounting_entities(identification),
        memo TEXT NOT NULL DEFAULT '',
        CHECK((debit_cents > 0 AND credit_cents = 0) OR (credit_cents > 0 AND debit_cents = 0))
      );
      CREATE INDEX IF NOT EXISTS journal_lines_entry_idx ON journal_lines(journal_entry_identification);
      CREATE TABLE IF NOT EXISTS rental_payments (
        identification INTEGER PRIMARY KEY,
        rental_identification INTEGER NOT NULL REFERENCES rentals(identification),
        entity_identification INTEGER NOT NULL REFERENCES accounting_entities(identification),
        payment_type TEXT NOT NULL CHECK(payment_type IN ('rental_receipt','rental_refund','deposit_receipt','deposit_refund','deposit_retained')),
        amount_cents INTEGER NOT NULL CHECK(amount_cents > 0),
        transaction_date TEXT NOT NULL,
        payment_method TEXT NOT NULL,
        transaction_reference TEXT NOT NULL DEFAULT '',
        financial_account_identification INTEGER REFERENCES financial_accounts(identification),
        status TEXT NOT NULL DEFAULT 'posted' CHECK(status IN ('pending','posted','void')),
        idempotency_key TEXT NOT NULL UNIQUE,
        notes TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS rental_payments_rental_idx ON rental_payments(rental_identification,transaction_date);
      CREATE TABLE IF NOT EXISTS expense_payments (
        identification INTEGER PRIMARY KEY,
        expense_identification INTEGER NOT NULL REFERENCES expenses(identification),
        entity_identification INTEGER NOT NULL REFERENCES accounting_entities(identification),
        amount_cents INTEGER NOT NULL CHECK(amount_cents > 0),
        transaction_date TEXT NOT NULL,
        payment_method TEXT NOT NULL,
        transaction_reference TEXT NOT NULL DEFAULT '',
        financial_account_identification INTEGER REFERENCES financial_accounts(identification),
        status TEXT NOT NULL DEFAULT 'posted' CHECK(status IN ('pending','posted','void')),
        idempotency_key TEXT NOT NULL UNIQUE,
        notes TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS expense_payments_expense_idx ON expense_payments(expense_identification,transaction_date);
      CREATE TABLE IF NOT EXISTS accounting_review_flags (
        identification INTEGER PRIMARY KEY,
        source_type TEXT NOT NULL,
        source_identification INTEGER NOT NULL,
        reason TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','resolved','dismissed')),
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        resolved_at TEXT,
        UNIQUE(source_type,source_identification,reason)
      );
      CREATE TABLE IF NOT EXISTS source_record_audit (
        identification INTEGER PRIMARY KEY,
        source_type TEXT NOT NULL,
        source_identification INTEGER NOT NULL,
        action TEXT NOT NULL CHECK(action IN ('created','updated','deleted','accounting_classified')),
        previous_payload TEXT,
        new_payload TEXT,
        reason TEXT NOT NULL DEFAULT '',
        recorded_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS source_record_audit_lookup_idx ON source_record_audit(source_type,source_identification,recorded_at);
      CREATE TABLE IF NOT EXISTS contract_adjustments (
        identification INTEGER PRIMARY KEY,
        rental_identification INTEGER NOT NULL REFERENCES rentals(identification),
        effective_date TEXT NOT NULL,
        delta_cents INTEGER NOT NULL CHECK(delta_cents != 0),
        reason TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS rental_contract_terms (
        identification INTEGER PRIMARY KEY,
        rental_identification INTEGER NOT NULL REFERENCES rentals(identification),
        effective_date TEXT NOT NULL,
        service_start_date TEXT NOT NULL,
        service_end_date TEXT NOT NULL,
        amount_cents INTEGER NOT NULL,
        adjustment_reason TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS rental_switch_price_terms (
        identification INTEGER PRIMARY KEY,
        rental_identification INTEGER NOT NULL REFERENCES rentals(identification),
        contract_version INTEGER NOT NULL,
        switch_date TEXT NOT NULL,
        original_vehicle_identification INTEGER NOT NULL,
        replacement_vehicle_identification INTEGER NOT NULL,
        service_end_date TEXT NOT NULL,
        pricing_mode TEXT NOT NULL CHECK(pricing_mode IN ('keep_original','daily','weekly','monthly','custom_adjustment','complimentary_upgrade','discount_credit')),
        rate_cents INTEGER,
        adjustment_cents INTEGER,
        original_segment_subtotal_cents INTEGER NOT NULL,
        replacement_segment_subtotal_cents INTEGER NOT NULL,
        contract_delta_cents INTEGER NOT NULL,
        reason TEXT NOT NULL,
        preview_hash TEXT NOT NULL,
        actor_name TEXT NOT NULL DEFAULT '',
        actor_role TEXT NOT NULL DEFAULT '',
        result_payload TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(rental_identification,preview_hash)
      );
    `);

    addColumn(db, "rental_switch_price_terms", "result_payload", "TEXT NOT NULL DEFAULT ''");

    for (const [table, column, definition] of [
      ["cars", "owner_entity_identification", "INTEGER REFERENCES accounting_entities(identification)"],
      ["cars", "operating_entity_identification", "INTEGER REFERENCES accounting_entities(identification)"],
      ["cars", "accounting_review_status", "TEXT NOT NULL DEFAULT 'unassigned'"],
      ["cars", "deleted_at", "TEXT"],
      ["rentals", "entity_identification", "INTEGER REFERENCES accounting_entities(identification)"],
      ["rentals", "contract_amount_cents", "INTEGER"],
      ["rentals", "contract_version", "INTEGER NOT NULL DEFAULT 1"],
      ["rentals", "accounting_review_status", "TEXT NOT NULL DEFAULT 'unassigned'"],
      ["rentals", "deleted_at", "TEXT"],
      ["expenses", "entity_identification", "INTEGER REFERENCES accounting_entities(identification)"],
      ["expenses", "account_identification", "INTEGER REFERENCES accounts(identification)"],
      ["expenses", "accounting_version", "INTEGER NOT NULL DEFAULT 1"],
      ["expenses", "vendor", "TEXT NOT NULL DEFAULT ''"],
      ["expenses", "incurred_date", "TEXT"],
      ["expenses", "tax_amount_cents", "INTEGER"],
      ["expenses", "tax_treatment", "TEXT NOT NULL DEFAULT 'review'"],
      ["expenses", "recurring_start_date", "TEXT"],
      ["expenses", "recurring_end_date", "TEXT"],
      ["expenses", "input_tax_credit_status", "TEXT NOT NULL DEFAULT 'pending_review'"],
      ["expenses", "gst_amount_cents", "INTEGER"],
      ["expenses", "pst_amount_cents", "INTEGER"],
      ["expenses", "accounting_review_status", "TEXT NOT NULL DEFAULT 'unassigned'"],
      ["expenses", "deleted_at", "TEXT"],
    ] as const) addColumn(db, table, column, definition);
    addColumn(db, "expense_payments", "funding_source", "TEXT NOT NULL DEFAULT 'business_account'");
    addColumn(db, "expense_payments", "shareholder_entity_identification", "INTEGER REFERENCES accounting_entities(identification)");
    addColumn(db, "expense_payments", "void_reason", "TEXT NOT NULL DEFAULT ''");
    addColumn(db, "rental_payments", "void_reason", "TEXT NOT NULL DEFAULT ''");

    db.prepare("INSERT INTO accounting_entities (identification,name,entity_type) VALUES (1,?,'corporation') ON CONFLICT(identification) DO NOTHING")
      .run("Corporation (set legal name)");
    db.prepare("INSERT INTO accounting_entities (identification,name,entity_type) VALUES (2,?,'shareholder') ON CONFLICT(identification) DO NOTHING")
      .run("Shareholder / personal (set name)");
    const insertAccount = db.prepare(
      "INSERT INTO accounts(code,name,account_type,normal_balance) VALUES (?,?,?,?) ON CONFLICT(code) DO NOTHING",
    );
    for (const account of defaultAccounts) insertAccount.run(...account);

    const cashAccount = db.prepare("SELECT identification FROM accounts WHERE code='1000'").get() as { identification: number };
    db.prepare(`INSERT INTO financial_accounts(entity_identification,ledger_account_identification,name,account_kind,reconciliation_status)
      SELECT 1,?,'Unspecified cash / bank','cash','needs_review'
      WHERE NOT EXISTS (SELECT 1 FROM financial_accounts WHERE entity_identification=1 AND name='Unspecified cash / bank')`)
      .run(cashAccount.identification);

    const seedLegacyReview = db.prepare(
      "INSERT OR IGNORE INTO accounting_review_flags(source_type,source_identification,reason) VALUES (?,?,?)",
    );
    for (const row of db.prepare("SELECT identification FROM cars").all() as { identification: number }[])
      seedLegacyReview.run("car", row.identification, "Confirm legal vehicle owner and business operating entity");
    for (const row of db.prepare("SELECT identification FROM rentals").all() as { identification: number }[])
      seedLegacyReview.run("rental", row.identification, "Confirm legal entity, contract amount, and historical payment/deposit records");
    for (const row of db.prepare("SELECT identification FROM expenses").all() as { identification: number }[])
      seedLegacyReview.run("expense", row.identification, "Confirm legal entity, incurred versus paid status, and tax treatment");

    db.prepare("INSERT INTO schema_migrations(version,name) VALUES (1,?)").run(
      "accounting foundation, entities, journal, payments, review queue",
    );
  });
  migrate();
  }

  // Keep additive expense fields in their own migration. Older installations
  // already recorded v1 before these fields existed, so folding them into the
  // v1 body leaves those databases permanently behind the current API schema.
  const latest = new Set(
    (db.prepare("SELECT version FROM schema_migrations").all() as { version: number }[]).map(
      (row) => row.version,
    ),
  );
  // Other schema installers also use schema_migrations; use a namespaced
  // version so the insurance installer’s historical version 2 cannot mask it.
  if (!latest.has(102)) {
    db.transaction(() => {
      for (const [column, definition] of [
        ["recurring_start_date", "TEXT"],
        ["recurring_end_date", "TEXT"],
        ["input_tax_credit_status", "TEXT NOT NULL DEFAULT 'pending_review'"],
        ["gst_amount_cents", "INTEGER"],
        ["pst_amount_cents", "INTEGER"],
      ] as const) addColumn(db, "expenses", column, definition);
      db.prepare("INSERT INTO schema_migrations(version,name) VALUES (102,?)")
        .run("expense recurring dates and tax detail fields");
    })();
  }
  // Some installations recorded v1 before switch pricing was introduced. Keep
  // this repair outside the v1 gate so those databases gain the table before
  // export, restore, and switch endpoints are registered.
  db.transaction(() => {
    db.exec(`CREATE TABLE IF NOT EXISTS rental_switch_price_terms (
      identification INTEGER PRIMARY KEY,
      rental_identification INTEGER NOT NULL REFERENCES rentals(identification),
      contract_version INTEGER NOT NULL,
      switch_date TEXT NOT NULL,
      original_vehicle_identification INTEGER NOT NULL,
      replacement_vehicle_identification INTEGER NOT NULL,
      service_end_date TEXT NOT NULL,
      pricing_mode TEXT NOT NULL CHECK(pricing_mode IN ('keep_original','daily','weekly','monthly','custom_adjustment','complimentary_upgrade','discount_credit')),
      rate_cents INTEGER,
      adjustment_cents INTEGER,
      original_segment_subtotal_cents INTEGER NOT NULL,
      replacement_segment_subtotal_cents INTEGER NOT NULL,
      contract_delta_cents INTEGER NOT NULL,
      reason TEXT NOT NULL,
      preview_hash TEXT NOT NULL,
      actor_name TEXT NOT NULL DEFAULT '',
      actor_role TEXT NOT NULL DEFAULT '',
      result_payload TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(rental_identification,preview_hash)
    )`);
    addColumn(db, "rental_switch_price_terms", "result_payload", "TEXT NOT NULL DEFAULT ''");
    db.prepare("INSERT OR IGNORE INTO schema_migrations(version,name) VALUES (103,?)")
      .run("repair rental vehicle-switch price term schema");
  })();
  db.exec(`CREATE TABLE IF NOT EXISTS rental_assignment_reconciliation_actions (
    identification INTEGER PRIMARY KEY,
    rental_identification INTEGER NOT NULL REFERENCES rentals(identification),
    idempotency_key TEXT NOT NULL UNIQUE,
    request_hash TEXT NOT NULL,
    preview_hash TEXT NOT NULL,
    decision TEXT NOT NULL CHECK(decision IN ('approve','reject')),
    reason TEXT NOT NULL,
    preview_payload TEXT NOT NULL,
    result_payload TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS rental_assignment_reconciliation_lookup_idx ON rental_assignment_reconciliation_actions(rental_identification,created_at);`);
  db.transaction(() => {
    db.exec(`CREATE TABLE IF NOT EXISTS rental_payment_reconciliations (
      identification INTEGER PRIMARY KEY,
      rental_identification INTEGER NOT NULL REFERENCES rentals(identification) ON DELETE RESTRICT,
      confirmation_type TEXT NOT NULL DEFAULT 'payment_amount' CHECK(confirmation_type IN ('payment_amount','balance_due')),
      payment_type TEXT NOT NULL CHECK(payment_type IN ('rental_receipt','rental_refund','deposit_receipt','deposit_refund')),
      amount_cents INTEGER NOT NULL CHECK(amount_cents > 0),
      confirmed_transaction_date TEXT,
      confirmed_payment_method TEXT NOT NULL DEFAULT '',
      confirmed_reference TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'confirmed_unreconciled' CHECK(status IN ('confirmed_unreconciled','resolved')),
      resolution_payment_identification INTEGER REFERENCES rental_payments(identification) ON DELETE RESTRICT,
      idempotency_key TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      resolved_at TEXT,
      CHECK((status='resolved' AND resolution_payment_identification IS NOT NULL) OR
        (status='confirmed_unreconciled' AND resolution_payment_identification IS NULL)),
      CHECK(confirmation_type='payment_amount' OR payment_type='rental_receipt')
    );
    CREATE UNIQUE INDEX IF NOT EXISTS rental_payment_reconciliation_payment_idx
      ON rental_payment_reconciliations(resolution_payment_identification)
      WHERE resolution_payment_identification IS NOT NULL;
    CREATE INDEX IF NOT EXISTS rental_payment_reconciliation_rental_idx
      ON rental_payment_reconciliations(rental_identification,status,identification);`);
    db.prepare("INSERT OR IGNORE INTO schema_migrations(version,name) VALUES (104,?)")
      .run("confirmed but unreconciled rental payment amounts");
    addColumn(db,"rental_payment_reconciliations","confirmation_type","TEXT NOT NULL DEFAULT 'payment_amount' CHECK(confirmation_type IN ('payment_amount','balance_due'))");
    db.prepare("INSERT OR IGNORE INTO schema_migrations(version,name) VALUES (105,?)")
      .run("separate confirmed payment amounts from confirmed balance due");
    db.exec(`CREATE TABLE IF NOT EXISTS rental_schedule_reconciliations (
      identification INTEGER PRIMARY KEY,
      rental_identification INTEGER NOT NULL REFERENCES rentals(identification) ON DELETE RESTRICT,
      idempotency_key TEXT NOT NULL UNIQUE,
      request_hash TEXT NOT NULL,
      previous_payload TEXT NOT NULL,
      new_payload TEXT NOT NULL,
      reason TEXT NOT NULL,
      actor_name TEXT NOT NULL DEFAULT '',
      actor_role TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );`);
    db.prepare("INSERT OR IGNORE INTO schema_migrations(version,name) VALUES (106,?)")
      .run("audited installment schedule correction without changing confirmed contract total");
    db.exec(`CREATE TABLE IF NOT EXISTS rental_receipt_split_actions (
      identification INTEGER PRIMARY KEY,
      rental_identification INTEGER NOT NULL REFERENCES rentals(identification) ON DELETE RESTRICT,
      original_payment_identification INTEGER NOT NULL REFERENCES rental_payments(identification) ON DELETE RESTRICT,
      rental_payment_identification INTEGER NOT NULL REFERENCES rental_payments(identification) ON DELETE RESTRICT,
      deposit_payment_identification INTEGER NOT NULL REFERENCES rental_payments(identification) ON DELETE RESTRICT,
      idempotency_key TEXT NOT NULL UNIQUE,
      request_hash TEXT NOT NULL,
      previous_payload TEXT NOT NULL,
      new_payload TEXT NOT NULL,
      reason TEXT NOT NULL,
      actor_name TEXT NOT NULL DEFAULT '',
      actor_role TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );`);
    db.prepare("INSERT OR IGNORE INTO schema_migrations(version,name) VALUES (107,?)")
      .run("atomic auditable rental receipt and deposit split");
    db.exec(`CREATE TABLE IF NOT EXISTS rental_assignment_balance_reconciliation_actions (
      identification INTEGER PRIMARY KEY,
      rental_identification INTEGER NOT NULL REFERENCES rentals(identification) ON DELETE RESTRICT,
      idempotency_key TEXT NOT NULL UNIQUE,
      request_hash TEXT NOT NULL,
      previous_payload TEXT NOT NULL,
      new_payload TEXT NOT NULL,
      reason TEXT NOT NULL,
      actor_name TEXT NOT NULL DEFAULT '',
      actor_role TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );`);
    db.prepare("INSERT OR IGNORE INTO schema_migrations(version,name) VALUES (108,?)")
      .run("audited vehicle-level accounts receivable and deferred revenue reclassification");
    // Older databases can carry schema version 1 without the contract-term
    // table because that table was introduced after the original accounting
    // migration. Ensure the table exists before applying the additive column.
    db.exec(`CREATE TABLE IF NOT EXISTS rental_contract_terms (
      identification INTEGER PRIMARY KEY,
      rental_identification INTEGER NOT NULL REFERENCES rentals(identification),
      effective_date TEXT NOT NULL,
      service_start_date TEXT NOT NULL,
      service_end_date TEXT NOT NULL,
      amount_cents INTEGER NOT NULL,
      adjustment_reason TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`);
    addColumn(db,"rental_contract_terms","revenue_allocation_method","TEXT NOT NULL DEFAULT 'calendar_month' CHECK(revenue_allocation_method IN ('calendar_month','service_days'))");
    db.exec(`CREATE TABLE IF NOT EXISTS rental_revenue_allocation_actions (
      identification INTEGER PRIMARY KEY,
      rental_identification INTEGER NOT NULL REFERENCES rentals(identification) ON DELETE RESTRICT,
      contract_term_identification INTEGER NOT NULL REFERENCES rental_contract_terms(identification) ON DELETE RESTRICT,
      idempotency_key TEXT NOT NULL UNIQUE,
      request_hash TEXT NOT NULL,
      previous_payload TEXT NOT NULL,
      new_payload TEXT NOT NULL,
      reason TEXT NOT NULL,
      actor_name TEXT NOT NULL DEFAULT '',
      actor_role TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );`);
    db.prepare("INSERT OR IGNORE INTO schema_migrations(version,name) VALUES (109,?)")
      .run("effective revenue allocation method for fixed rental contract terms");
  })();
  db.transaction(() => {
    db.exec(`CREATE TABLE IF NOT EXISTS accounts (
      identification INTEGER PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      account_type TEXT NOT NULL CHECK(account_type IN ('asset','contra_asset','liability','equity','revenue','expense')),
      normal_balance TEXT NOT NULL CHECK(normal_balance IN ('debit','credit')),
      active INTEGER NOT NULL DEFAULT 1
    )`);
    db.prepare("INSERT INTO accounts(code,name,account_type,normal_balance) VALUES ('1190','Confirmed receipts awaiting bank reconciliation','asset','debit') ON CONFLICT(code) DO NOTHING").run();
    db.prepare("INSERT INTO accounts(code,name,account_type,normal_balance) VALUES ('2220','Customer reimbursements awaiting expense reconciliation','liability','credit') ON CONFLICT(code) DO NOTHING").run();
    db.exec(`CREATE TABLE IF NOT EXISTS confirmed_receipt_clearings (
      identification INTEGER PRIMARY KEY,
      reconciliation_identification INTEGER NOT NULL UNIQUE REFERENCES rental_payment_reconciliations(identification) ON DELETE RESTRICT,
      rental_identification INTEGER NOT NULL REFERENCES rentals(identification) ON DELETE RESTRICT,
      journal_entry_identification INTEGER NOT NULL UNIQUE REFERENCES journal_entries(identification) ON DELETE RESTRICT,
      amount_cents INTEGER NOT NULL CHECK(amount_cents > 0),
      adjustment_date TEXT NOT NULL,
      reason TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'awaiting_bank' CHECK(status IN ('awaiting_bank','matched')),
      payment_identification INTEGER UNIQUE REFERENCES rental_payments(identification) ON DELETE RESTRICT,
      idempotency_key TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      matched_at TEXT,
      CHECK((status='awaiting_bank' AND payment_identification IS NULL AND matched_at IS NULL) OR
        (status='matched' AND payment_identification IS NOT NULL AND matched_at IS NOT NULL))
    );
    CREATE INDEX IF NOT EXISTS confirmed_receipt_clearings_rental_status_idx
      ON confirmed_receipt_clearings(rental_identification,status,identification);`);
    db.prepare("INSERT OR IGNORE INTO schema_migrations(version,name) VALUES (110,?)")
      .run("confirmed rental receipts held in noncash clearing until bank matched");
    addColumn(db,"rental_payment_reconciliations","applies_to_reconciliation_identification","INTEGER REFERENCES rental_payment_reconciliations(identification) ON DELETE RESTRICT");
    db.exec("CREATE INDEX IF NOT EXISTS rental_payment_reconciliation_applies_to_idx ON rental_payment_reconciliations(applies_to_reconciliation_identification) WHERE applies_to_reconciliation_identification IS NOT NULL");
    db.prepare("INSERT OR IGNORE INTO schema_migrations(version,name) VALUES (111,?)")
      .run("link confirmed partial payments to a management balance snapshot");
    db.exec(`CREATE TABLE IF NOT EXISTS rental_collection_plans (
      identification INTEGER PRIMARY KEY,
      rental_identification INTEGER NOT NULL REFERENCES rentals(identification) ON DELETE RESTRICT,
      management_balance_reconciliation_identification INTEGER NOT NULL REFERENCES rental_payment_reconciliations(identification) ON DELETE RESTRICT,
      current_version INTEGER NOT NULL DEFAULT 0 CHECK(current_version>=0),
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','cancelled')),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(rental_identification,management_balance_reconciliation_identification)
    );
    CREATE TABLE IF NOT EXISTS rental_collection_plan_versions (
      identification INTEGER PRIMARY KEY,
      plan_identification INTEGER NOT NULL REFERENCES rental_collection_plans(identification) ON DELETE RESTRICT,
      version INTEGER NOT NULL CHECK(version>0),
      total_cents INTEGER NOT NULL CHECK(total_cents>0),
      request_hash TEXT NOT NULL,
      idempotency_key TEXT NOT NULL UNIQUE,
      reason TEXT NOT NULL,
      actor_name TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(plan_identification,version)
    );
    CREATE TABLE IF NOT EXISTS rental_collection_plan_installments (
      identification INTEGER PRIMARY KEY,
      plan_version_identification INTEGER NOT NULL REFERENCES rental_collection_plan_versions(identification) ON DELETE RESTRICT,
      installment_ordinal INTEGER NOT NULL CHECK(installment_ordinal>0),
      amount_cents INTEGER NOT NULL CHECK(amount_cents>0),
      due_date TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(plan_version_identification,installment_ordinal)
    );
    CREATE TABLE IF NOT EXISTS rental_collection_plan_allocations (
      identification INTEGER PRIMARY KEY,
      plan_identification INTEGER NOT NULL REFERENCES rental_collection_plans(identification) ON DELETE RESTRICT,
      installment_identification INTEGER NOT NULL REFERENCES rental_collection_plan_installments(identification) ON DELETE RESTRICT,
      source_type TEXT NOT NULL CHECK(source_type IN ('posted_payment','confirmed_receipt')),
      rental_payment_identification INTEGER REFERENCES rental_payments(identification) ON DELETE RESTRICT,
      payment_reconciliation_identification INTEGER REFERENCES rental_payment_reconciliations(identification) ON DELETE RESTRICT,
      amount_cents INTEGER NOT NULL CHECK(amount_cents>0),
      idempotency_key TEXT NOT NULL UNIQUE,
      reason TEXT NOT NULL,
      actor_name TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CHECK((source_type='posted_payment' AND rental_payment_identification IS NOT NULL AND payment_reconciliation_identification IS NULL)
        OR (source_type='confirmed_receipt' AND rental_payment_identification IS NULL AND payment_reconciliation_identification IS NOT NULL))
    );
    CREATE INDEX IF NOT EXISTS rental_collection_plan_rental_idx ON rental_collection_plans(rental_identification,status,identification);
    CREATE INDEX IF NOT EXISTS rental_collection_plan_installment_idx ON rental_collection_plan_installments(plan_version_identification,installment_ordinal);
    CREATE INDEX IF NOT EXISTS rental_collection_plan_allocation_idx ON rental_collection_plan_allocations(installment_identification,identification);`);
    db.prepare("INSERT OR IGNORE INTO schema_migrations(version,name) VALUES (112,?)")
      .run("auditable collection plans for confirmed management balances");
  })();
}

export type StoredJournalLine = JournalLine & {
  vehicleId?: number | null;
  rentalId?: number | null;
  expenseId?: number | null;
  shareholderEntityId?: number | null;
  memo?: string;
};

export function postJournal(
  db: Database.Database,
  input: {
    entityId: number;
    date: string;
    memo: string;
    sourceType: string;
    sourceId: number;
    sourceVersion?: number;
    idempotencyKey: string;
    lines: StoredJournalLine[];
    reversalOf?: number | null;
  },
) {
  validateJournalLines(input.lines);
  const existing = db.prepare("SELECT identification FROM journal_entries WHERE idempotency_key=?")
    .get(input.idempotencyKey) as { identification: number } | undefined;
  if (existing) return existing.identification;
  const entry = db.prepare(`INSERT INTO journal_entries
    (entity_identification,entry_date,memo,source_type,source_identification,source_version,idempotency_key,reverses_entry_identification,status)
    VALUES (@entityId,@date,@memo,@sourceType,@sourceId,@sourceVersion,@idempotencyKey,@reversalOf,@status)`)
    .run({ ...input, sourceVersion: input.sourceVersion || 1, reversalOf: input.reversalOf || null, status: input.reversalOf ? "reversal" : "posted" });
  const entryId = Number(entry.lastInsertRowid);
  const accountId = db.prepare("SELECT identification FROM accounts WHERE code=?");
  const insertLine = db.prepare(`INSERT INTO journal_lines
    (journal_entry_identification,account_identification,debit_cents,credit_cents,vehicle_identification,rental_identification,expense_identification,shareholder_entity_identification,memo)
    VALUES (?,?,?,?,?,?,?,?,?)`);
  for (const line of input.lines) {
    const account = accountId.get(line.accountCode) as { identification: number } | undefined;
    if (!account) throw new Error(`Unknown ledger account ${line.accountCode}`);
    insertLine.run(entryId, account.identification, line.debitCents, line.creditCents,
      line.vehicleId ?? null, line.rentalId ?? null, line.expenseId ?? null,
      line.shareholderEntityId ?? null, line.memo || "");
  }
  return entryId;
}

export function reverseActiveSourceJournals(
  db: Database.Database,
  sourceType: string,
  sourceId: number,
  reversalDate: string,
  reason: string,
) {
  const originals = db.prepare(`SELECT je.* FROM journal_entries je
    WHERE je.source_type=? AND je.source_identification=?
      AND NOT EXISTS (SELECT 1 FROM journal_entries reversal WHERE reversal.reverses_entry_identification=je.identification)`)
    .all(sourceType, sourceId) as any[];
  for (const original of originals) {
    const lines = db.prepare(`SELECT a.code AS accountCode,jl.debit_cents AS debitCents,jl.credit_cents AS creditCents,
      jl.vehicle_identification AS vehicleId,jl.rental_identification AS rentalId,jl.expense_identification AS expenseId,
      jl.shareholder_entity_identification AS shareholderEntityId,jl.memo
      FROM journal_lines jl JOIN accounts a ON a.identification=jl.account_identification
      WHERE jl.journal_entry_identification=?`).all(original.identification) as StoredJournalLine[];
    const key = `reversal:${original.identification}`;
    postJournal(db, {
      entityId: original.entity_identification,
      date: reversalDate,
      memo: `Reverse ${original.memo}: ${reason}`,
      sourceType: `reversal:${sourceType}`,
      sourceId,
      sourceVersion: original.source_version + 1,
      idempotencyKey: key,
      lines: reverseJournalLines(lines),
      reversalOf: original.identification,
    });
  }
}

export const getLedgerAccountBalanceCents = (
  db: Database.Database,
  accountCode: string,
  entityId: number,
  rentalId?: number,
) => {
  const row = db.prepare(`SELECT COALESCE(SUM(jl.debit_cents-jl.credit_cents),0) AS balance
    FROM journal_lines jl JOIN journal_entries je ON je.identification=jl.journal_entry_identification
    JOIN accounts a ON a.identification=jl.account_identification
    WHERE a.code=? AND je.entity_identification=? AND (? IS NULL OR jl.rental_identification=?)`)
    .get(accountCode, entityId, rentalId ?? null, rentalId ?? null) as { balance: number };
  return row.balance;
};

export function ensureRentalBaseContractTerm(db: Database.Database, rental: any) {
  if (rental.accounting_review_status !== "confirmed" || !rental.entity_identification || !Number.isSafeInteger(Number(rental.contract_amount_cents))) return;
  const exists = db.prepare("SELECT 1 FROM rental_contract_terms WHERE rental_identification=? LIMIT 1").get(rental.identification);
  if (exists) return;
  db.prepare(`INSERT INTO rental_contract_terms(rental_identification,effective_date,service_start_date,service_end_date,amount_cents,adjustment_reason)
    VALUES (?,?,?,?,?,'Confirmed base rental contract')`).run(rental.identification,rental.start_date,rental.start_date,rental.end_date,Number(rental.contract_amount_cents));
}

export function adjustRentalContract(db: Database.Database, input: any) {
  const rentalId=Number(input.rental_identification);
  const rental=db.prepare("SELECT * FROM rentals WHERE identification=? AND deleted_at IS NULL").get(rentalId) as any;
  if(!rental||rental.accounting_review_status!=="confirmed"||!rental.entity_identification||rental.contract_amount_cents==null)
    throw new Error("Confirm this rental's entity and contract amount before adjusting it");
  if(!validDate(input.effective_date)) throw new Error("Enter a valid contract adjustment date");
  let delta=Number(input.delta_cents);
  const reason=String(input.reason||"").trim();
  if(reason.length<8) throw new Error("Explain the extension, early return, cancellation, or price change");
  const oldEndDay=Math.max(Date.parse(`${rental.end_date}T00:00:00.000Z`),Date.parse(`${rental.start_date}T00:00:00.000Z`)+86400000);
  const oldEnd=new Date(oldEndDay).toISOString().slice(0,10);
  const newEnd=validDate(input.new_end_date)?String(input.new_end_date):String(rental.end_date);
  if(newEnd<rental.start_date) throw new Error("Updated service end date cannot precede the rental start");
  const newEndDay=Math.max(Date.parse(`${newEnd}T00:00:00.000Z`),Date.parse(`${rental.start_date}T00:00:00.000Z`)+86400000);
  const isEarlyReturn=newEndDay<oldEndDay;
  const isExtension=newEndDay>oldEndDay;
  if(isEarlyReturn&&input.effective_date!==newEnd) throw new Error("Early-return adjustment date must match the actual return / service end date");
  if(isExtension&&input.effective_date!==oldEnd) throw new Error("Extension adjustment date must match the first added service date");
  if(!isEarlyReturn&&!isExtension&&(Date.parse(`${input.effective_date}T00:00:00.000Z`)<Date.parse(`${rental.start_date}T00:00:00.000Z`)||Date.parse(`${input.effective_date}T00:00:00.000Z`)>=oldEndDay))
    throw new Error("Adjustment date must fall within the rental service period");
  const latestPosted=db.prepare("SELECT MAX(entry_date) AS latest FROM journal_entries WHERE source_type='rental_recognition' AND source_identification=?").get(rentalId) as any;
  if(latestPosted.latest&&input.effective_date<latestPosted.latest)
    throw new Error("Adjustment date cannot predate already posted service revenue; use the posted date or a later date to preserve history");
  postRentalRecognitionThrough(db,rental,input.effective_date);
  const revenueEarned=Math.max(0,-getLedgerAccountBalanceCents(db,"4000",Number(rental.entity_identification),rentalId));
  const unearned=Math.max(0,Number(rental.contract_amount_cents)-revenueEarned);
  if(isEarlyReturn&&!Number.isSafeInteger(delta)) delta=-unearned;
  if(!Number.isSafeInteger(delta)||delta===0) throw new Error("Contract change must be a non-zero whole-cent amount");
  if(isEarlyReturn&&delta!==-unearned) throw new Error("Early return must reverse the entire unearned contract amount; enter the actual return date and let the ledger calculate it");
  if(isExtension&&delta<0) throw new Error("An extension cannot reduce the contract total");
  if(delta<0&&Math.abs(delta)>unearned)
    throw new Error("A reduction cannot exceed the contract amount not yet earned");
  const newTotal=Number(rental.contract_amount_cents)+delta;
  if(newTotal<0) throw new Error("Contract total cannot be negative");
  const startDate=isEarlyReturn?newEnd:isExtension?oldEnd:input.effective_date;
  const termEnd=isEarlyReturn?oldEnd:newEnd;
  db.prepare("INSERT INTO contract_adjustments(rental_identification,effective_date,delta_cents,reason) VALUES (?,?,?,?)")
    .run(rentalId,input.effective_date,delta,reason);
  db.prepare(`INSERT INTO rental_contract_terms(rental_identification,effective_date,service_start_date,service_end_date,amount_cents,adjustment_reason)
    VALUES (?,?,?,?,?,?)`).run(rentalId,input.effective_date,startDate,termEnd,delta,reason);
  db.prepare("UPDATE rentals SET contract_amount_cents=?,contract_version=contract_version+1,end_date=? WHERE identification=?").run(newTotal,newEnd,rentalId);
  const updated=db.prepare("SELECT * FROM rentals WHERE identification=?").get(rentalId) as any;
  db.prepare("INSERT INTO source_record_audit(source_type,source_identification,action,previous_payload,new_payload,reason) VALUES ('rental',?,'updated',?,?,?)")
    .run(rentalId,JSON.stringify(rental),JSON.stringify(updated),`Contract adjustment: ${reason}`);
  postRentalRecognitionThrough(db,updated,new Date().toISOString().slice(0,10));
  return {rental:updated,adjustment:db.prepare("SELECT * FROM contract_adjustments WHERE identification=last_insert_rowid()").get()};
}

/** Append a dated rental price adjustment without rewriting prior recognition journals. */
export function appendRentalSwitchContractAdjustment(db: Database.Database, input: {
  rental_identification: number; effective_date: string; service_end_date?: string; delta_cents: number; reason: string;
}) {
  const rentalId = Number(input.rental_identification);
  const rental = db.prepare("SELECT * FROM rentals WHERE identification=? AND deleted_at IS NULL").get(rentalId) as any;
  if (!rental || rental.accounting_review_status !== "confirmed" || !rental.entity_identification || rental.contract_amount_cents == null || !Number.isSafeInteger(Number(rental.contract_amount_cents)))
    throw new Error("Confirm the rental entity and contract amount before changing switch pricing.");
  const serviceEnd = input.service_end_date || String(rental.end_date);
  if (!validDate(input.effective_date) || input.effective_date < rental.start_date || input.effective_date >= serviceEnd || serviceEnd > rental.end_date)
    throw new Error("Switch pricing date must be inside the rental service period.");
  const delta = Number(input.delta_cents);
  if (!Number.isSafeInteger(delta)) throw new Error("Switch price change must be whole cents.");
  if (!delta) return db.prepare("SELECT * FROM rentals WHERE identification=?").get(rentalId) as any;
  const reason = String(input.reason || "").trim();
  if (reason.length < 8) throw new Error("Explain the agreed vehicle-switch price change.");
  const newTotal = Number(rental.contract_amount_cents) + delta;
  if (newTotal < 0) throw new Error("Switch price change cannot make the contract total negative.");
  // Switch prices can change historically. Recognition is recalculated below via
  // append-only journal deltas, and the payment ledger remains untouched.
  db.prepare("INSERT INTO contract_adjustments(rental_identification,effective_date,delta_cents,reason) VALUES (?,?,?,?)")
    .run(rentalId, input.effective_date, delta, reason);
  db.prepare(`INSERT INTO rental_contract_terms(rental_identification,effective_date,service_start_date,service_end_date,amount_cents,adjustment_reason)
    VALUES (?,?,?,?,?,?)`).run(rentalId, input.effective_date, input.effective_date, serviceEnd, delta, reason);
  db.prepare("UPDATE rentals SET contract_amount_cents=?,contract_version=contract_version+1 WHERE identification=?").run(newTotal, rentalId);
  return db.prepare("SELECT * FROM rentals WHERE identification=?").get(rentalId) as any;
}

const accountCodeForFinancialAccount = (
  db: Database.Database,
  entityId: number,
  financialAccountId: number | null,
) => {
  if (!financialAccountId) return "1000";
  const account = db.prepare(`SELECT a.code FROM financial_accounts fa
    JOIN accounts a ON a.identification=fa.ledger_account_identification
    WHERE fa.identification=? AND fa.entity_identification=? AND fa.active=1`)
    .get(financialAccountId, entityId) as { code: string } | undefined;
  if (!account) throw new Error("Select a valid cash, bank, or card account for this entity");
  return account.code;
};

function rentalRevenueTargetsByMonthVehicle(
  db: Database.Database,
  rental: any,
  assignments: VehicleAssignment[],
  throughDate: string,
) {
  const terms = db.prepare("SELECT * FROM rental_contract_terms WHERE rental_identification=? ORDER BY identification")
    .all(Number(rental.identification)) as any[];
  const usableTerms = terms.length ? terms : [{
    identification: Number(rental.contract_version || 1), effective_date: rental.start_date,
    service_start_date: rental.start_date, service_end_date: rental.end_date,
    amount_cents: Number(rental.contract_amount_cents),
  }];
  const accruedByMonthVehicle = new Map<string, number>();
  for (const term of usableTerms) {
    const amount = Number(term.amount_cents);
    if (!Number.isSafeInteger(amount) || amount === 0) continue;
    let parts: Map<string, number>;
    try {
      parts = term.revenue_allocation_method === "service_days"
        ? allocateFixedRentalContractByMonth(Math.abs(amount),String(term.service_start_date),String(term.service_end_date),throughDate)
        : recognizeRentalRevenueByMonth(Math.abs(amount), String(term.service_start_date), String(term.service_end_date), throughDate);
    }
    catch { continue; }
    const serviceStart = String(term.service_start_date), serviceEnd = String(term.service_end_date);
    const overlaps = assignments.map((assignment) => {
      const start = assignment.start_date > serviceStart ? assignment.start_date : serviceStart;
      const end = assignment.end_date < serviceEnd ? assignment.end_date : serviceEnd;
      const days = start === end && serviceStart === serviceEnd && assignment.start_date === serviceStart && assignment.end_date === serviceEnd
        ? 1 : Math.max(0, (Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000);
      return { assignment, start, end, days };
    }).filter((row) => row.days > 0);
    if (!overlaps.length) continue;
    for (const [month, value] of parts) {
      const monthStart = `${month}-01`;
      const [year, monthNumber] = month.split("-").map(Number);
      const nextMonth = new Date(Date.UTC(year, monthNumber, 1)).toISOString().slice(0, 10);
      const monthOverlaps = overlaps.map((row) => {
        const start = row.start > monthStart ? row.start : monthStart;
        // `value` is already accrued only through `throughDate`. Allocate that
        // partial-month amount only over assignment service days that have
        // elapsed. Using the complete calendar month gives future assignment
        // days a share of revenue that has not yet been earned.
        const earnedThroughExclusive = throughDate < nextMonth
          ? (throughDate < serviceEnd ? new Date(Date.parse(`${throughDate}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10) : nextMonth)
          : nextMonth;
        const monthEndExclusive = row.end < nextMonth ? row.end : nextMonth;
        const end = monthEndExclusive < earnedThroughExclusive ? monthEndExclusive : earnedThroughExclusive;
        if (serviceStart === serviceEnd && row.assignment.start_date === serviceStart && row.assignment.end_date === serviceEnd && monthStart <= serviceStart && serviceStart < nextMonth) return 1;
        return Math.max(0, (Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000);
      });
      const monthServiceDays = monthOverlaps.reduce((sum, days) => sum + days, 0);
      if (!monthServiceDays) continue;
      const shares = monthOverlaps.map((days) => Math.floor(value * days / monthServiceDays));
      let residual = value - shares.reduce((sum, share) => sum + share, 0);
      for (let index = 0; residual > 0; index = (index + 1) % shares.length, residual--) shares[index]++;
      overlaps.forEach((row, index) => {
        const key = `${month}|${row.assignment.vehicle_identification}`;
        accruedByMonthVehicle.set(key, (accruedByMonthVehicle.get(key) || 0) + Math.sign(amount) * shares[index]);
      });
    }
  }
  return accruedByMonthVehicle;
}

export function rentalRecognitionTargetsForAssignments(
  db: Database.Database,
  rental: any,
  rawAssignments: unknown,
  throughDate: string,
): { valid: true; assignments: VehicleAssignment[]; rows: { month: string; vehicle_identification: number; revenue_cents: number }[] } | { valid: false; error: string } {
  const vehicleIds = new Set((db.prepare("SELECT identification FROM cars").all() as { identification: number }[]).map((row) => Number(row.identification)));
  const validated = validateVehicleAssignments(rental, rawAssignments, vehicleIds);
  if (!validated.valid) return validated;
  const target = rentalRevenueTargetsByMonthVehicle(db, rental, validated.assignments, throughDate);
  return { valid: true, assignments: validated.assignments, rows: [...target.entries()].map(([key, revenue_cents]) => {
    const split = key.indexOf("|");
    return { month: key.slice(0, split), vehicle_identification: Number(key.slice(split + 1)), revenue_cents };
  }) };
}

export type AssignmentReconciliationPreview = {
  rental_identification: number;
  through_date: string;
  current_assignments: VehicleAssignment[];
  proposed_assignments: VehicleAssignment[];
  by_month: { month: string; vehicle_identification: number | null; current_revenue_cents: number; target_revenue_cents: number; delta_cents: number }[];
  expense_by_month: { month: string; expense_identification: number; account_code: string; vehicle_identification: number | null; current_expense_cents: number; target_expense_cents: number; delta_cents: number }[];
  linked_expense_assignments: { expense_identification: number; service_date: string; current_vehicle_identification: number | null; target_vehicle_identification: number | null }[];
  blockers: string[];
  preview_hash: string;
};

const assignmentVehicleOnServiceDate = (assignments: VehicleAssignment[], serviceDate: string, rental: any) => {
  if (rental.start_date === rental.end_date && serviceDate === rental.start_date) return assignments[0]?.vehicle_identification ?? null;
  return assignments.find((assignment) => assignment.start_date <= serviceDate && serviceDate < assignment.end_date)?.vehicle_identification ?? null;
};

/** Build a read-only snapshot whose hash binds approval to the current contract and posted vehicle balances. */
export function buildRentalAssignmentReconciliationPreview(
  db: Database.Database,
  rentalId: number,
  rawAssignments: unknown,
  throughDate: string,
  extraBlockers: string[] = [],
): AssignmentReconciliationPreview | null {
  const rental = db.prepare("SELECT * FROM rentals WHERE identification=? AND deleted_at IS NULL").get(rentalId) as any;
  if (!rental) return null;
  const vehicleIds = new Set((db.prepare("SELECT identification FROM cars").all() as { identification: number }[]).map((row) => Number(row.identification)));
  const currentValidation = validateVehicleAssignments(rental, rental.vehicle_assignments_json || "[]", vehicleIds);
  const proposedValidation = validateVehicleAssignments(rental, rawAssignments, vehicleIds);
  const blockers = [...extraBlockers];
  if (!currentValidation.valid) blockers.push(`Current assignment timeline is invalid: ${currentValidation.error}`);
  if (!proposedValidation.valid) blockers.push(`Proposed assignment timeline is invalid: ${proposedValidation.error}`);
  if (rental.accounting_review_status !== "confirmed" || !rental.entity_identification || !Number.isSafeInteger(Number(rental.contract_amount_cents)))
    blockers.push("Confirm the rental entity and contract amount before reconciling vehicle revenue.");
  const linkedExpenses = db.prepare("SELECT * FROM expenses WHERE rental_identification=? ORDER BY identification").all(rentalId) as any[];
  const linked_expense_assignments: AssignmentReconciliationPreview["linked_expense_assignments"] = [];
  const expense_by_month: AssignmentReconciliationPreview["expense_by_month"] = [];
  const expenseJournalSnapshots: any[] = [];
  for (const expense of linkedExpenses) {
    const serviceDate = String(expense.incurred_date || expense.date || "");
    const targetVehicleId = proposedValidation.valid ? assignmentVehicleOnServiceDate(proposedValidation.assignments, serviceDate, rental) : null;
    linked_expense_assignments.push({ expense_identification: Number(expense.identification), service_date: serviceDate,
      current_vehicle_identification: expense.vehicle_identification == null ? null : Number(expense.vehicle_identification),
      target_vehicle_identification: targetVehicleId });
    if (targetVehicleId == null) blockers.push(`Linked expense #${expense.identification} (${serviceDate || "no service date"}) falls outside the proposed assignment timeline; its vehicle attribution cannot be inferred.`);
    const category = String(expense.category || "").toLowerCase();
    const treatment = String(expense.treatment || "").toLowerCase();
    if (treatment === "capital")
      blockers.push(`Linked expense #${expense.identification} capitalizes an asset. Rental assignment history does not establish which vehicle received the improvement, and there is no asset subledger allocation to preserve; this correction stays blocked until that allocation is recorded explicitly.`);
    if (treatment === "loan_principal" || treatment === "shareholder_advance" || category.includes("finance payment"))
      blockers.push(`Linked expense #${expense.identification} affects financing or shareholder balances. Rental assignment history does not establish which vehicle owns the financed balance, so cash, principal, and liability attribution stay unchanged until an explicit debt allocation is available.`);
    if (category.includes("insurance") || treatment === "insurance_reimbursement")
      blockers.push(`Linked expense #${expense.identification} is insurance-related. Its insurance record has one vehicle for the full coverage period, and reimbursement postings reuse that vehicle attribution; this correction stays blocked until coverage and reimbursement amounts can be allocated across the dated vehicle segments with an audit trail.`);
    const insuranceLink = db.prepare("SELECT identification FROM insurance_records WHERE expense_identification=? OR reimbursement_expense_identification=? LIMIT 1")
      .get(Number(expense.identification), Number(expense.identification));
    if (insuranceLink) blockers.push(`Linked expense #${expense.identification} is attached to an insurance record. The record stores one vehicle for its full coverage period and its reimbursements reuse that attribution; this correction stays blocked until a dated coverage allocation and audit trail exist.`);

    const postedExpenseRows = db.prepare(`SELECT jl.identification AS journal_line_identification,jl.journal_entry_identification,
        je.entry_date,je.entity_identification,je.source_type,je.source_identification,je.idempotency_key,
        jl.account_identification,a.code AS account_code,a.account_type,a.normal_balance,jl.debit_cents,jl.credit_cents,
        jl.vehicle_identification,jl.rental_identification,jl.expense_identification,jl.memo
      FROM journal_lines jl JOIN journal_entries je ON je.identification=jl.journal_entry_identification
      JOIN accounts a ON a.identification=jl.account_identification
      WHERE jl.expense_identification=? AND je.entity_identification=?
      ORDER BY je.entry_date,je.identification,jl.identification`).all(Number(expense.identification), Number(expense.entity_identification)) as any[];
    expenseJournalSnapshots.push({ expense_identification: Number(expense.identification), rows: postedExpenseRows });
    const journalRows = postedExpenseRows.filter((row) => row.account_type === "expense").map((row) => ({
      month: String(row.entry_date).slice(0, 7), account_code: String(row.account_code), account_type: String(row.account_type),
      normal_balance: String(row.normal_balance), vehicle_identification: row.vehicle_identification == null ? null : Number(row.vehicle_identification),
      cents: Number(row.debit_cents) - Number(row.credit_cents),
    }));
    if (!journalRows.length) continue;
    if (journalRows.some((row) => row.normal_balance !== "debit")) {
      blockers.push(`Linked expense #${expense.identification} posts to a non-debit-normal expense account; its vehicle-only reclassification is unsupported.`);
      continue;
    }
    if (targetVehicleId == null) continue;
    const currentByMonthAccount = new Map<string, Map<number | null, number>>();
    for (const row of journalRows) {
      const key = `${row.month}|${row.account_code}`;
      const byVehicle = currentByMonthAccount.get(key) || new Map<number | null, number>();
      byVehicle.set(row.vehicle_identification, (byVehicle.get(row.vehicle_identification) || 0) + Number(row.cents));
      currentByMonthAccount.set(key, byVehicle);
    }
    for (const [key, currentByVehicle] of currentByMonthAccount) {
      const [month, accountCode] = key.split("|");
      const total = [...currentByVehicle.values()].reduce((sum, cents) => sum + cents, 0);
      const vehicles = new Set<number | null>([...currentByVehicle.keys(), targetVehicleId]);
      for (const vehicleId of vehicles) {
        const currentExpenseCents = currentByVehicle.get(vehicleId) || 0;
        const targetExpenseCents = vehicleId === targetVehicleId ? total : 0;
        const deltaCents = targetExpenseCents - currentExpenseCents;
        if (deltaCents) expense_by_month.push({ month, expense_identification: Number(expense.identification), account_code: accountCode,
          vehicle_identification: vehicleId, current_expense_cents: currentExpenseCents, target_expense_cents: targetExpenseCents, delta_cents: deltaCents });
      }
    }
  }
  const currentRevenueRows = rental.entity_identification ? db.prepare(`SELECT substr(je.entry_date,1,7) AS month,jl.vehicle_identification AS vehicleId,
      COALESCE(SUM(jl.credit_cents-jl.debit_cents),0) AS cents
    FROM journal_lines jl JOIN journal_entries je ON je.identification=jl.journal_entry_identification
    JOIN accounts a ON a.identification=jl.account_identification
    WHERE a.code='4000' AND je.entity_identification=? AND jl.rental_identification=?
    GROUP BY substr(je.entry_date,1,7),jl.vehicle_identification ORDER BY month,vehicleId`).all(Number(rental.entity_identification),rentalId) as {month:string;vehicleId:number|null;cents:number}[] : [];
  if (currentRevenueRows.some((row) => row.vehicleId == null)) blockers.push("Posted revenue includes lines without vehicle attribution and needs a separate historical review.");
  const current = new Map(currentRevenueRows.map((row) => [`${row.month}|${row.vehicleId == null ? "unassigned" : row.vehicleId}`, Number(row.cents)]));
  const targetsResult = rental.entity_identification
    ? rentalRecognitionTargetsForAssignments(db, rental, rawAssignments, throughDate)
    : { valid: false as const, error: "Rental entity is not confirmed." };
  const targets = new Map<string, number>();
  if (targetsResult.valid) for (const row of targetsResult.rows) targets.set(`${row.month}|${row.vehicle_identification}`, row.revenue_cents);
  const keys = new Set([...current.keys(), ...targets.keys()]);
  const by_month = [...keys].map((key) => {
    const split = key.indexOf("|");
    const vehicleKey = key.slice(split + 1);
    const current_revenue_cents = current.get(key) || 0;
    const target_revenue_cents = targets.get(key) || 0;
    return { month: key.slice(0, split), vehicle_identification: vehicleKey === "unassigned" ? null : Number(vehicleKey), current_revenue_cents, target_revenue_cents, delta_cents: target_revenue_cents - current_revenue_cents };
  }).sort((a, b) => a.month.localeCompare(b.month) || (a.vehicle_identification ?? 0) - (b.vehicle_identification ?? 0));
  const monthlyDeltas = new Map<string, number>();
  for (const row of by_month) monthlyDeltas.set(row.month, (monthlyDeltas.get(row.month) || 0) + row.delta_cents);
  if ([...monthlyDeltas.values()].some((delta) => delta !== 0)) blockers.push("The proposed assignment change would alter monthly rental revenue totals; use a separate contract adjustment instead.");
  const terms = db.prepare("SELECT effective_date,service_start_date,service_end_date,amount_cents FROM rental_contract_terms WHERE rental_identification=? ORDER BY identification").all(rentalId);
  const canonicalSnapshot = {
    rental: { identification: rental.identification, entity_identification: rental.entity_identification, accounting_review_status: rental.accounting_review_status,
      contract_amount_cents: rental.contract_amount_cents, contract_version: rental.contract_version, start_date: rental.start_date, end_date: rental.end_date },
    current_assignments: currentValidation.valid ? currentValidation.assignments : rental.vehicle_assignments_json,
    proposed_assignments: proposedValidation.valid ? proposedValidation.assignments : rawAssignments,
    terms, current_revenue_rows: currentRevenueRows, linked_expenses: linkedExpenses, expense_journal_rows: expenseJournalSnapshots,
    linked_expense_assignments, expense_by_month, blockers: [...new Set(blockers)], through_date: throughDate,
  };
  const preview_hash = createHash("sha256").update(JSON.stringify(canonicalSnapshot)).digest("hex");
  return { rental_identification: rentalId, through_date: throughDate,
    current_assignments: currentValidation.valid ? currentValidation.assignments : [],
    proposed_assignments: proposedValidation.valid ? proposedValidation.assignments : [],
    by_month, expense_by_month, linked_expense_assignments, blockers: [...new Set(blockers)], preview_hash };
}

export function postRentalAssignmentRevenueReclassification(
  db: Database.Database,
  input: { rental_identification: number; entity_identification: number; contract_version: number; by_month: AssignmentReconciliationPreview["by_month"]; idempotency_key: string; reason: string },
) {
  const grouped = new Map<string, AssignmentReconciliationPreview["by_month"]>();
  for (const row of input.by_month) grouped.set(row.month, [...(grouped.get(row.month) || []), row]);
  const entries: number[] = [];
  for (const [month, rows] of grouped) {
    const deltaTotal = rows.reduce((sum, row) => sum + row.delta_cents, 0);
    if (deltaTotal !== 0) throw new Error(`Assignment reclassification for ${month} does not reconcile to zero total revenue.`);
    const lines: StoredJournalLine[] = rows.filter((row) => row.vehicle_identification != null && row.delta_cents !== 0).map((row) => ({
      accountCode: "4000", debitCents: row.delta_cents < 0 ? -row.delta_cents : 0,
      creditCents: row.delta_cents > 0 ? row.delta_cents : 0,
      vehicleId: row.vehicle_identification, rentalId: input.rental_identification, memo: input.reason,
    }));
    if (!lines.length) continue;
    const monthEnd = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);
    entries.push(postJournal(db, { entityId: input.entity_identification, date: monthEnd,
      memo: `Approved vehicle revenue reclassification for rental #${input.rental_identification} (${month})`,
      sourceType: "rental_assignment_reconciliation", sourceId: input.rental_identification,
      sourceVersion: input.contract_version || 1,
      idempotencyKey: `rental-assignment-reconciliation:${input.rental_identification}:${input.idempotency_key}:${month}`,
      lines }));
  }
  return entries;
}

export function postRentalAssignmentExpenseReclassification(
  db: Database.Database,
  input: { rental_identification: number; entity_identification: number; contract_version: number; expense_by_month: AssignmentReconciliationPreview["expense_by_month"]; idempotency_key: string; reason: string },
) {
  const grouped = new Map<string, AssignmentReconciliationPreview["expense_by_month"]>();
  for (const row of input.expense_by_month) {
    const key = `${row.expense_identification}|${row.month}|${row.account_code}`;
    grouped.set(key, [...(grouped.get(key) || []), row]);
  }
  const entries: number[] = [];
  for (const [key, rows] of grouped) {
    const [expenseIdText, month, accountCode] = key.split("|");
    const expenseId = Number(expenseIdText);
    const deltaTotal = rows.reduce((sum, row) => sum + row.delta_cents, 0);
    if (deltaTotal !== 0) throw new Error(`Expense #${expenseId} reclassification for ${month} does not reconcile to zero in account ${accountCode}.`);
    const lines: StoredJournalLine[] = rows.filter((row) => row.delta_cents !== 0).map((row) => ({
      accountCode, debitCents: row.delta_cents > 0 ? row.delta_cents : 0,
      creditCents: row.delta_cents < 0 ? -row.delta_cents : 0,
      vehicleId: row.vehicle_identification, rentalId: input.rental_identification, expenseId, memo: input.reason,
    }));
    if (!lines.length) continue;
    const monthEnd = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);
    entries.push(postJournal(db, { entityId: input.entity_identification, date: monthEnd,
      memo: `Approved vehicle expense reclassification for rental #${input.rental_identification}, expense #${expenseId} (${month})`,
      sourceType: "rental_assignment_reconciliation", sourceId: input.rental_identification,
      sourceVersion: input.contract_version || 1,
      idempotencyKey: `rental-assignment-reconciliation:${input.rental_identification}:${input.idempotency_key}:expense:${expenseId}:${month}:${accountCode}`,
      lines }));
  }
  return entries;
}

export function postRentalRecognitionThrough(
  db: Database.Database,
  rental: any,
  throughDate: string,
) {
  const entityId = Number(rental.entity_identification);
  if (!entityId || !Number.isSafeInteger(Number(rental.contract_amount_cents)) || Number(rental.contract_amount_cents) < 0) return;
  const vehicleIds = new Set((db.prepare("SELECT identification FROM cars").all() as { identification: number }[]).map((row) => Number(row.identification)));
  const assignmentResult = validateVehicleAssignments(rental, rental.vehicle_assignments_json || "[]", vehicleIds);
  if (!assignmentResult.valid) {
    db.prepare("INSERT OR IGNORE INTO accounting_review_flags(source_type,source_identification,reason) VALUES ('rental',?,'Invalid vehicle assignment timeline; revenue recognition held for review')").run(rental.identification);
    return;
  }
  const assignments = assignmentResult.assignments;
  const accruedByMonthVehicle = rentalRevenueTargetsByMonthVehicle(db, rental, assignments, throughDate);
  const months = new Set([...accruedByMonthVehicle.keys()].map((key) => key.slice(0, 7)));
  for (const month of months) {
    const desiredByVehicle = new Map<number, number>();
    for (const [key, value] of accruedByMonthVehicle) if (key.startsWith(`${month}|`)) desiredByVehicle.set(Number(key.slice(8)), value);
    const currentByVehicle = new Map<number, number>();
    const currentRows = db.prepare(`SELECT jl.vehicle_identification AS vehicleId,
        COALESCE(SUM(jl.credit_cents-jl.debit_cents),0) AS cents
      FROM journal_lines jl JOIN journal_entries je ON je.identification=jl.journal_entry_identification
      JOIN accounts a ON a.identification=jl.account_identification
      WHERE a.code='4000' AND je.entity_identification=? AND jl.rental_identification=?
        AND substr(je.entry_date,1,7)=?
      GROUP BY jl.vehicle_identification`).all(entityId,rental.identification,month) as {vehicleId:number|null;cents:number}[];
    for (const row of currentRows) if (row.vehicleId != null) currentByVehicle.set(Number(row.vehicleId),Number(row.cents));
    const reconciliationVehicleIds = new Set([...desiredByVehicle.keys(),...currentByVehicle.keys()]);
    const desiredCents = [...desiredByVehicle.values()].reduce((sum, value) => sum + value, 0);
    if (desiredCents < 0) continue;
    const monthEnd = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);
    const entryDate = monthEnd < throughDate ? monthEnd : throughDate;
    const desiredSignature = [...reconciliationVehicleIds].sort((a,b)=>a-b).map((id)=>`${id}:${desiredByVehicle.get(id)||0}`).join(",");
    const lines: StoredJournalLine[] = [];
    let deltaTotal = 0;
    for (const vehicleId of reconciliationVehicleIds) {
      const desiredVehicleCents=desiredByVehicle.get(vehicleId)||0;
      const currentVehicleRevenue=currentByVehicle.get(vehicleId)||0;
      const deltaCents = desiredVehicleCents - currentVehicleRevenue;
      if (!deltaCents) continue;
      deltaTotal += deltaCents;
      const vehicleAccountBalance = (accountCode: string) => (db.prepare(`SELECT COALESCE(SUM(jl.debit_cents-jl.credit_cents),0) AS balance
        FROM journal_lines jl JOIN journal_entries je ON je.identification=jl.journal_entry_identification
        JOIN accounts a ON a.identification=jl.account_identification
        WHERE a.code=? AND je.entity_identification=? AND jl.rental_identification=? AND jl.vehicle_identification=?`)
        .get(accountCode,entityId,rental.identification,vehicleId) as {balance:number}).balance;
      if (deltaCents > 0) {
        const deferredRelease=Math.min(deltaCents,Math.max(0,-vehicleAccountBalance("2100")));
        if(deferredRelease) lines.push({ accountCode:"2100",debitCents:deferredRelease,creditCents:0,vehicleId,rentalId:rental.identification });
        if(deltaCents>deferredRelease) lines.push({ accountCode: "1100", debitCents: deltaCents-deferredRelease, creditCents: 0, vehicleId, rentalId: rental.identification });
        lines.push({ accountCode: "4000", debitCents: 0, creditCents: deltaCents, vehicleId, rentalId: rental.identification });
      } else {
        const adjustment = Math.abs(deltaCents);
        const receivableRelease=Math.min(adjustment,Math.max(0,vehicleAccountBalance("1100")));
        if(receivableRelease) lines.push({ accountCode:"1100",debitCents:0,creditCents:receivableRelease,vehicleId,rentalId:rental.identification });
        if(adjustment>receivableRelease) lines.push({ accountCode:"2100",debitCents:0,creditCents:adjustment-receivableRelease,vehicleId,rentalId:rental.identification });
        lines.push({ accountCode: "4000", debitCents: adjustment, creditCents: 0, vehicleId, rentalId: rental.identification });
      }
    }
    if (!lines.length) continue;
    const validLines = lines.filter((line) => line.debitCents > 0 || line.creditCents > 0);
    postJournal(db, {
      entityId,
      date: entryDate,
      memo: `Rental service revenue recognition ${month}`,
      sourceType: "rental_recognition",
      sourceId: rental.identification,
      sourceVersion: Number(rental.contract_version || 1),
      idempotencyKey: `rental-recognition:${rental.identification}:${rental.contract_version || 1}:${month}:${desiredSignature}:${deltaTotal}`,
      lines: validLines,
    });
  }
}

export function recordRentalPayment(db: Database.Database, input: any) {
  const rentalId = Number(input.rental_identification);
  const rental = db.prepare("SELECT * FROM rentals WHERE identification=? AND deleted_at IS NULL").get(rentalId) as any;
  if (!rental) throw new Error("Rental was not found");
  const entityId = Number(input.entity_identification || rental.entity_identification);
  if (!Number.isInteger(entityId) || entityId <= 0) throw new Error("Choose the entity that received or paid the funds");
  if (rental.entity_identification && Number(rental.entity_identification) !== entityId)
    throw new Error("Payment entity must match the rental operating entity");
  if (!rental.entity_identification)
    db.prepare("UPDATE rentals SET entity_identification=?,accounting_review_status='payment_recorded_contract_review_needed' WHERE identification=?")
      .run(entityId, rentalId);
  const allowed = new Set(["rental_receipt", "rental_refund", "deposit_receipt", "deposit_refund", "deposit_retained"]);
  const type = String(input.payment_type || "");
  if (!allowed.has(type)) throw new Error("Choose a valid payment or deposit transaction type");
  if (!validDate(input.transaction_date)) throw new Error("Enter a valid transaction date");
  const amount = Number(input.amount_cents);
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error("Amount must be positive whole cents");
  const method = String(input.payment_method || "").trim();
  if (!method || method.length > 40) throw new Error("Choose a payment method");
  if (type === "deposit_retained" && !String(input.notes || "").trim())
    throw new Error("Explain why the deposit was retained");
  const idempotencyKey = String(input.idempotency_key || "");
  if (!idempotencyKey || idempotencyKey.length > 100) throw new Error("Payment request is missing an idempotency key");
  const transactionReference = String(input.transaction_reference || "").slice(0, 120);
  const financialAccountId = input.financial_account_identification ? Number(input.financial_account_identification) : null;
  const status = input.status === "pending" ? "pending" : "posted";
  const notes = String(input.notes || "").slice(0, 1000);
  if (input.clearing_reconciliation_identification)
    throw new Error("Use the confirmed-receipt clearing match workflow so the payment is posted against clearing without double-counting rent");
  const pendingClearing = db.prepare(`SELECT c.identification FROM confirmed_receipt_clearings c
    JOIN rental_payment_reconciliations r ON r.identification=c.reconciliation_identification
    WHERE c.rental_identification=? AND c.status='awaiting_bank' AND r.payment_type=? LIMIT 1`)
    .get(rentalId,type);
  if (pendingClearing)
    throw new Error("A confirmed payment of this type is already held in the receipt-clearing account. Match it to bank evidence through the clearing workflow instead of recording another receipt.");
  const priorRequest = db.prepare("SELECT * FROM rental_payments WHERE idempotency_key=?").get(idempotencyKey) as any;
  if (priorRequest) {
    const sameRequest = Number(priorRequest.rental_identification) === rentalId &&
      Number(priorRequest.entity_identification) === entityId && priorRequest.payment_type === type &&
      Number(priorRequest.amount_cents) === amount && priorRequest.transaction_date === input.transaction_date &&
      priorRequest.payment_method === method && priorRequest.transaction_reference === transactionReference &&
      (priorRequest.financial_account_identification == null ? financialAccountId == null : Number(priorRequest.financial_account_identification) === financialAccountId) &&
      priorRequest.status === status && priorRequest.notes === notes;
    if (!sameRequest) throw new Error("This payment request key was already used for a different payment. Start a new payment entry.");
    return priorRequest;
  }
  const cashCode = accountCodeForFinancialAccount(db, entityId, input.financial_account_identification ? Number(input.financial_account_identification) : null);

  if (type === "rental_receipt") postRentalRecognitionThrough(db, rental, input.transaction_date);
  const accountBalances = {
    deferred: Math.max(0, -getLedgerAccountBalanceCents(db, "2100", entityId, rentalId)),
    receivable: Math.max(0, getLedgerAccountBalanceCents(db, "1100", entityId, rentalId)),
    deposits: Math.max(0, -getLedgerAccountBalanceCents(db, "2200", entityId, rentalId)),
    refundPayable: Math.max(0, -getLedgerAccountBalanceCents(db, "2210", entityId, rentalId)),
  };
  const priorRentalReceipts = (db.prepare(`SELECT COALESCE(SUM(CASE WHEN payment_type='rental_receipt' THEN amount_cents WHEN payment_type='rental_refund' THEN -amount_cents ELSE 0 END),0) AS balance
    FROM rental_payments WHERE rental_identification=? AND status='posted'`).get(rentalId) as { balance: number }).balance;
  if (type === "rental_refund" && amount > Math.max(0, priorRentalReceipts))
    throw new Error("Refund cannot exceed posted rental receipts");
  if (type === "deposit_refund" && amount > accountBalances.deposits)
    throw new Error("Deposit refund cannot exceed the recorded refundable deposit balance");
  if (type === "deposit_retained" && amount > accountBalances.deposits)
    throw new Error("Retained deposit cannot exceed the recorded refundable deposit balance");

  const created = db.prepare(`INSERT INTO rental_payments
    (rental_identification,entity_identification,payment_type,amount_cents,transaction_date,payment_method,transaction_reference,financial_account_identification,status,idempotency_key,notes)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(rentalId, entityId, type, amount, input.transaction_date, method,
      transactionReference, financialAccountId, status, idempotencyKey, notes);
  const paymentId = Number(created.lastInsertRowid);
  if (input.status !== "pending") {
    const dimensions = { vehicleId: rental.vehicle_identification, rentalId };
    let lines: StoredJournalLine[];
    if (type === "deposit_receipt") lines = [
      { accountCode: cashCode, debitCents: amount, creditCents: 0, ...dimensions },
      { accountCode: "2200", debitCents: 0, creditCents: amount, ...dimensions },
    ];
    else if (type === "deposit_refund") lines = [
      { accountCode: "2200", debitCents: amount, creditCents: 0, ...dimensions },
      { accountCode: cashCode, debitCents: 0, creditCents: amount, ...dimensions },
    ];
    else if (type === "deposit_retained") {
      const applyToReceivable=Math.min(amount,accountBalances.receivable);
      const otherIncome=amount-applyToReceivable;
      lines=[{accountCode:"2200",debitCents:amount,creditCents:0,...dimensions}];
      if(applyToReceivable) lines.push({accountCode:"1100",debitCents:0,creditCents:applyToReceivable,...dimensions});
      if(otherIncome) lines.push({accountCode:"4100",debitCents:0,creditCents:otherIncome,...dimensions});
    }
    else if (type === "rental_receipt") {
      const applyToReceivable = Math.min(amount, accountBalances.receivable);
      const toDeferred = amount - applyToReceivable;
      lines = [{ accountCode: cashCode, debitCents: amount, creditCents: 0, ...dimensions }];
      if (applyToReceivable) lines.push({ accountCode: "1100", debitCents: 0, creditCents: applyToReceivable, ...dimensions });
      if (toDeferred) lines.push({ accountCode: "2100", debitCents: 0, creditCents: toDeferred, ...dimensions });
    } else {
      lines = [{ accountCode: cashCode, debitCents: 0, creditCents: amount, ...dimensions }];
      const payableRelease=Math.min(amount,accountBalances.refundPayable);
      const afterPayable=amount-payableRelease;
      const releaseDeferred=Math.min(afterPayable,accountBalances.deferred);
      const revenueReduction=afterPayable-releaseDeferred;
      if(payableRelease) lines.push({accountCode:"2210",debitCents:payableRelease,creditCents:0,...dimensions});
      if (releaseDeferred) lines.push({ accountCode: "2100", debitCents: releaseDeferred, creditCents: 0, ...dimensions });
      if (revenueReduction) lines.push({ accountCode: "4000", debitCents: revenueReduction, creditCents: 0, ...dimensions });
    }
    postJournal(db, {
      entityId,
      date: input.transaction_date,
      memo: `${type.replaceAll("_", " ")} · rental #${rentalId}`,
      sourceType: "rental_payment",
      sourceId: paymentId,
      idempotencyKey: `rental-payment:${paymentId}:v1`,
      lines,
    });
  }
  const currentRental = db.prepare("SELECT * FROM rentals WHERE identification=?").get(rentalId);
  if (type === "rental_receipt") postRentalRecognitionThrough(db, currentRental, new Date().toISOString().slice(0, 10));
  return db.prepare("SELECT * FROM rental_payments WHERE identification=?").get(paymentId);
}

/** Preserve a confirmed amount without recording a dated payment or cash journal. */
export function recordConfirmedUnreconciledRentalPayment(db: Database.Database, input: any) {
  const rentalId = Number(input.rental_identification);
  const rental = db.prepare("SELECT identification FROM rentals WHERE identification=? AND deleted_at IS NULL").get(rentalId);
  if (!rental) throw new Error("Rental was not found");
  const confirmationType = String(input.confirmation_type || "payment_amount");
  if (!["payment_amount","balance_due"].includes(confirmationType)) throw new Error("Choose a confirmed payment amount or confirmed balance due");
  const paymentType = String(input.payment_type || "");
  if (!["rental_receipt", "rental_refund", "deposit_receipt", "deposit_refund"].includes(paymentType))
    throw new Error("Choose a supported payment or deposit type");
  if (confirmationType === "balance_due" && paymentType !== "rental_receipt") throw new Error("A confirmed balance due must be reconciled to a rental receipt");
  const amount = Number(input.amount_cents);
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error("Confirmed amount must be positive whole cents");
  const confirmedDate = input.confirmed_transaction_date == null || input.confirmed_transaction_date === ""
    ? null : String(input.confirmed_transaction_date);
  if (confirmedDate && !validDate(confirmedDate)) throw new Error("Enter a valid confirmed transaction date or leave it blank");
  const confirmedMethod = String(input.confirmed_payment_method || "").trim();
  if (confirmedMethod.length > 40) throw new Error("Confirmed payment method must be 40 characters or fewer");
  const confirmedReference = String(input.confirmed_reference || "").trim();
  if (confirmedReference.length > 120) throw new Error("Confirmed reference must be 120 characters or fewer");
  if (confirmationType === "balance_due" && (confirmedDate || confirmedMethod || confirmedReference))
    throw new Error("A balance due cannot have payment details before a dated receipt exists");
  const notes = String(input.notes || "").trim();
  if (notes.length > 1000) throw new Error("Confirmation notes must be 1000 characters or fewer");
  const idempotencyKey = String(input.idempotency_key || "").trim();
  if (!idempotencyKey || idempotencyKey.length > 120) throw new Error("Reconciliation confirmation is missing an idempotency key");
  const appliesToId = input.applies_to_reconciliation_identification == null || input.applies_to_reconciliation_identification === ""
    ? null : Number(input.applies_to_reconciliation_identification);
  const existing = db.prepare("SELECT * FROM rental_payment_reconciliations WHERE idempotency_key=?").get(idempotencyKey) as any;
  if (existing) {
    const sameRequest = Number(existing.rental_identification) === rentalId && existing.payment_type === paymentType
      && existing.confirmation_type === confirmationType
      && Number(existing.amount_cents) === amount
      && (existing.confirmed_transaction_date || null) === confirmedDate
      && existing.confirmed_payment_method === confirmedMethod
      && existing.confirmed_reference === confirmedReference && existing.notes === notes
      && (existing.applies_to_reconciliation_identification == null ? null : Number(existing.applies_to_reconciliation_identification)) === appliesToId;
    if (!sameRequest) throw new Error("This reconciliation request key was already used for different information");
    return existing;
  }
  if (appliesToId != null) {
    if (!Number.isSafeInteger(appliesToId) || appliesToId <= 0 || confirmationType !== "payment_amount" || paymentType !== "rental_receipt")
      throw new Error("Only a confirmed rental receipt can be applied to a confirmed management balance");
    const due = db.prepare("SELECT identification,amount_cents,status FROM rental_payment_reconciliations WHERE identification=? AND rental_identification=? AND confirmation_type='balance_due' AND payment_type='rental_receipt'").get(appliesToId,rentalId) as any;
    if (!due || due.status !== "confirmed_unreconciled") throw new Error("Choose an open confirmed balance for this rental");
    const applied = Number((db.prepare("SELECT COALESCE(SUM(amount_cents),0) AS total FROM rental_payment_reconciliations WHERE applies_to_reconciliation_identification=? AND confirmation_type='payment_amount' AND payment_type='rental_receipt'").get(appliesToId) as any).total || 0);
    if (applied + amount > Number(due.amount_cents)) throw new Error("Confirmed payments cannot exceed the linked management balance");
  }

  const result = db.prepare(`INSERT INTO rental_payment_reconciliations
    (rental_identification,confirmation_type,payment_type,amount_cents,confirmed_transaction_date,confirmed_payment_method,confirmed_reference,notes,idempotency_key,applies_to_reconciliation_identification)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).run(rentalId,confirmationType,paymentType,amount,confirmedDate,confirmedMethod,confirmedReference,notes,idempotencyKey,appliesToId);
  const row = db.prepare("SELECT * FROM rental_payment_reconciliations WHERE identification=?").get(result.lastInsertRowid) as any;
  db.prepare("INSERT INTO source_record_audit(source_type,source_identification,action,new_payload,reason) VALUES ('rental_payment_reconciliation',?,'created',?,'Confirmed amount recorded without a payment date, method, or cash journal')")
    .run(Number(row.identification), JSON.stringify(row));
  return row;
}

/** Resolve only by linking an already-posted, exactly matching dated payment. */
export function resolveConfirmedRentalPaymentReconciliation(db: Database.Database, input: any) {
  const rentalId = Number(input.rental_identification);
  const reconciliationId = Number(input.reconciliation_identification);
  const paymentId = Number(input.payment_identification);
  const reason = String(input.reason || "").trim();
  if (!reason || reason.length > 1000) throw new Error("Enter a reconciliation reason of 1 to 1000 characters");
  const row = db.prepare("SELECT * FROM rental_payment_reconciliations WHERE identification=? AND rental_identification=?").get(reconciliationId,rentalId) as any;
  if (!row) throw new Error("Confirmed amount was not found for this rental");
  if (row.status === "resolved") {
    if (Number(row.resolution_payment_identification) === paymentId) return row;
    throw new Error("Confirmed amount is already linked to a different payment");
  }
  const payment = db.prepare("SELECT * FROM rental_payments WHERE identification=? AND rental_identification=? AND status='posted'").get(paymentId,rentalId) as any;
  if (!payment) throw new Error("Choose an existing posted dated payment for this rental");
  if (payment.payment_type !== row.payment_type || Number(payment.amount_cents) !== Number(row.amount_cents))
    throw new Error("Posted payment type and amount must exactly match the confirmed amount");
  if (row.confirmed_transaction_date && row.confirmed_transaction_date !== payment.transaction_date)
    throw new Error("Posted payment date does not match the confirmed date");
  if (row.confirmed_payment_method && row.confirmed_payment_method !== payment.payment_method)
    throw new Error("Posted payment method does not match the confirmed method");
  if (row.confirmed_reference && row.confirmed_reference !== payment.transaction_reference)
    throw new Error("Posted payment reference does not match the confirmed reference");
  const before = row;
  db.prepare("UPDATE rental_payment_reconciliations SET status='resolved',resolution_payment_identification=?,resolved_at=CURRENT_TIMESTAMP WHERE identification=? AND status='confirmed_unreconciled'")
    .run(paymentId,reconciliationId);
  const updated = db.prepare("SELECT * FROM rental_payment_reconciliations WHERE identification=?").get(reconciliationId) as any;
  db.prepare("INSERT INTO source_record_audit(source_type,source_identification,action,previous_payload,new_payload,reason) VALUES ('rental_payment_reconciliation',?,'updated',?,?,?)")
    .run(reconciliationId,JSON.stringify(before),JSON.stringify(updated),`Linked to posted rental payment #${paymentId}: ${reason}`);
  return updated;
}

/** Post a confirmed receipt to a noncash control asset while bank details remain unknown. */
export function postConfirmedRentalReceiptToClearing(db: Database.Database, input: any) {
  const rentalId=Number(input.rental_identification), reconciliationId=Number(input.reconciliation_identification);
  const adjustmentDate=String(input.adjustment_date||""), reason=String(input.reason||"").trim();
  if(!Number.isSafeInteger(rentalId)||rentalId<=0||!Number.isSafeInteger(reconciliationId)||reconciliationId<=0)
    throw new Error("Choose a valid rental and confirmed payment record");
  const reconciliation=db.prepare("SELECT * FROM rental_payment_reconciliations WHERE identification=? AND rental_identification=?").get(reconciliationId,rentalId) as any;
  if(!reconciliation) throw new Error("Confirmed payment was not found for this rental");
  const existing=db.prepare("SELECT * FROM confirmed_receipt_clearings WHERE reconciliation_identification=?").get(reconciliationId) as any;
  if(existing) {
    if(Number(existing.rental_identification)!==rentalId||Number(existing.amount_cents)!==Number(reconciliation.amount_cents))
      throw new Error("This confirmed payment already has a clearing entry for different rental or amount details");
    return {reconciliation,clearing:existing,journal_entry_identification:Number(existing.journal_entry_identification),replayed:true};
  }
  if(!validDate(adjustmentDate)) throw new Error("Enter a valid accounting adjustment date");
  if(reason.length<8||reason.length>1000) throw new Error("Enter an adjustment reason of 8 to 1000 characters");
  if(reconciliation.status!=="confirmed_unreconciled"||reconciliation.confirmation_type!=="payment_amount"||!["rental_receipt","deposit_receipt"].includes(reconciliation.payment_type))
    throw new Error("Only an unresolved confirmed rental receipt or refundable deposit can be posted to clearing");
  const rental=db.prepare("SELECT * FROM rentals WHERE identification=? AND deleted_at IS NULL").get(rentalId) as any;
  if(!rental?.entity_identification) throw new Error("A confirmed operating entity is required before posting the clearing adjustment");
  const idempotencyKey=`confirmed-receipt-clearing:${reconciliationId}:v1`;
  const amount=Number(reconciliation.amount_cents);
  if(reconciliation.payment_type==="rental_receipt") {
    const contractAmount=Number(rental.contract_amount_cents);
    if(!Number.isSafeInteger(contractAmount)||contractAmount<=0) throw new Error("A verified contract amount is required before posting rental receipts to clearing");
    const postedNet=Number((db.prepare(`SELECT COALESCE(SUM(CASE WHEN payment_type='rental_receipt' THEN amount_cents WHEN payment_type='rental_refund' THEN -amount_cents ELSE 0 END),0) AS amount
      FROM rental_payments WHERE rental_identification=? AND status='posted'`).get(rentalId) as any).amount);
    const activeConfirmed=Number((db.prepare(`SELECT COALESCE(SUM(amount_cents),0) AS amount FROM rental_payment_reconciliations
      WHERE rental_identification=? AND status='confirmed_unreconciled' AND confirmation_type='payment_amount' AND payment_type='rental_receipt'`).get(rentalId) as any).amount);
    if(postedNet+activeConfirmed>contractAmount)
      throw new Error("Posted rental receipts plus confirmed unreconciled rent exceed the verified contract amount");
  } else if(columnExists(db,"rentals","deposit_collected")) {
    const legacyCapCents=Math.max(0,Math.round(Number(rental.deposit_collected||0)*100));
    if(legacyCapCents>0) {
      const postedNet=Number((db.prepare(`SELECT COALESCE(SUM(CASE WHEN payment_type='deposit_receipt' THEN amount_cents WHEN payment_type IN ('deposit_refund','deposit_retained') THEN -amount_cents ELSE 0 END),0) AS amount
        FROM rental_payments WHERE rental_identification=? AND status='posted'`).get(rentalId) as any).amount);
      const activeConfirmed=Number((db.prepare(`SELECT COALESCE(SUM(amount_cents),0) AS amount FROM rental_payment_reconciliations
        WHERE rental_identification=? AND status='confirmed_unreconciled' AND confirmation_type='payment_amount' AND payment_type='deposit_receipt'`).get(rentalId) as any).amount);
      if(postedNet+activeConfirmed>legacyCapCents)
        throw new Error("Posted and confirmed refundable deposits exceed the rental's recorded deposit collected amount");
    }
  }
  const duplicatePayment=db.prepare("SELECT identification FROM rental_payments WHERE rental_identification=? AND payment_type=? AND amount_cents=? AND status='posted'").get(rentalId,reconciliation.payment_type,reconciliation.amount_cents);
  if(duplicatePayment) throw new Error("A posted payment already exists for this exact confirmation. Link the posted payment instead of creating a clearing entry.");
  const lines:StoredJournalLine[]=[{accountCode:"1190",debitCents:amount,creditCents:0,vehicleId:rental.vehicle_identification,rentalId,memo:"Owner-confirmed receipt awaiting bank reconciliation"}];
  if(reconciliation.payment_type==="rental_receipt") {
    const receivable=Math.min(amount,Math.max(0,getLedgerAccountBalanceCents(db,"1100",Number(rental.entity_identification),rentalId)));
    const deferred=amount-receivable;
    if(receivable) lines.push({accountCode:"1100",debitCents:0,creditCents:receivable,vehicleId:rental.vehicle_identification,rentalId,memo:"Clear confirmed renter payment against earned rent receivable"});
    if(deferred) lines.push({accountCode:"2100",debitCents:0,creditCents:deferred,vehicleId:rental.vehicle_identification,rentalId,memo:"Record confirmed prepaid rent as deferred revenue"});
  } else {
    lines.push({accountCode:"2200",debitCents:0,creditCents:amount,vehicleId:rental.vehicle_identification,rentalId,memo:"Record confirmed refundable security deposit liability"});
  }
  const journalId=postJournal(db,{entityId:Number(rental.entity_identification),date:adjustmentDate,
    memo:`Owner-confirmed ${reconciliation.payment_type.replaceAll("_"," ")} held in clearing · rental #${rentalId}`,
    sourceType:"confirmed_receipt_clearing",sourceId:reconciliationId,
    idempotencyKey,lines});
  const created=db.prepare(`INSERT INTO confirmed_receipt_clearings
    (reconciliation_identification,rental_identification,journal_entry_identification,amount_cents,adjustment_date,reason,idempotency_key)
    VALUES (?,?,?,?,?,?,?)`).run(reconciliationId,rentalId,journalId,amount,adjustmentDate,reason,idempotencyKey);
  const clearing=db.prepare("SELECT * FROM confirmed_receipt_clearings WHERE identification=?").get(created.lastInsertRowid) as any;
  db.prepare("INSERT INTO source_record_audit(source_type,source_identification,action,new_payload,reason) VALUES ('confirmed_receipt_clearing',?,'created',?,?)")
    .run(Number(clearing.identification),JSON.stringify(clearing),`Noncash clearing adjustment for confirmed payment #${reconciliationId}: ${reason}`);
  return {reconciliation,clearing,journal_entry_identification:journalId,replayed:false};
}

/** Match a previously cleared confirmation to its actual dated bank payment without posting rent twice. */
export function recordClearedRentalPayment(db: Database.Database, input: any) {
  const rentalId=Number(input.rental_identification),reconciliationId=Number(input.reconciliation_identification);
  const transactionDate=String(input.transaction_date||""),method=String(input.payment_method||"").trim();
  const transactionReference=String(input.transaction_reference||"").slice(0,120);
  const financialAccountId=input.financial_account_identification?Number(input.financial_account_identification):null;
  const idempotencyKey=String(input.idempotency_key||"");
  const notes=String(input.notes||"").slice(0,1000);
  if(!Number.isSafeInteger(rentalId)||rentalId<=0||!Number.isSafeInteger(reconciliationId)||reconciliationId<=0)
    throw new Error("Choose a valid rental and clearing confirmation");
  if(!validDate(transactionDate)) throw new Error("Enter the actual transaction date from bank or payment evidence");
  if(!method||method.length>40) throw new Error("Enter the actual payment method");
  if(!idempotencyKey||idempotencyKey.length>100) throw new Error("Payment request is missing an idempotency key");
  const rental=db.prepare("SELECT * FROM rentals WHERE identification=? AND deleted_at IS NULL").get(rentalId) as any;
  if(!rental?.entity_identification) throw new Error("A confirmed operating entity is required before recording the matched payment");
  const reconciliation=db.prepare("SELECT * FROM rental_payment_reconciliations WHERE identification=? AND rental_identification=?").get(reconciliationId,rentalId) as any;
  if(!reconciliation||reconciliation.confirmation_type!=="payment_amount"||!["rental_receipt","deposit_receipt"].includes(reconciliation.payment_type))
    throw new Error("Choose a confirmed rental receipt or deposit record");
  const clearing=db.prepare("SELECT * FROM confirmed_receipt_clearings WHERE reconciliation_identification=? AND rental_identification=?").get(reconciliationId,rentalId) as any;
  if(!clearing) throw new Error("Post the confirmed payment to the clearing account before matching bank evidence");
  const priorPayment=db.prepare("SELECT * FROM rental_payments WHERE idempotency_key=?").get(idempotencyKey) as any;
  if(priorPayment) {
    const same=Number(priorPayment.rental_identification)===rentalId&&priorPayment.payment_type===reconciliation.payment_type&&
      Number(priorPayment.amount_cents)===Number(clearing.amount_cents)&&priorPayment.transaction_date===transactionDate&&
      priorPayment.payment_method===method&&priorPayment.transaction_reference===transactionReference&&
      (priorPayment.financial_account_identification==null?financialAccountId==null:Number(priorPayment.financial_account_identification)===financialAccountId)&&
      priorPayment.status==="posted";
    if(!same) throw new Error("This payment request key was already used for different payment details");
    if(Number(clearing.payment_identification)!==Number(priorPayment.identification)) throw new Error("This payment key is not linked to the selected clearing entry");
    const priorJournal=db.prepare("SELECT identification FROM journal_entries WHERE source_type='rental_payment_clearing_match' AND source_identification=?").get(priorPayment.identification) as any;
    return {payment:priorPayment,reconciliation,clearing,journal_entry_identification:Number(priorJournal?.identification||0),replayed:true};
  }
  if(clearing.status!=="awaiting_bank"||reconciliation.status!=="confirmed_unreconciled") throw new Error("This clearing entry has already been matched");
  if(reconciliation.confirmed_transaction_date&&reconciliation.confirmed_transaction_date!==transactionDate)
    throw new Error("Actual transaction date does not match the confirmed date");
  if(reconciliation.confirmed_payment_method&&reconciliation.confirmed_payment_method!==method)
    throw new Error("Actual payment method does not match the confirmed method");
  if(reconciliation.confirmed_reference&&reconciliation.confirmed_reference!==transactionReference)
    throw new Error("Actual transaction reference does not match the confirmed reference");
  const cashCode=accountCodeForFinancialAccount(db,Number(rental.entity_identification),financialAccountId);
  const amount=Number(clearing.amount_cents);
  const created=db.prepare(`INSERT INTO rental_payments
    (rental_identification,entity_identification,payment_type,amount_cents,transaction_date,payment_method,transaction_reference,financial_account_identification,status,idempotency_key,notes)
    VALUES (?,?,?,?,?,?,?,?, 'posted',?,?)`).run(rentalId,Number(rental.entity_identification),reconciliation.payment_type,amount,transactionDate,method,transactionReference,financialAccountId,idempotencyKey,notes);
  const paymentId=Number(created.lastInsertRowid);
  const journalId=postJournal(db,{entityId:Number(rental.entity_identification),date:transactionDate,
    memo:`Matched confirmed ${reconciliation.payment_type.replaceAll("_"," ")} to bank evidence · rental #${rentalId}`,
    sourceType:"rental_payment_clearing_match",sourceId:paymentId,
    idempotencyKey:`confirmed-receipt-clearing-payment:${paymentId}:v1`,
    lines:[
      {accountCode:cashCode,debitCents:amount,creditCents:0,vehicleId:rental.vehicle_identification,rentalId,memo:"Actual matched bank receipt"},
      {accountCode:"1190",debitCents:0,creditCents:amount,vehicleId:rental.vehicle_identification,rentalId,memo:"Clear confirmed receipt control asset"},
    ]});
  const beforeClearing=clearing;
  db.prepare("UPDATE confirmed_receipt_clearings SET status='matched',payment_identification=?,matched_at=CURRENT_TIMESTAMP WHERE identification=? AND status='awaiting_bank'")
    .run(paymentId,clearing.identification);
  db.prepare("UPDATE rental_payment_reconciliations SET status='resolved',resolution_payment_identification=?,resolved_at=CURRENT_TIMESTAMP WHERE identification=? AND status='confirmed_unreconciled'")
    .run(paymentId,reconciliationId);
  const updatedReconciliation=db.prepare("SELECT * FROM rental_payment_reconciliations WHERE identification=?").get(reconciliationId) as any;
  const updatedClearing=db.prepare("SELECT * FROM confirmed_receipt_clearings WHERE identification=?").get(clearing.identification) as any;
  const payment=db.prepare("SELECT * FROM rental_payments WHERE identification=?").get(paymentId) as any;
  db.prepare("INSERT INTO source_record_audit(source_type,source_identification,action,previous_payload,new_payload,reason) VALUES ('confirmed_receipt_clearing',?,'updated',?,?,?)")
    .run(Number(clearing.identification),JSON.stringify(beforeClearing),JSON.stringify(updatedClearing),`Matched to actual posted payment #${paymentId}`);
  db.prepare("INSERT INTO source_record_audit(source_type,source_identification,action,previous_payload,new_payload,reason) VALUES ('rental_payment_reconciliation',?,'updated',?,?,?)")
    .run(reconciliationId,JSON.stringify(reconciliation),JSON.stringify(updatedReconciliation),`Resolved against actual bank payment #${paymentId}`);
  return {payment,reconciliation:updatedReconciliation,clearing:updatedClearing,journal_entry_identification:journalId,replayed:false};
}

/** Keep renter-facing confirmations separate from posted accounting balances. */
export function summarizeUnreconciledRentalConfirmations(rows: any[], postedBalanceCents: number | null) {
  const unresolved = rows.filter(row => row.status === "confirmed_unreconciled");
  const sum = (predicate: (row: any) => boolean) => unresolved.filter(predicate).reduce((total, row) => total + Number(row.amount_cents || 0), 0);
  const confirmedPaymentCents = sum(row => row.confirmation_type === "payment_amount");
  const confirmedBalanceDueCents = sum(row => row.confirmation_type === "balance_due");
  const rentalReceiptCents = sum(row => row.confirmation_type === "payment_amount" && row.payment_type === "rental_receipt"
    && row.applies_to_reconciliation_identification == null);
  const rentalRefundCents = sum(row => row.confirmation_type === "payment_amount" && row.payment_type === "rental_refund");
  const depositReceiptCents = sum(row => row.confirmation_type === "payment_amount" && row.payment_type === "deposit_receipt");
  const balanceSnapshots = rows.filter(row => row.confirmation_type === "balance_due" && row.payment_type === "rental_receipt")
    .sort((a,b) => String(a.created_at || "").localeCompare(String(b.created_at || "")) || Number(a.identification || 0) - Number(b.identification || 0));
  const latestBalance = balanceSnapshots.at(-1) || null;
  const managementBalancePaymentsCents = latestBalance
    ? rows.filter(row => Number(row.applies_to_reconciliation_identification) === Number(latestBalance.identification)
      && row.confirmation_type === "payment_amount" && row.payment_type === "rental_receipt" && !["voided","void","cancelled"].includes(row.status))
      .reduce((total,row) => total + Number(row.amount_cents || 0),0)
    : 0;
  const managementBalanceRemainingCents = latestBalance
    ? latestBalance.status === "resolved" ? 0 : Math.max(0,Number(latestBalance.amount_cents || 0) - managementBalancePaymentsCents)
    : null;
  return {
    confirmedPaymentCents,
    confirmedBalanceDueCents,
    rentalReceiptCents,
    rentalRefundCents,
    depositReceiptCents,
    managementBalanceReconciliationIdentification: latestBalance ? Number(latestBalance.identification) : null,
    managementBalanceSnapshotCents: latestBalance ? Number(latestBalance.amount_cents || 0) : null,
    managementBalancePaymentsCents,
    managementBalanceRemainingCents,
    renterDueAfterConfirmedReceiptsCents: postedBalanceCents == null ? managementBalanceRemainingCents : Math.max(0, postedBalanceCents - rentalReceiptCents + rentalRefundCents),
  };
}

type CollectionPlanInstallmentInput = { amount_cents: number; due_date?: string | null };

function collectionPlanBalanceRemaining(db: Database.Database, rentalId: number, balanceId: number) {
  const due = db.prepare(`SELECT identification,amount_cents,status FROM rental_payment_reconciliations
    WHERE identification=? AND rental_identification=? AND confirmation_type='balance_due' AND payment_type='rental_receipt'`).get(balanceId,rentalId) as any;
  if (!due || due.status !== "confirmed_unreconciled") throw new Error("Choose an open confirmed management balance for this rental");
  const confirmed = Number((db.prepare(`SELECT COALESCE(SUM(amount_cents),0) AS total FROM rental_payment_reconciliations
    WHERE applies_to_reconciliation_identification=? AND confirmation_type='payment_amount' AND payment_type='rental_receipt' AND status NOT IN ('voided','void','cancelled')`).get(balanceId) as any).total || 0);
  const postedPlanAllocations = Number((db.prepare(`SELECT COALESCE(SUM(amount_cents),0) AS total FROM rental_collection_plan_allocations a
    JOIN rental_collection_plans p ON p.identification=a.plan_identification
    WHERE p.management_balance_reconciliation_identification=? AND a.source_type='posted_payment'`).get(balanceId) as any).total || 0);
  return { due, remainingCents: Math.max(0,Number(due.amount_cents)-confirmed-postedPlanAllocations) };
}

function collectionPlanDetails(db: Database.Database, plan: any, today: string) {
  const version = db.prepare(`SELECT * FROM rental_collection_plan_versions WHERE plan_identification=? ORDER BY version DESC LIMIT 1`).get(Number(plan.identification)) as any;
  if (!version) return null;
  const versionRows=db.prepare(`SELECT * FROM rental_collection_plan_versions WHERE plan_identification=? ORDER BY version`).all(Number(plan.identification)) as any[];
  const mapInstallments=(versionId:number)=> (db.prepare(`SELECT i.*,COALESCE((SELECT SUM(a.amount_cents) FROM rental_collection_plan_allocations a
      WHERE a.installment_identification=i.identification),0) AS allocated_cents
    FROM rental_collection_plan_installments i WHERE i.plan_version_identification=? ORDER BY i.installment_ordinal,i.identification`).all(versionId) as any[])
    .map((item) => {
      const allocated = Number(item.allocated_cents || 0), remaining = Math.max(0,Number(item.amount_cents)-allocated);
      const status = remaining === 0 ? "paid" : allocated > 0 ? "partially_paid" : !item.due_date ? "scheduled" : item.due_date < today ? "overdue" : "scheduled";
      return { identification:Number(item.identification),ordinal:Number(item.installment_ordinal),amount_cents:Number(item.amount_cents),due_date:item.due_date||null,allocated_cents:allocated,remaining_cents:remaining,status };
    });
  const installments=mapInstallments(Number(version.identification));
  const versions=versionRows.map(row=>({version:Number(row.version),total_cents:Number(row.total_cents),reason:row.reason,created_at:row.created_at,installments:mapInstallments(Number(row.identification))}));
  const allocationHistory=db.prepare(`SELECT a.*,v.version,i.installment_ordinal,i.amount_cents AS installment_amount_cents,i.due_date
    FROM rental_collection_plan_allocations a JOIN rental_collection_plan_installments i ON i.identification=a.installment_identification
    JOIN rental_collection_plan_versions v ON v.identification=i.plan_version_identification
    WHERE a.plan_identification=? ORDER BY a.identification`).all(Number(plan.identification));
  const status=plan.status==="cancelled"?"cancelled":installments.length>0&&installments.every((item)=>item.remaining_cents===0)?"completed":"active";
  return { identification:Number(plan.identification),source_management_balance_identification:Number(plan.management_balance_reconciliation_identification),version:Number(version.version),status,total_cents:Number(version.total_cents),installments,versions,allocation_history:allocationHistory };
}

export function listRentalCollectionPlans(db: Database.Database, rentalId: number, today: string) {
  return (db.prepare("SELECT * FROM rental_collection_plans WHERE rental_identification=? ORDER BY identification").all(rentalId) as any[])
    .map((plan) => collectionPlanDetails(db,plan,today)).filter(Boolean);
}

/** Append a user-agreed collection schedule without changing contract billing or accounting. */
export function saveRentalCollectionPlan(db: Database.Database, input: any) {
  const rentalId=Number(input.rental_identification),balanceId=Number(input.management_balance_reconciliation_identification);
  const planId=input.plan_identification==null||input.plan_identification===""?null:Number(input.plan_identification);
  const key=String(input.idempotency_key||"").trim(),reason=String(input.reason||"").trim();
  if(!Number.isSafeInteger(rentalId)||rentalId<=0||!Number.isSafeInteger(balanceId)||balanceId<=0) throw new Error("Choose a rental and confirmed management balance");
  if(!key||key.length>120||reason.length<8||reason.length>1000) throw new Error("Provide an idempotency key and an amendment reason of 8 to 1000 characters");
  if(!Array.isArray(input.installments)||input.installments.length<1||input.installments.length>60) throw new Error("Enter 1 to 60 agreed installments");
  const installments:CollectionPlanInstallmentInput[]=input.installments.map((row:any)=>({amount_cents:Number(row.amount_cents),due_date:row.due_date==null||row.due_date===""?null:String(row.due_date)}));
  if(installments.some((row)=>!Number.isSafeInteger(row.amount_cents)||row.amount_cents<=0||row.due_date!=null&&!validDate(row.due_date))) throw new Error("Each installment needs positive whole cents and a valid agreed due date or no date");
  const total=installments.reduce((sum,row)=>sum+row.amount_cents,0);
  if(!Number.isSafeInteger(total)) throw new Error("Installment total is outside the supported amount range");
  const requestPayload=JSON.stringify({rentalId,balanceId,planId,installments,reason});
  const requestHash=createHash("sha256").update(requestPayload).digest("hex");
  const replay=db.prepare("SELECT plan_identification,request_hash FROM rental_collection_plan_versions WHERE idempotency_key=?").get(key) as any;
  if(replay) {
    if(replay.request_hash!==requestHash) throw new Error("This collection-plan request key was already used for different information");
    const plan=db.prepare("SELECT * FROM rental_collection_plans WHERE identification=?").get(Number(replay.plan_identification)) as any;
    return {plan:collectionPlanDetails(db,plan,String(input.today||"9999-12-31")),replayed:true};
  }
  const {due,remainingCents}=collectionPlanBalanceRemaining(db,rentalId,balanceId);
  let plan:any;
  if(planId==null) {
    plan=db.prepare("SELECT * FROM rental_collection_plans WHERE rental_identification=? AND management_balance_reconciliation_identification=?").get(rentalId,balanceId) as any;
    if(plan?.status==="active") throw new Error("An active collection plan already exists. Amend that plan instead.");
    if(plan) db.prepare("UPDATE rental_collection_plans SET status='active',updated_at=CURRENT_TIMESTAMP WHERE identification=?").run(Number(plan.identification));
    else {
      const created=db.prepare("INSERT INTO rental_collection_plans(rental_identification,management_balance_reconciliation_identification) VALUES (?,?)").run(rentalId,balanceId);
      plan=db.prepare("SELECT * FROM rental_collection_plans WHERE identification=?").get(Number(created.lastInsertRowid));
    }
  } else {
    plan=db.prepare("SELECT * FROM rental_collection_plans WHERE identification=? AND rental_identification=? AND management_balance_reconciliation_identification=? AND status='active'").get(planId,rentalId,balanceId) as any;
    if(!plan) throw new Error("Choose an active collection plan for this balance");
  }
  if(total!==remainingCents) throw new Error(`Installments must total the open management balance of ${remainingCents} cents`);
  const version=Number(plan.current_version||0)+1;
  const savedVersion=db.prepare(`INSERT INTO rental_collection_plan_versions(plan_identification,version,total_cents,request_hash,idempotency_key,reason,actor_name)
    VALUES (?,?,?,?,?,?,?)`).run(Number(plan.identification),version,total,requestHash,key,reason,String(input.actor_name||"Local operator").slice(0,120));
  const versionId=Number(savedVersion.lastInsertRowid);
  const addInstallment=db.prepare("INSERT INTO rental_collection_plan_installments(plan_version_identification,installment_ordinal,amount_cents,due_date) VALUES (?,?,?,?)");
  installments.forEach((row,index)=>addInstallment.run(versionId,index+1,row.amount_cents,row.due_date));
  db.prepare("UPDATE rental_collection_plans SET current_version=?,updated_at=CURRENT_TIMESTAMP WHERE identification=?").run(version,Number(plan.identification));
  const next=db.prepare("SELECT * FROM rental_collection_plans WHERE identification=?").get(Number(plan.identification)) as any;
  db.prepare("INSERT INTO source_record_audit(source_type,source_identification,action,previous_payload,new_payload,reason) VALUES ('rental_collection_plan',?,?,?, ?,?)")
    .run(Number(plan.identification),planId==null?"created":"updated",planId==null?null:JSON.stringify(plan),JSON.stringify({version,total_cents:total,installments}),reason);
  return {plan:collectionPlanDetails(db,next,String(input.today||"9999-12-31")),replayed:false};
}

/** Link a real or confirmed receipt to one agreed plan installment. This does not post accounting. */
export function allocateRentalCollectionPlanPayment(db: Database.Database,input:any) {
  const rentalId=Number(input.rental_identification),planId=Number(input.plan_identification),installmentId=Number(input.installment_identification);
  const sourceType=String(input.source_type||""),sourceId=Number(input.source_identification),amount=Number(input.amount_cents);
  const key=String(input.idempotency_key||"").trim(),reason=String(input.reason||"").trim();
  if(!Number.isSafeInteger(rentalId)||rentalId<=0||!Number.isSafeInteger(planId)||planId<=0||!Number.isSafeInteger(installmentId)||installmentId<=0||!Number.isSafeInteger(sourceId)||sourceId<=0||!Number.isSafeInteger(amount)||amount<=0) throw new Error("Choose a plan, installment, receipt and positive amount in whole cents");
  if(!["posted_payment","confirmed_receipt"].includes(sourceType)||!key||key.length>120||reason.length<8||reason.length>1000) throw new Error("Choose a supported receipt source and provide an idempotency key and reason");
  const hash=createHash("sha256").update(JSON.stringify({rentalId,planId,installmentId,sourceType,sourceId,amount,reason})).digest("hex");
  const replay=db.prepare("SELECT * FROM rental_collection_plan_allocations WHERE idempotency_key=?").get(key) as any;
  if(replay) {
    const replayPlan=db.prepare("SELECT rental_identification FROM rental_collection_plans WHERE identification=?").get(Number(replay.plan_identification)) as any;
    const same=Number(replay.plan_identification)===planId&&Number(replay.installment_identification)===installmentId&&replay.source_type===sourceType
      &&Number(replay.rental_payment_identification||replay.payment_reconciliation_identification)===sourceId&&Number(replay.amount_cents)===amount&&replay.reason===reason
      &&Number(replayPlan?.rental_identification)===rentalId;
    if(!same) throw new Error("This allocation request key was already used for different information");
    return {allocation:replay,replayed:true};
  }
  const plan=db.prepare("SELECT * FROM rental_collection_plans WHERE identification=? AND rental_identification=? AND status='active'").get(planId,rentalId) as any;
  if(!plan) throw new Error("Choose an active collection plan for this rental");
  const installment=db.prepare(`SELECT i.* FROM rental_collection_plan_installments i
    JOIN rental_collection_plan_versions v ON v.identification=i.plan_version_identification
    WHERE i.identification=? AND v.plan_identification=? AND v.version=?`).get(installmentId,planId,Number(plan.current_version)) as any;
  if(!installment) throw new Error("Choose an installment from the current plan version");
  let sourceRemaining=0, paymentId:number|null=null, reconciliationId:number|null=null;
  if(sourceType==="posted_payment") {
    const payment=db.prepare("SELECT * FROM rental_payments WHERE identification=? AND rental_identification=? AND payment_type='rental_receipt' AND status='posted'").get(sourceId,rentalId) as any;
    if(!payment) throw new Error("Choose an existing posted rental receipt for this renter");
    const linkedConfirmation=db.prepare("SELECT identification FROM rental_payment_reconciliations WHERE resolution_payment_identification=? AND applies_to_reconciliation_identification=?").get(sourceId,Number(plan.management_balance_reconciliation_identification));
    if(linkedConfirmation) throw new Error("This posted receipt already resolves a linked confirmation. Allocate that confirmation record to avoid counting one payment twice.");
    const existingPlanAllocations=Number((db.prepare("SELECT COALESCE(SUM(amount_cents),0) AS total FROM rental_collection_plan_allocations WHERE source_type='posted_payment' AND rental_payment_identification=?").get(sourceId) as any).total||0);
    const billingAllocations=Number((db.prepare("SELECT COALESCE(SUM(ABS(amount_cents)),0) AS total FROM rental_payment_allocations WHERE payment_identification=?").get(sourceId) as any).total||0);
    sourceRemaining=Math.max(0,Number(payment.amount_cents)-existingPlanAllocations-billingAllocations);paymentId=sourceId;
  } else {
    const confirmation=db.prepare(`SELECT * FROM rental_payment_reconciliations WHERE identification=? AND rental_identification=?
      AND confirmation_type='payment_amount' AND payment_type='rental_receipt' AND status IN ('confirmed_unreconciled','resolved') AND applies_to_reconciliation_identification=?`).get(sourceId,rentalId,Number(plan.management_balance_reconciliation_identification)) as any;
    if(!confirmation) throw new Error("Choose a confirmed receipt explicitly linked to this management balance");
    if(confirmation.status==="resolved") {
      const matched=db.prepare("SELECT identification FROM rental_payments WHERE identification=? AND status='posted'").get(Number(confirmation.resolution_payment_identification));
      if(!matched) throw new Error("The linked confirmation no longer has an active posted receipt");
    }
    const existingPlanAllocations=Number((db.prepare("SELECT COALESCE(SUM(amount_cents),0) AS total FROM rental_collection_plan_allocations WHERE source_type='confirmed_receipt' AND payment_reconciliation_identification=?").get(sourceId) as any).total||0);
    const billingAllocations=confirmation.status==="resolved"
      ? Number((db.prepare("SELECT COALESCE(SUM(ABS(amount_cents)),0) AS total FROM rental_payment_allocations WHERE payment_identification=?").get(Number(confirmation.resolution_payment_identification)) as any).total||0)
      : 0;
    sourceRemaining=Math.max(0,Number(confirmation.amount_cents)-existingPlanAllocations-billingAllocations);reconciliationId=sourceId;
  }
  if(amount>sourceRemaining) throw new Error("Allocation exceeds the source receipt's unallocated amount");
  const allocatedToInstallment=Number((db.prepare("SELECT COALESCE(SUM(amount_cents),0) AS total FROM rental_collection_plan_allocations WHERE installment_identification=?").get(installmentId) as any).total||0);
  if(amount>Number(installment.amount_cents)-allocatedToInstallment) throw new Error("Allocation exceeds the installment's remaining amount");
  const created=db.prepare(`INSERT INTO rental_collection_plan_allocations(plan_identification,installment_identification,source_type,rental_payment_identification,payment_reconciliation_identification,amount_cents,idempotency_key,reason,actor_name)
    VALUES (?,?,?,?,?,?,?,?,?)`).run(planId,installmentId,sourceType,paymentId,reconciliationId,amount,key,reason,String(input.actor_name||"Local operator").slice(0,120));
  const allocation=db.prepare("SELECT * FROM rental_collection_plan_allocations WHERE identification=?").get(Number(created.lastInsertRowid));
  db.prepare("INSERT INTO source_record_audit(source_type,source_identification,action,new_payload,reason) VALUES ('rental_collection_plan',?,'updated',?,?)")
    .run(planId,JSON.stringify(allocation),reason);
  return {allocation,replayed:false};
}

export function postExpenseAccrual(db: Database.Database, expense: any, postingDateOverride?: string) {
  const entityId = Number(expense.entity_identification);
  if (!entityId || expense.accounting_review_status !== "confirmed") return null;
  if (Number(expense.tax_amount_cents) > 0)
    db.prepare("INSERT OR IGNORE INTO accounting_review_flags(source_type,source_identification,reason) VALUES ('expense',?,'Tax amount is recorded but tax posting and input tax credit eligibility require accountant review')").run(Number(expense.identification));
  if (Number(expense.recurring_monthly) === 1)
    db.prepare("INSERT OR IGNORE INTO accounting_review_flags(source_type,source_identification,reason) VALUES ('expense',?,'Recurring monthly template needs dated monthly expense occurrences; only the entered occurrence is posted')").run(Number(expense.identification));
  const amountCents = Number.isSafeInteger(expense.amount_cents)
    ? Number(expense.amount_cents)
    : Math.round(Math.abs(Number(expense.amount || 0)) * 100);
  if (!amountCents) return null;
  const category = String(expense.category || "").toLowerCase();
  const treatment = String(expense.treatment || "operating");
  if (category.includes("finance payment") && category.includes("missed")) return null;
  const vehicleId = expense.vehicle_identification ? Number(expense.vehicle_identification) : null;
  const expenseId = Number(expense.identification);
  let lines: StoredJournalLine[];
  if (vehicleId && (treatment === "loan_principal" || category.includes("finance payment"))) {
    const vehicle = db.prepare("SELECT owner_entity_identification FROM cars WHERE identification=?").get(vehicleId) as any;
    if (!vehicle?.owner_entity_identification || Number(vehicle.owner_entity_identification) !== entityId) {
      db.prepare("INSERT OR IGNORE INTO accounting_review_flags(source_type,source_identification,reason) VALUES ('expense',?,'Finance payment is for a vehicle owned by another entity; determine the corporation or shareholder accounting treatment')")
        .run(expenseId);
      return null;
    }
  }
  if (treatment === "shareholder_advance") {
    lines = [
      { accountCode: "2420", debitCents: amountCents, creditCents: 0, vehicleId, expenseId, shareholderEntityId: 2 },
      { accountCode: "2000", debitCents: 0, creditCents: amountCents, vehicleId, expenseId },
    ];
  } else if (treatment === "loan_principal") {
    lines = [
      { accountCode: "2300", debitCents: amountCents, creditCents: 0, vehicleId, expenseId },
      { accountCode: "1000", debitCents: 0, creditCents: amountCents, vehicleId, expenseId },
    ];
  } else if (category.includes("finance payment") && category.includes("interest")) {
    lines = [
      { accountCode: "6100", debitCents: amountCents, creditCents: 0, vehicleId, expenseId },
      { accountCode: "1000", debitCents: 0, creditCents: amountCents, vehicleId, expenseId },
    ];
  } else if (category.includes("finance payment") && !category.includes("principal") && !category.includes("interest")) {
    db.prepare("INSERT OR IGNORE INTO accounting_review_flags(source_type,source_identification,reason) VALUES ('expense',?,'Split full loan payment into actual principal and interest portions before posting')")
      .run(expenseId);
    return null;
  } else if (category.includes("reimbursement") && category.includes("insurance")) {
    lines = [
      { accountCode: "1000", debitCents: amountCents, creditCents: 0, vehicleId, expenseId },
      { accountCode: "5000", debitCents: 0, creditCents: amountCents, vehicleId, expenseId },
    ];
  } else {
    const account = expense.account_identification
      ? db.prepare("SELECT code FROM accounts WHERE identification=?").get(Number(expense.account_identification)) as { code: string } | undefined
      : undefined;
    const debitCode = treatment === "capital" ? "1500" : category.includes("interest") ? "6100" : account?.code || "5000";
    lines = [
      { accountCode: debitCode, debitCents: amountCents, creditCents: 0, vehicleId, expenseId },
      { accountCode: "2000", debitCents: 0, creditCents: amountCents, vehicleId, expenseId },
    ];
  }
  return postJournal(db, {
    entityId,
    date: String(postingDateOverride || expense.incurred_date || expense.date),
    memo: String(expense.description || expense.category || "Expense"),
    sourceType: "expense",
    sourceId: expenseId,
    sourceVersion: Number(expense.accounting_version || 1),
    idempotencyKey: `expense:${expenseId}:v${expense.accounting_version || 1}`,
    lines,
  });
}

export function recordExpensePayment(db: Database.Database, input: any) {
  const expenseId = Number(input.expense_identification);
  const expense = db.prepare("SELECT * FROM expenses WHERE identification=? AND deleted_at IS NULL").get(expenseId) as any;
  if (!expense) throw new Error("Expense was not found");
  if (expense.accounting_review_status !== "confirmed") throw new Error("Confirm the expense entity and accounting treatment before recording payment");
  if (expense.treatment === "loan_principal" || String(expense.category||"").toLowerCase().includes("finance payment"))
    throw new Error("Finance payments must be recorded as their actual principal and interest portions, not paid again as an ordinary expense");
  if (expense.treatment === "insurance_reimbursement" || String(expense.category||"").toLowerCase().includes("insurance reimbursement"))
    throw new Error("Insurance reimbursement entries already represent cash received; do not record them as expense payments");
  const entityId = Number(input.entity_identification || expense.entity_identification);
  if (!Number.isInteger(entityId) || entityId <= 0) throw new Error("Choose the entity responsible for the expense");
  if (expense.entity_identification && Number(expense.entity_identification) !== entityId)
    throw new Error("Payment entity must match the expense entity");
  if (!expense.entity_identification) throw new Error("Assign the expense to an entity before payment");
  if (!validDate(input.transaction_date)) throw new Error("Enter a valid payment date");
  const amount = Number(input.amount_cents);
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error("Payment amount must be positive whole cents");
  const method = String(input.payment_method || "").trim();
  if (!method) throw new Error("Choose a payment method");
  const fundingSource = String(input.funding_source || "business_account");
  if (!["business_account", "shareholder_loan", "shareholder_contribution"].includes(fundingSource))
    throw new Error("Choose a valid funding source");
  if (fundingSource !== "business_account" && entityId !== 1)
    throw new Error("Shareholder funding is currently supported for the corporation's expenses");
  const idempotencyKey = String(input.idempotency_key || "");
  if (!idempotencyKey) throw new Error("Payment request is missing an idempotency key");
  const cashCode = accountCodeForFinancialAccount(db, entityId, input.financial_account_identification ? Number(input.financial_account_identification) : null);
  const dueCents = Math.round(Math.abs(Number(expense.amount || 0)) * 100);
  const previousPaid = (db.prepare("SELECT COALESCE(SUM(amount_cents),0) AS total FROM expense_payments WHERE expense_identification=? AND status='posted'").get(expenseId) as { total: number }).total;
  if (Number(previousPaid) + amount > dueCents)
    throw new Error("Payment exceeds the remaining expense balance");
  const result = db.prepare(`INSERT INTO expense_payments
    (expense_identification,entity_identification,amount_cents,transaction_date,payment_method,transaction_reference,financial_account_identification,status,idempotency_key,notes,funding_source,shareholder_entity_identification)
    VALUES (?,?,?,?,?,?,?,? ,?,?,?,?)`).run(expenseId,entityId,amount,input.transaction_date,method,
      String(input.transaction_reference||'').slice(0,120),input.financial_account_identification||null,
      input.status==='pending'?'pending':'posted',idempotencyKey,String(input.notes||'').slice(0,1000),fundingSource,
      fundingSource==='business_account'?null:2);
  const paymentId=Number(result.lastInsertRowid);
  if(input.status!=='pending') {
    const dimension={vehicleId:expense.vehicle_identification,expenseId};
    const creditCode=fundingSource==='business_account'?cashCode:fundingSource==='shareholder_loan'?'2400':'3000';
    const lines:StoredJournalLine[]=[
      {accountCode:'2000',debitCents:amount,creditCents:0,...dimension},
      {accountCode:creditCode,debitCents:0,creditCents:amount,...dimension,shareholderEntityId:fundingSource==='business_account'?null:2},
    ];
    postJournal(db,{entityId,date:input.transaction_date,memo:`Payment for ${expense.description||expense.category}`,sourceType:'expense_payment',sourceId:paymentId,idempotencyKey:`expense-payment:${paymentId}:v1`,lines});
  }
  return db.prepare("SELECT * FROM expense_payments WHERE identification=?").get(paymentId);
}

export function recordInsuranceReimbursement(db: Database.Database, input: any) {
  const insuranceId=Number(input.insurance_identification);
  const insurance=db.prepare(`SELECT i.*,e.entity_identification,e.accounting_review_status,e.deleted_at,e.amount AS original_expense_amount
    FROM insurance_records i LEFT JOIN expenses e ON e.identification=i.expense_identification
    WHERE i.identification=?`).get(insuranceId) as any;
  if(!insurance) throw new Error("Insurance record was not found");
  if(insurance.responsibility==='renter') throw new Error("Renter-direct insurance cannot be reimbursed through company books");
  if(!insurance.expense_identification||insurance.deleted_at||insurance.accounting_review_status!=='confirmed'||!insurance.entity_identification) throw new Error("Link a confirmed company insurance expense before recording reimbursements");
  if(!db.prepare("SELECT 1 FROM journal_entries WHERE source_type='expense' AND source_identification=? AND status='posted' LIMIT 1").get(insurance.expense_identification)) throw new Error("Post the original insurance expense before recording reimbursement");
  const amount=Number(input.amount_cents);
  if(!Number.isSafeInteger(amount)||amount<=0) throw new Error("Reimbursement must be a positive amount in whole cents");
  if(!validDate(input.transaction_date)) throw new Error("Enter a valid reimbursement date");
  const method=String(input.payment_method||'').trim(); if(!method) throw new Error("Choose a payment method");
  const key=String(input.idempotency_key||''); if(!key) throw new Error("Reimbursement request is missing an idempotency key");
  const entityId=Number(insurance.entity_identification);
  if(input.entity_identification&&Number(input.entity_identification)!==entityId) throw new Error("Reimbursement entity must match the original insurance expense");
  const previous=Number((db.prepare("SELECT COALESCE(SUM(amount_cents),0) AS total FROM insurance_reimbursements WHERE insurance_identification=? AND status='posted'").get(insuranceId) as any).total);
  const legacyReceived=insurance.reimbursement_expense_identification?Number((db.prepare("SELECT COALESCE(ABS(amount)*100,0) AS total FROM expenses WHERE identification=? AND deleted_at IS NULL").get(insurance.reimbursement_expense_identification) as any)?.total||0):0;
  const legacy=Number(insurance.reimbursement_expected_cents||0);
  if(legacy>Math.round(Math.abs(Number(insurance.original_expense_amount||0))*100)) throw new Error("Expected reimbursement cannot exceed the original company expense");
  if(previous+legacyReceived+amount>legacy) throw new Error("Reimbursement exceeds the outstanding expected balance");
  const cashCode=accountCodeForFinancialAccount(db,entityId,input.financial_account_identification?Number(input.financial_account_identification):null);
  const result=db.prepare(`INSERT INTO insurance_reimbursements(insurance_identification,entity_identification,amount_cents,transaction_date,payment_method,transaction_reference,financial_account_identification,status,idempotency_key,notes)
    VALUES (?,?,?,?,?,?,?,'posted',?,?)`).run(insuranceId,entityId,amount,input.transaction_date,method,String(input.transaction_reference||'').slice(0,120),input.financial_account_identification||null,key,String(input.notes||'').slice(0,1000));
  const id=Number(result.lastInsertRowid);
  const expenseId=Number(insurance.expense_identification);
  postJournal(db,{entityId,date:input.transaction_date,memo:`Insurance reimbursement · ${insurance.provider||`record #${insuranceId}`}`,sourceType:'insurance_reimbursement',sourceId:id,idempotencyKey:`insurance-reimbursement:${id}:v1`,lines:[
    {accountCode:cashCode,debitCents:amount,creditCents:0,vehicleId:insurance.vehicle_identification,rentalId:insurance.rental_identification,expenseId},
    {accountCode:'5000',debitCents:0,creditCents:amount,vehicleId:insurance.vehicle_identification,rentalId:insurance.rental_identification,expenseId},
  ]});
  const row=db.prepare('SELECT * FROM insurance_reimbursements WHERE identification=?').get(id) as any;
  db.prepare("INSERT INTO insurance_reimbursement_audit(reimbursement_identification,action,new_payload) VALUES (?,'created',?)").run(id,JSON.stringify(row));
  return row;
}

export function voidInsuranceReimbursement(db:Database.Database, reimbursementId:number, reason:string, reversalDate:string) {
  const payment=db.prepare('SELECT * FROM insurance_reimbursements WHERE identification=?').get(reimbursementId) as any;
  if(!payment) throw new Error("Reimbursement was not found");
  if(payment.status==='void') throw new Error("Reimbursement is already void");
  if(!String(reason||'').trim()) throw new Error("Enter a reason for voiding this reimbursement");
  reverseActiveSourceJournals(db,'insurance_reimbursement',reimbursementId,reversalDate,reason);
  db.prepare("UPDATE insurance_reimbursements SET status='void',void_reason=? WHERE identification=?").run(reason,reimbursementId);
  const row=db.prepare('SELECT * FROM insurance_reimbursements WHERE identification=?').get(reimbursementId) as any;
  db.prepare("INSERT INTO insurance_reimbursement_audit(reimbursement_identification,action,previous_payload,new_payload,reason) VALUES (?,'voided',?,?,?)").run(reimbursementId,JSON.stringify(payment),JSON.stringify(row),reason);
  return row;
}
