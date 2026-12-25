import { createHash, randomUUID } from "node:crypto";
import type { Express, Request, Response } from "express";
import type Database from "better-sqlite3";
import { normalizeBankHolidayDates } from "../src/vehicleFinancingRules";

type Role = "staff" | "manager" | "administrator";
type Preview = {
  vehicleId: number;
  documentHash: string;
  filename: string;
  terms: Record<string, unknown>;
  before: Record<string, unknown>;
  expiresAt: number;
};

const previews = new Map<string, Preview>();
const termFields = [
  "vin", "trim", "purchase_price", "vehicle_sales_taxes", "vehicle_registration_fees",
  "vehicle_administration_fees", "gross_acquisition_outlay", "cash_down_payment",
  "manufacturer_rebate", "net_acquisition_outlay", "loan_lender", "loan_borrower",
  "loan_co_borrower", "loan_agreement_reference", "loan_rate_type", "loan_original_amount",
  "loan_annual_interest_rate", "loan_term_months", "loan_amortization_months", "loan_start_date",
  "loan_monthly_payment", "loan_payment_frequency", "loan_payment_day", "loan_first_payment_date",
  "loan_maturity_date", "loan_balloon_payment", "loan_total_interest", "loan_contractual_total_interest",
  "loan_contractual_total_repayments", "loan_payment_bank", "loan_interest_method",
  "loan_processing_delay_rule", "loan_bank_holidays_json",
] as const;
const termFieldSet = new Set<string>(termFields);

export function installVehicleFinancingSchema(db: Database.Database) {
  db.transaction(() => {
    const existingRevisionTable = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='vehicle_financing_revisions'").get() as { sql: string } | undefined;
    const upgradeRevisionActionCheck = Boolean(existingRevisionTable && !existingRevisionTable.sql.includes("'manual_edit'"));
    if (upgradeRevisionActionCheck) {
      db.exec("DROP INDEX IF EXISTS vehicle_financing_revision_vehicle_idx; ALTER TABLE vehicle_financing_revisions RENAME TO vehicle_financing_revisions_legacy;");
    }
    const carColumns = new Set((db.prepare("PRAGMA table_info(cars)").all() as { name: string }[]).map((column) => column.name));
    if (!carColumns.has("loan_processing_delay_rule")) db.exec("ALTER TABLE cars ADD COLUMN loan_processing_delay_rule TEXT NOT NULL DEFAULT 'unresolved'");
    if (!carColumns.has("loan_bank_holidays_json")) db.exec("ALTER TABLE cars ADD COLUMN loan_bank_holidays_json TEXT NOT NULL DEFAULT '[]'");
    db.exec(`
      CREATE TABLE IF NOT EXISTS vehicle_loan_transactions (
        identification INTEGER PRIMARY KEY,
        vehicle_identification INTEGER NOT NULL REFERENCES cars(identification) ON DELETE RESTRICT,
        transaction_date TEXT NOT NULL,
        transaction_type TEXT NOT NULL CHECK(transaction_type IN ('scheduled_payment','extra_principal','payoff','adjustment')),
        principal_cents INTEGER NOT NULL DEFAULT 0 CHECK(principal_cents>=0),
        interest_cents INTEGER NOT NULL DEFAULT 0 CHECK(interest_cents>=0),
        fees_cents INTEGER NOT NULL DEFAULT 0 CHECK(fees_cents>=0),
        expense_identification INTEGER REFERENCES expenses(identification) ON DELETE RESTRICT,
        funding_source TEXT NOT NULL DEFAULT 'unknown' CHECK(funding_source IN ('business_account','shareholder','unknown')),
        status TEXT NOT NULL DEFAULT 'posted' CHECK(status IN ('pending','posted','void')),
        payment_reference TEXT NOT NULL DEFAULT '',
        notes TEXT NOT NULL DEFAULT '',
        idempotency_key TEXT NOT NULL UNIQUE,
        void_reason TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CHECK(principal_cents+interest_cents+fees_cents>0)
      );
      CREATE INDEX IF NOT EXISTS vehicle_loan_tx_vehicle_date_idx ON vehicle_loan_transactions(vehicle_identification,transaction_date,identification);
      CREATE TABLE IF NOT EXISTS vehicle_loan_reconciliations (
        identification INTEGER PRIMARY KEY,
        vehicle_identification INTEGER NOT NULL REFERENCES cars(identification) ON DELETE RESTRICT,
        effective_date TEXT NOT NULL,
        balance_cents INTEGER NOT NULL CHECK(balance_cents>=0),
        source_reference TEXT NOT NULL DEFAULT '',
        notes TEXT NOT NULL DEFAULT '',
        actor_name TEXT NOT NULL DEFAULT 'Local operator',
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS vehicle_loan_reconcile_vehicle_date_idx ON vehicle_loan_reconciliations(vehicle_identification,effective_date,identification);
      CREATE TABLE IF NOT EXISTS vehicle_financing_documents (
        identification INTEGER PRIMARY KEY,
        vehicle_identification INTEGER NOT NULL REFERENCES cars(identification) ON DELETE RESTRICT,
        vin TEXT NOT NULL,
        lender TEXT NOT NULL,
        agreement_reference TEXT NOT NULL,
        document_sha256 TEXT NOT NULL CHECK(length(document_sha256)=64),
        filename TEXT NOT NULL,
        revision_number INTEGER NOT NULL CHECK(revision_number>0),
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(vin,lender,agreement_reference,document_sha256)
      );
      CREATE INDEX IF NOT EXISTS vehicle_financing_documents_vehicle_idx ON vehicle_financing_documents(vehicle_identification,revision_number);
      CREATE TABLE IF NOT EXISTS vehicle_financing_revisions (
        identification INTEGER PRIMARY KEY,
        vehicle_identification INTEGER NOT NULL REFERENCES cars(identification) ON DELETE RESTRICT,
        revision_number INTEGER NOT NULL CHECK(revision_number>0),
        action TEXT NOT NULL CHECK(action IN ('imported','reconciled','manual_edit')),
        document_identification INTEGER REFERENCES vehicle_financing_documents(identification),
        previous_payload TEXT,
        new_payload TEXT NOT NULL,
        actor_name TEXT NOT NULL DEFAULT 'Local operator',
        actor_role TEXT NOT NULL DEFAULT 'administrator',
        reason TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(vehicle_identification,revision_number)
      );
      CREATE INDEX IF NOT EXISTS vehicle_financing_revision_vehicle_idx ON vehicle_financing_revisions(vehicle_identification,revision_number);
    `);
    if (upgradeRevisionActionCheck) {
      db.exec(`INSERT INTO vehicle_financing_revisions(identification,vehicle_identification,revision_number,action,document_identification,previous_payload,new_payload,actor_name,actor_role,reason,created_at)
        SELECT identification,vehicle_identification,revision_number,action,document_identification,previous_payload,new_payload,actor_name,actor_role,reason,created_at FROM vehicle_financing_revisions_legacy;
        DROP TABLE vehicle_financing_revisions_legacy;`);
    }
    const transactionColumns = new Set((db.prepare("PRAGMA table_info(vehicle_loan_transactions)").all() as { name: string }[]).map((column) => column.name));
    if (!transactionColumns.has("expense_identification")) db.exec("ALTER TABLE vehicle_loan_transactions ADD COLUMN expense_identification INTEGER REFERENCES expenses(identification) ON DELETE RESTRICT");
    if (!transactionColumns.has("funding_source")) db.exec("ALTER TABLE vehicle_loan_transactions ADD COLUMN funding_source TEXT NOT NULL DEFAULT 'unknown' CHECK(funding_source IN ('business_account','shareholder','unknown'))");
    db.exec("DROP INDEX IF EXISTS vehicle_loan_tx_expense_unique; CREATE UNIQUE INDEX vehicle_loan_tx_expense_unique ON vehicle_loan_transactions(expense_identification) WHERE expense_identification IS NOT NULL AND status!='void'");
  })();
}

const validDate = (value: unknown) => {
  const date = String(value ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const parsed = new Date(`${date}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
};
const vehicleIdFrom = (req: Request) => {
  const id = Number(req.params.identification);
  if (!Number.isSafeInteger(id) || id <= 0) throw Object.assign(new Error("Vehicle ID must be a positive safe integer"), { status: 400 });
  return id;
};
const getVehicle = (db: Database.Database, id: number) => {
  const row = db.prepare("SELECT * FROM cars WHERE identification=? AND deleted_at IS NULL").get(id) as any;
  if (!row) throw Object.assign(new Error("Vehicle not found"), { status: 404 });
  return row;
};
const asObject = (value: unknown, message = "Request body must be an object") => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw Object.assign(new Error(message), { status: 400 });
  return value as Record<string, unknown>;
};
const safeText = (value: unknown, field: string, maxLength: number) => {
  if (typeof value !== "string") throw Object.assign(new Error(`${field} must be text`), { status: 400 });
  const out = value.trim();
  if (out.length > maxLength) throw Object.assign(new Error(`${field} is too long`), { status: 400 });
  return out;
};
const errorStatus = (error: any) => Number(error?.status) || (String(error?.message || "").includes("requires manager") ? 403 : 400);
const requireWriteRole = (requireRole: (minimum: Role) => void) => requireRole("manager");
const auditSource = (db: Database.Database, id: number, before: unknown, after: unknown, reason: string) => {
  db.prepare("INSERT INTO source_record_audit(source_type,source_identification,action,previous_payload,new_payload,reason) VALUES ('cars',?,'updated',?,?,?)")
    .run(id, JSON.stringify(before), JSON.stringify(after), reason);
};
const nextRevisionNumber = (db: Database.Database, vehicleId: number) => Number((db.prepare("SELECT COALESCE(MAX(revision_number),0)+1 AS n FROM vehicle_financing_revisions WHERE vehicle_identification=?").get(vehicleId) as any).n);
const fieldSnapshot = (car: any) => Object.fromEntries(termFields.map((field) => [field, car[field] ?? null]));
const integerFields = new Set(["loan_term_months", "loan_amortization_months", "loan_payment_day"]);
const numericFields = new Set(["purchase_price", "vehicle_sales_taxes", "vehicle_registration_fees", "vehicle_administration_fees", "gross_acquisition_outlay", "cash_down_payment", "manufacturer_rebate", "net_acquisition_outlay", "loan_original_amount", "loan_annual_interest_rate", "loan_term_months", "loan_amortization_months", "loan_monthly_payment", "loan_payment_day", "loan_balloon_payment", "loan_total_interest", "loan_contractual_total_interest", "loan_contractual_total_repayments"]);
const dateFields = new Set(["loan_start_date", "loan_first_payment_date", "loan_maturity_date"]);
const textLimits: Record<string, number> = { trim: 80, loan_lender: 120, loan_borrower: 120, loan_co_borrower: 120, loan_agreement_reference: 120, loan_rate_type: 40, loan_payment_frequency: 30, loan_payment_bank: 80, loan_interest_method: 40, loan_processing_delay_rule: 30, loan_bank_holidays_json: 2000 };
const validateImportedTerms = (input: Record<string, unknown>) => {
  const terms: Record<string, unknown> = {};
  for (const [field, raw] of Object.entries(input)) {
    if (!termFieldSet.has(field)) throw Object.assign(new Error(`Unsupported imported financing field: ${field}`), { status: 400 });
    if (field === "vin") {
      const vin = String(raw ?? "").trim().toUpperCase();
      if (!/^[A-HJ-NPR-Z0-9]{17}$/.test(vin)) throw Object.assign(new Error("Imported VIN must be exactly 17 valid VIN characters"), { status: 400 });
      terms[field] = vin;
    } else if (numericFields.has(field)) {
      const number = Number(raw);
      if (!Number.isFinite(number) || number < 0 || (integerFields.has(field) && !Number.isSafeInteger(number))) throw Object.assign(new Error(`${field} must be a non-negative ${integerFields.has(field) ? "whole number" : "number"}`), { status: 400 });
      if (field === "loan_payment_day" && number !== 0 && (number < 1 || number > 31)) throw Object.assign(new Error("Payment day must be between 1 and 31"), { status: 400 });
      if ((field === "loan_term_months" || field === "loan_amortization_months") && number > 600) throw Object.assign(new Error(`${field} must be 600 months or fewer`), { status: 400 });
      if (field === "loan_annual_interest_rate" && number > 100) throw Object.assign(new Error("Annual interest rate must be 100% or less"), { status: 400 });
      terms[field] = number;
    } else if (dateFields.has(field)) {
      if (raw === null || raw === "") { terms[field] = null; continue; }
      if (!validDate(raw)) throw Object.assign(new Error(`${field} must be a valid ISO date`), { status: 400 });
      terms[field] = String(raw);
    } else if (field === "loan_processing_delay_rule") {
      const rule = String(raw ?? "");
      if (rule !== "unresolved" && rule !== "next_business_day") throw Object.assign(new Error("Unsupported loan processing-delay rule"), { status: 400 });
      terms[field] = rule;
    } else if (field === "loan_bank_holidays_json") {
      terms[field] = JSON.stringify(normalizeBankHolidayDates(raw));
    } else {
      const value = safeText(raw, field, textLimits[field] ?? 120);
      terms[field] = value;
    }
  }
  return terms;
};

export function registerVehicleFinancingApi(
  app: Express,
  db: Database.Database,
  requireRole: (minimum: Role) => void,
  actor: { name: string; role: string },
) {
  app.get("/api/cars/:identification/financing-ledger", (req, res) => {
    try {
      requireRole("staff");
      const id = vehicleIdFrom(req);
      getVehicle(db, id);
      res.json({
        transactions: db.prepare("SELECT * FROM vehicle_loan_transactions WHERE vehicle_identification=? ORDER BY transaction_date,identification").all(id),
        legacy_expenses: db.prepare("SELECT e.identification,e.date,e.category,e.description,e.amount,e.treatment FROM expenses e WHERE e.vehicle_identification=? AND e.deleted_at IS NULL AND (lower(e.category) LIKE '%finance%' OR lower(e.category) LIKE '%loan%' OR e.treatment='loan_principal') AND NOT EXISTS (SELECT 1 FROM vehicle_loan_transactions t WHERE t.expense_identification=e.identification AND t.status!='void') ORDER BY e.date,e.identification").all(id),
        reconciliations: db.prepare("SELECT * FROM vehicle_loan_reconciliations WHERE vehicle_identification=? ORDER BY effective_date,identification").all(id),
        documents: db.prepare("SELECT identification,vehicle_identification,vin,lender,agreement_reference,document_sha256,filename,revision_number,created_at FROM vehicle_financing_documents WHERE vehicle_identification=? ORDER BY revision_number").all(id),
        revisions: db.prepare("SELECT identification,vehicle_identification,revision_number,action,document_identification,previous_payload,new_payload,actor_name,reason,created_at FROM vehicle_financing_revisions WHERE vehicle_identification=? ORDER BY revision_number").all(id),
      });
    } catch (error: any) { res.status(errorStatus(error)).json({ error: error.message || "Could not read vehicle financing ledger" }); }
  });

  app.post("/api/cars/:identification/loan-transactions", (req, res) => {
    try {
      requireWriteRole(requireRole);
      const vehicleId = vehicleIdFrom(req);
      const body = asObject(req.body);
      const date = String(body.transaction_date ?? "");
      const type = String(body.type ?? "");
      const status = String(body.status ?? "posted");
      if (!validDate(date)) throw Object.assign(new Error("Enter a valid transaction date"), { status: 400 });
      if (!["scheduled_payment", "extra_principal", "payoff", "adjustment"].includes(type)) throw Object.assign(new Error("Choose a supported loan transaction type"), { status: 400 });
      if (status !== "posted" && status !== "pending") throw Object.assign(new Error("New transactions must be pending or posted"), { status: 400 });
      const amount = (field: string) => {
        const value = body[field] === undefined ? 0 : Number(body[field]);
        if (!Number.isSafeInteger(value) || value < 0) throw Object.assign(new Error(`${field} must be a non-negative whole number of cents`), { status: 400 });
        return value;
      };
      const principal = amount("principal_cents"), interest = amount("interest_cents"), fees = amount("fees_cents");
      if (principal + interest + fees <= 0) throw Object.assign(new Error("Enter principal, interest or fees"), { status: 400 });
      if (type === "extra_principal" && (principal <= 0 || interest !== 0 || fees !== 0)) throw Object.assign(new Error("Extra principal entries must contain principal only"), { status: 400 });
      const key = safeText(body.idempotency_key, "Idempotency key", 120);
      if (!key) throw Object.assign(new Error("Idempotency key is required"), { status: 400 });
      const reference = safeText(body.payment_reference ?? "", "Payment reference", 120);
      if (status === "posted" && !reference) throw Object.assign(new Error("A posted actual transaction requires a payment or statement reference"), { status: 400 });
      const notes = safeText(body.notes ?? "", "Notes", 2000);
      const expenseId = body.expense_identification == null || body.expense_identification === "" ? null : Number(body.expense_identification);
      if (expenseId !== null && (!Number.isSafeInteger(expenseId) || expenseId <= 0)) throw Object.assign(new Error("Expense ID must be a positive safe integer"), { status: 400 });
      const fundingSource = String(body.funding_source ?? "unknown");
      if (!["business_account", "shareholder", "unknown"].includes(fundingSource)) throw Object.assign(new Error("Choose business account, shareholder, or unknown funding"), { status: 400 });
      const result = db.transaction(() => {
        getVehicle(db, vehicleId);
        const existing: any = db.prepare("SELECT * FROM vehicle_loan_transactions WHERE idempotency_key=?").get(key);
        if (expenseId !== null) {
          const alreadyLinked: any = db.prepare("SELECT identification FROM vehicle_loan_transactions WHERE expense_identification=? AND status<>'void' AND idempotency_key<>?").get(expenseId, key);
          if (alreadyLinked) throw Object.assign(new Error("This legacy finance expense is already linked to another loan transaction"), { status: 409 });
          const expense: any = db.prepare("SELECT vehicle_identification,deleted_at,amount,category,treatment FROM expenses WHERE identification=?").get(expenseId);
          if (!expense || expense.deleted_at || Number(expense.vehicle_identification) !== vehicleId) throw Object.assign(new Error("Linked finance expense must be active and belong to this vehicle"), { status: 400 });
          if (!String(expense.category || "").toLowerCase().includes("finance") && !String(expense.category || "").toLowerCase().includes("loan") && expense.treatment !== "loan_principal") throw Object.assign(new Error("Only a finance or loan expense can be linked to a loan transaction"), { status: 400 });
          if (Math.round(Math.abs(Number(expense.amount)) * 100) !== principal + interest + fees) throw Object.assign(new Error("Principal, interest and fees must equal the linked legacy expense amount"), { status: 400 });
        }
        const proposed = { vehicle_identification: vehicleId, transaction_date: date, transaction_type: type, principal_cents: principal, interest_cents: interest, fees_cents: fees, expense_identification: expenseId, funding_source: fundingSource, status, payment_reference: reference, notes };
        if (existing) {
          if (["vehicle_identification", "transaction_date", "transaction_type", "principal_cents", "interest_cents", "fees_cents", "expense_identification", "funding_source"].some((field) => String(existing[field] ?? "") !== String((proposed as any)[field] ?? ""))) throw Object.assign(new Error("Idempotency key was already used for different loan transaction data"), { status: 409 });
          return existing;
        }
        const inserted = db.prepare(`INSERT INTO vehicle_loan_transactions(vehicle_identification,transaction_date,transaction_type,principal_cents,interest_cents,fees_cents,expense_identification,funding_source,status,payment_reference,notes,idempotency_key)
          VALUES (@vehicle_identification,@transaction_date,@transaction_type,@principal_cents,@interest_cents,@fees_cents,@expense_identification,@funding_source,@status,@payment_reference,@notes,@idempotency_key)`)
          .run({ ...proposed, idempotency_key: key });
        const row = db.prepare("SELECT * FROM vehicle_loan_transactions WHERE identification=?").get(inserted.lastInsertRowid);
        auditSource(db, vehicleId, null, row, "Vehicle loan transaction recorded");
        return row;
      })();
      res.status(201).json(result);
    } catch (error: any) { res.status(errorStatus(error)).json({ error: error.message || "Could not record vehicle loan transaction" }); }
  });

  app.post("/api/cars/:identification/loan-transactions/:transactionId/void", (req, res) => {
    try {
      requireWriteRole(requireRole);
      const vehicleId = vehicleIdFrom(req);
      const transactionId = Number(req.params.transactionId);
      if (!Number.isSafeInteger(transactionId) || transactionId <= 0) throw Object.assign(new Error("Transaction ID is invalid"), { status: 400 });
      const body = asObject(req.body);
      const reason = safeText(body.reason, "Void reason", 500);
      if (reason.length < 5) throw Object.assign(new Error("Enter a void reason with at least five characters"), { status: 400 });
      const result = db.transaction(() => {
        const before: any = db.prepare("SELECT * FROM vehicle_loan_transactions WHERE identification=? AND vehicle_identification=?").get(transactionId, vehicleId);
        if (!before) throw Object.assign(new Error("Loan transaction not found"), { status: 404 });
        if (before.status === "void") return before;
        db.prepare("UPDATE vehicle_loan_transactions SET status='void',void_reason=? WHERE identification=?").run(reason, transactionId);
        const after = db.prepare("SELECT * FROM vehicle_loan_transactions WHERE identification=?").get(transactionId);
        auditSource(db, vehicleId, before, after, `Vehicle loan transaction voided: ${reason}`);
        return after;
      })();
      res.json(result);
    } catch (error: any) { res.status(errorStatus(error)).json({ error: error.message || "Could not void vehicle loan transaction" }); }
  });

  app.post("/api/cars/:identification/loan-transactions/:transactionId/post", (req, res) => {
    try {
      requireWriteRole(requireRole);
      const vehicleId = vehicleIdFrom(req);
      const transactionId = Number(req.params.transactionId);
      if (!Number.isSafeInteger(transactionId) || transactionId <= 0) throw Object.assign(new Error("Transaction ID is invalid"), { status: 400 });
      const body = asObject(req.body ?? {});
      const result = db.transaction(() => {
        const before: any = db.prepare("SELECT * FROM vehicle_loan_transactions WHERE identification=? AND vehicle_identification=?").get(transactionId, vehicleId);
        if (!before) throw Object.assign(new Error("Loan transaction not found"), { status: 404 });
        if (before.status === "void") throw Object.assign(new Error("A void loan transaction cannot be posted"), { status: 409 });
        if (before.status === "posted") return before;
        const date = body.transaction_date === undefined ? before.transaction_date : String(body.transaction_date);
        if (!validDate(date)) throw Object.assign(new Error("Enter a valid posted transaction date"), { status: 400 });
        const reference = body.payment_reference === undefined ? before.payment_reference : safeText(body.payment_reference, "Payment reference", 120);
        if (!reference) throw Object.assign(new Error("A pending transaction needs a payment or statement reference before it can be posted"), { status: 400 });
        db.prepare("UPDATE vehicle_loan_transactions SET status='posted',transaction_date=?,payment_reference=? WHERE identification=?").run(date, reference, transactionId);
        const after = db.prepare("SELECT * FROM vehicle_loan_transactions WHERE identification=?").get(transactionId);
        auditSource(db, vehicleId, before, after, "Pending vehicle loan transaction marked posted from recorded payment evidence");
        return after;
      })();
      res.json(result);
    } catch (error: any) { res.status(errorStatus(error)).json({ error: error.message || "Could not post vehicle loan transaction" }); }
  });

  app.post("/api/cars/:identification/loan-reconciliations", (req, res) => {
    try {
      requireWriteRole(requireRole);
      const vehicleId = vehicleIdFrom(req);
      const body = asObject(req.body);
      const date = String(body.effective_date ?? "");
      const balance = Number(body.balance_cents);
      if (!validDate(date)) throw Object.assign(new Error("Enter a valid statement effective date"), { status: 400 });
      if (!Number.isSafeInteger(balance) || balance < 0) throw Object.assign(new Error("Statement balance must be a non-negative whole number of cents"), { status: 400 });
      const reference = safeText(body.source_reference ?? "", "Statement reference", 120);
      const notes = safeText(body.notes ?? "", "Notes", 2000);
      const saved = db.transaction(() => {
        const before: any = getVehicle(db, vehicleId);
        const previous = { loan_current_balance: before.loan_current_balance, loan_balance_effective_date: before.loan_balance_effective_date };
        const inserted = db.prepare(`INSERT INTO vehicle_loan_reconciliations(vehicle_identification,effective_date,balance_cents,source_reference,notes,actor_name)
          VALUES (?,?,?,?,?,?)`).run(vehicleId, date, balance, reference, notes, actor.name);
        db.prepare("UPDATE cars SET loan_current_balance=?,loan_balance_effective_date=? WHERE identification=?").run(balance / 100, date, vehicleId);
        const current = { loan_current_balance: balance / 100, loan_balance_effective_date: date };
        auditSource(db, vehicleId, previous, current, "Vehicle loan balance reconciled against lender statement");
        const revisionNumber = nextRevisionNumber(db, vehicleId);
        db.prepare(`INSERT INTO vehicle_financing_revisions(vehicle_identification,revision_number,action,previous_payload,new_payload,actor_name,actor_role,reason)
          VALUES (?,?,'reconciled',?,?,?,?,?)`).run(vehicleId, revisionNumber, JSON.stringify(previous), JSON.stringify({ ...current, source_reference: reference, notes }), actor.name, actor.role, "Lender statement reconciliation");
        return db.prepare("SELECT * FROM vehicle_loan_reconciliations WHERE identification=?").get(inserted.lastInsertRowid);
      })();
      res.status(201).json(saved);
    } catch (error: any) { res.status(errorStatus(error)).json({ error: error.message || "Could not reconcile lender balance" }); }
  });

  app.post("/api/cars/:identification/financing-import-preview", (req, res) => {
    try {
      requireWriteRole(requireRole);
      const vehicleId = vehicleIdFrom(req);
      const body = asObject(req.body);
      const filename = safeText(body.filename, "Filename", 180);
      const encoded = safeText(body.content_base64, "Document bytes", 12_000_000);
      if (!filename || filename.includes("/") || filename.includes("\\")) throw Object.assign(new Error("Use a plain agreement filename without a path"), { status: 400 });
      if (!/^[A-Za-z0-9._ -]+$/.test(filename)) throw Object.assign(new Error("Filename contains unsupported characters"), { status: 400 });
      if (!encoded || encoded.length % 4 !== 0 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) throw Object.assign(new Error("Document content must be valid base64 from an actual file"), { status: 400 });
      const documentBytes = Buffer.from(encoded, "base64");
      if (documentBytes.length === 0 || documentBytes.length > 8 * 1024 * 1024) throw Object.assign(new Error("Agreement file must be between 1 byte and 8 MB"), { status: 400 });
      const rawTerms = asObject(body.terms, "Parsed agreement terms must be an object");
      const terms = validateImportedTerms(rawTerms);
      if (!terms.vin || !terms.loan_lender || !terms.loan_agreement_reference) throw Object.assign(new Error("Parsed terms must include VIN, lender and agreement reference"), { status: 400 });
      const vin = String(terms.vin);
      const lender = String(terms.loan_lender).trim();
      const agreementReference = String(terms.loan_agreement_reference).trim();
      if (lender.length > 120 || agreementReference.length > 120) throw Object.assign(new Error("Lender and agreement reference must be 120 characters or fewer"), { status: 400 });
      const car: any = getVehicle(db, vehicleId);
      if (car.vin && car.vin !== vin) throw Object.assign(new Error("Imported VIN conflicts with the vehicle's assigned VIN"), { status: 409 });
      const otherVehicle: any = db.prepare("SELECT identification FROM cars WHERE vin=? AND identification<>? AND deleted_at IS NULL").get(vin, vehicleId);
      if (otherVehicle) throw Object.assign(new Error(`Imported VIN is already assigned to vehicle ${otherVehicle.identification}`), { status: 409 });
      const docHash = createHash("sha256").update(documentBytes).digest("hex");
      const duplicate: any = db.prepare("SELECT * FROM vehicle_financing_documents WHERE vin=? AND lender=? AND agreement_reference=? AND document_sha256=?")
        .get(vin, lender, agreementReference, docHash);
      const before = fieldSnapshot(car);
      const after = { ...before, ...terms };
      const changes = Object.keys(terms).filter((field) => String(before[field] ?? "") !== String(terms[field] ?? ""))
        .map((field) => ({ field, before: before[field] ?? null, after: terms[field] ?? null }));
      const token = duplicate ? null : randomUUID();
      if (token) previews.set(token, { vehicleId, documentHash: docHash, filename, terms, before, expiresAt: Date.now() + 15 * 60 * 1000 });
      res.json({ preview_token: token, document_sha256: docHash, duplicate: Boolean(duplicate), duplicate_document_identification: duplicate?.identification ?? null, changes, before, after, expires_in_seconds: token ? 900 : 0 });
    } catch (error: any) { res.status(errorStatus(error)).json({ error: error.message || "Could not preview agreement import" }); }
  });

  app.post("/api/cars/:identification/financing-import-apply", (req, res) => {
    try {
      requireWriteRole(requireRole);
      const vehicleId = vehicleIdFrom(req);
      const body = asObject(req.body);
      const token = safeText(body.preview_token, "Preview token", 80);
      const preview = previews.get(token);
      if (!preview || preview.vehicleId !== vehicleId || preview.expiresAt < Date.now()) {
        previews.delete(token);
        throw Object.assign(new Error("Agreement preview is missing or expired; upload the file again"), { status: 409 });
      }
      const result = db.transaction(() => {
        const car: any = getVehicle(db, vehicleId);
        const before = fieldSnapshot(car);
        if (termFields.some((field) => String(before[field] ?? "") !== String(preview.before[field] ?? ""))) throw Object.assign(new Error("Vehicle financing changed after the preview; reload and preview the file again"), { status: 409 });
        const duplicate = db.prepare("SELECT identification FROM vehicle_financing_documents WHERE vin=? AND lender=? AND agreement_reference=? AND document_sha256=?")
          .get(preview.terms.vin, preview.terms.loan_lender, preview.terms.loan_agreement_reference, preview.documentHash);
        if (duplicate) throw Object.assign(new Error("This VIN, lender, agreement reference and file hash are already registered"), { status: 409 });
        const columnNames = Object.keys(preview.terms);
        if (columnNames.length === 0) throw Object.assign(new Error("There are no parsed terms to apply"), { status: 400 });
        const after = { ...before, ...preview.terms };
        const changed = columnNames.filter((field) => String(before[field] ?? "") !== String(after[field] ?? ""));
        if (changed.length) {
          db.prepare(`UPDATE cars SET ${changed.map((field) => `${field}=@${field}`).join(",")} WHERE identification=@identification`)
            .run({ ...Object.fromEntries(changed.map((field) => [field, after[field]])), identification: vehicleId });
        }
        const revisionNumber = nextRevisionNumber(db, vehicleId);
        const documentResult = db.prepare(`INSERT INTO vehicle_financing_documents(vehicle_identification,vin,lender,agreement_reference,document_sha256,filename,revision_number)
          VALUES (?,?,?,?,?,?,?)`).run(vehicleId, preview.terms.vin, preview.terms.loan_lender, preview.terms.loan_agreement_reference, preview.documentHash, preview.filename, revisionNumber);
        const documentId = Number(documentResult.lastInsertRowid);
        db.prepare(`INSERT INTO vehicle_financing_revisions(vehicle_identification,revision_number,action,document_identification,previous_payload,new_payload,actor_name,actor_role,reason)
          VALUES (?,?,'imported',?,?,?,?,?,?)`).run(vehicleId, revisionNumber, documentId, JSON.stringify(before), JSON.stringify(after), actor.name, actor.role, `Agreement import preview applied; SHA-256 ${preview.documentHash}`);
        auditSource(db, vehicleId, before, after, `Financing agreement import applied; SHA-256 ${preview.documentHash}`);
        return { vehicle_identification: vehicleId, revision_number: revisionNumber, document_identification: documentId, document_sha256: preview.documentHash, changes: changed.map((field) => ({ field, before: before[field] ?? null, after: after[field] ?? null })) };
      })();
      previews.delete(token);
      res.json(result);
    } catch (error: any) { res.status(errorStatus(error)).json({ error: error.message || "Could not apply agreement import" }); }
  });
}
