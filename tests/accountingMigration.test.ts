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
  db.close();
});
