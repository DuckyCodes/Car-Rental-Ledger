import type Database from "better-sqlite3";
import { normalizeSqlitePayload, type SqliteColumn } from "./sqlitePayload";

export function ensureRecurringExpenseColumns(db: Database.Database): SqliteColumn[] {
  for (const column of ["recurring_start_date", "recurring_end_date"]) {
    const schema = db.prepare("PRAGMA table_info(expenses)").all() as SqliteColumn[];
    if (!schema.some((item) => item.name === column))
      db.exec(`ALTER TABLE expenses ADD COLUMN ${column} TEXT`);
  }
  return db.prepare("PRAGMA table_info(expenses)").all() as SqliteColumn[];
}

/** Restore an expense from either backup format; old records get null dates. */
export function insertExpenseBackupRow(db: Database.Database, row: Record<string, unknown>) {
  const schema = db.prepare("PRAGMA table_info(expenses)").all() as SqliteColumn[];
  const withRecurringDates = {
    ...row,
    recurring_start_date: row.recurring_start_date ?? null,
    recurring_end_date: row.recurring_end_date ?? null,
  };
  const payload = normalizeSqlitePayload(
    "expenses",
    withRecurringDates,
    schema,
    "POST /api/restore tables.expenses",
    undefined,
    true,
  );
  const columns = Object.keys(payload);
  if (!columns.length) return;
  db.prepare(`INSERT INTO expenses (${columns.join(",")}) VALUES (${columns.map((column) => `@${column}`).join(",")})`).run(payload);
}
