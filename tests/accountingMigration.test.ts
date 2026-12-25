import assert from "node:assert/strict";
import test from "node:test";
import Database from "better-sqlite3";
import { installAccountingSchema } from "../server/accounting";

test("accounting migration is additive, versioned, repeat-safe and flags legacy records", () => {
  const db = new Database(":memory:");
  db.exec(`
    CREATE TABLE cars (identification INTEGER PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE rentals (identification INTEGER PRIMARY KEY, renter TEXT NOT NULL);
    CREATE TABLE expenses (identification INTEGER PRIMARY KEY, amount REAL NOT NULL);
    CREATE TABLE valuations (identification INTEGER PRIMARY KEY, market_value REAL NOT NULL);
    INSERT INTO cars VALUES (7,'Existing car');
    INSERT INTO rentals VALUES (8,'Existing renter');
    INSERT INTO expenses VALUES (9,123.45);
  `);
  installAccountingSchema(db);
  installAccountingSchema(db);
  assert.deepEqual(db.prepare("SELECT * FROM cars").get(), { identification: 7, name: "Existing car", owner_entity_identification: null, operating_entity_identification: null, accounting_review_status: "unassigned", deleted_at: null });
  assert.equal((db.prepare("SELECT COUNT(*) AS count FROM journal_entries").get() as any).count, 0);
  assert.equal((db.prepare("SELECT COUNT(*) AS count FROM accounting_review_flags WHERE status='open'").get() as any).count, 3);
  assert.equal((db.prepare("SELECT COUNT(*) AS count FROM schema_migrations WHERE version=1").get() as any).count, 1);
  assert.ok((db.prepare("PRAGMA table_info(rental_switch_price_terms)").all() as any[]).some((column)=>column.name==="result_payload"));
  const expenseColumns=(db.prepare("PRAGMA table_info(expenses)").all() as any[]).map((column)=>column.name);
  assert.ok(["recurring_start_date","recurring_end_date","input_tax_credit_status","gst_amount_cents","pst_amount_cents"].every((column)=>expenseColumns.includes(column)));
  assert.equal((db.prepare("SELECT input_tax_credit_status FROM expenses WHERE identification=9").get() as any).input_tax_credit_status,"pending_review");
  db.prepare("UPDATE expenses SET recurring_start_date=?,recurring_end_date=?,input_tax_credit_status=?,gst_amount_cents=?,pst_amount_cents=? WHERE identification=9").run("2025-01-01","2025-03-31","eligible",500,250);
  assert.deepEqual(db.prepare("SELECT recurring_start_date,recurring_end_date,input_tax_credit_status,gst_amount_cents,pst_amount_cents FROM expenses WHERE identification=9").get(),{recurring_start_date:"2025-01-01",recurring_end_date:"2025-03-31",input_tax_credit_status:"eligible",gst_amount_cents:500,pst_amount_cents:250});
  db.close();
});

test("expense field migration upgrades an existing v1 database and is repeat-safe", () => {
  const db = new Database(":memory:");
  db.exec(`
    CREATE TABLE cars (identification INTEGER PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE rentals (identification INTEGER PRIMARY KEY, renter TEXT NOT NULL);
    CREATE TABLE expenses (identification INTEGER PRIMARY KEY, amount REAL NOT NULL, recurring_monthly INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE valuations (identification INTEGER PRIMARY KEY, market_value REAL NOT NULL);
    CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY,name TEXT NOT NULL,applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
    INSERT INTO expenses VALUES (12, 55.25, 1);
    INSERT INTO schema_migrations(version,name) VALUES (1,'legacy v1');
    INSERT INTO schema_migrations(version,name) VALUES (2,'insurance schema migration');
  `);
  installAccountingSchema(db);
  installAccountingSchema(db);
  const columns = (db.prepare("PRAGMA table_info(expenses)").all() as any[]);
  const names = columns.map((column) => column.name);
  assert.ok(names.includes("recurring_start_date"));
  assert.ok(names.includes("recurring_end_date"));
  assert.equal(columns.find((column) => column.name === "recurring_start_date").notnull, 0);
  assert.equal(columns.find((column) => column.name === "recurring_end_date").notnull, 0);
  assert.deepEqual(db.prepare("SELECT amount,recurring_monthly,recurring_start_date,recurring_end_date FROM expenses WHERE identification=12").get(), {
    amount: 55.25, recurring_monthly: 1, recurring_start_date: null, recurring_end_date: null,
  });
  db.prepare("UPDATE expenses SET recurring_start_date=?,recurring_end_date=? WHERE identification=12").run("2026-01-01", "2026-02-01");
  db.prepare("UPDATE expenses SET recurring_start_date=NULL,recurring_end_date=NULL WHERE identification=12").run();
  assert.deepEqual(db.prepare("SELECT recurring_start_date,recurring_end_date FROM expenses WHERE identification=12").get(), {
    recurring_start_date: null, recurring_end_date: null,
  });
  assert.equal((db.prepare("SELECT COUNT(*) AS count FROM schema_migrations WHERE version=102").get() as any).count, 1);
  const switchTermColumns=(db.prepare("PRAGMA table_info(rental_switch_price_terms)").all() as any[]).map((column)=>column.name);
  assert.ok(["rental_identification","switch_date","pricing_mode","contract_delta_cents","result_payload"].every((column)=>switchTermColumns.includes(column)));
  assert.equal((db.prepare("SELECT COUNT(*) AS count FROM schema_migrations WHERE version=103").get() as any).count,1);
  installAccountingSchema(db);
  assert.equal((db.prepare("SELECT COUNT(*) AS count FROM schema_migrations WHERE version=103").get() as any).count,1,"switch price schema repair is idempotent");
  db.close();
});

test("revenue allocation migration restores a missing contract-term table on an upgraded database", () => {
  const db = new Database(":memory:");
  db.exec(`
    CREATE TABLE cars (identification INTEGER PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE rentals (identification INTEGER PRIMARY KEY, renter TEXT NOT NULL);
    CREATE TABLE expenses (identification INTEGER PRIMARY KEY, amount REAL NOT NULL);
    CREATE TABLE valuations (identification INTEGER PRIMARY KEY, market_value REAL NOT NULL);
  `);
  installAccountingSchema(db);
  db.exec("DROP TABLE rental_contract_terms; DELETE FROM schema_migrations WHERE version=109");

  installAccountingSchema(db);
  installAccountingSchema(db);

  const columns = (db.prepare("PRAGMA table_info(rental_contract_terms)").all() as any[]).map((column) => column.name);
  assert.ok(["identification", "rental_identification", "effective_date", "service_start_date", "service_end_date", "amount_cents", "revenue_allocation_method"].every((column) => columns.includes(column)));
  assert.equal((db.prepare("SELECT COUNT(*) AS count FROM schema_migrations WHERE version=109").get() as any).count, 1);
  db.close();
});
