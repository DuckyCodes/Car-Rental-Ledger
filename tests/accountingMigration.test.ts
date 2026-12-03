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
  const expenseColumns=(db.prepare("PRAGMA table_info(expenses)").all() as any[]).map((column)=>column.name);
  assert.ok(["recurring_start_date","recurring_end_date","input_tax_credit_status","gst_amount_cents","pst_amount_cents"].every((column)=>expenseColumns.includes(column)));
  assert.equal((db.prepare("SELECT input_tax_credit_status FROM expenses WHERE identification=9").get() as any).input_tax_credit_status,"pending_review");
  db.prepare("UPDATE expenses SET recurring_start_date=?,recurring_end_date=?,input_tax_credit_status=?,gst_amount_cents=?,pst_amount_cents=? WHERE identification=9").run("2025-01-01","2025-03-31","eligible",500,250);
  assert.deepEqual(db.prepare("SELECT recurring_start_date,recurring_end_date,input_tax_credit_status,gst_amount_cents,pst_amount_cents FROM expenses WHERE identification=9").get(),{recurring_start_date:"2025-01-01",recurring_end_date:"2025-03-31",input_tax_credit_status:"eligible",gst_amount_cents:500,pst_amount_cents:250});
  db.close();
});
