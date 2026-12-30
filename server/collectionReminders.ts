import type Database from "better-sqlite3";
import { isValidIsoDate } from "./dateValidation";

export type CollectionObligation = {
  obligation_key: string;
  source_type: "rental_balance" | "rental_installment" | "management_balance" | "insurance_reimbursement" | "bank_reconciliation" | "classification_review";
  source_identification: number;
  insurance_identification?: number | null;
  rental_identification: number | null;
  renter: string;
  vehicle_identification: number | null;
  reason: string;
  original_amount_cents: number;
  paid_amount_cents: number;
  remaining_amount_cents: number;
  confirmed_amount_cents?: number | null;
  due_date: string | null;
  last_payment_date: string | null;
  last_payment_status?: "posted" | "confirmed_unreconciled" | null;
  reminder_type: "collection" | "bank_reconciliation" | "review";
};

export type ReminderSettings = {
  pre_due_days: number[];
  first_overdue_days: number;
  overdue_repeat_days: number;
  undated_repeat_days: number;
  time_zone: "America/Vancouver";
};

const defaultSettings: ReminderSettings = {
  pre_due_days: [7, 3, 0],
  first_overdue_days: 1,
  overdue_repeat_days: 7,
  undated_repeat_days: 7,
  time_zone: "America/Vancouver",
};

function addDays(date: string, days: number) {
  const [year, month, day] = date.split("-").map(Number);
  const value = new Date(Date.UTC(year, month - 1, day + days));
  return `${value.getUTCFullYear()}-${String(value.getUTCMonth() + 1).padStart(2, "0")}-${String(value.getUTCDate()).padStart(2, "0")}`;
}

function advanceRepeatDate(previousDate: string, today: string, intervalDays: number) {
  if (previousDate >= today) return previousDate;
  const elapsed = Math.floor((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${previousDate}T00:00:00Z`)) / 86_400_000);
  // Keep missed reminders due when the app was closed. Advance to the current
  // scheduled occurrence only once its repeat interval has actually elapsed.
  return addDays(previousDate, Math.floor(elapsed / intervalDays) * intervalDays);
}

function validInterval(value: unknown, fallback: number, max = 365) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 1 && number <= max ? number : fallback;
}

function normalizeSettings(value: any): ReminderSettings {
  const intervals: number[] = Array.isArray(value?.pre_due_days)
    ? [...new Set<number>(value.pre_due_days.map(Number).filter((days: number) => Number.isSafeInteger(days) && days >= 0 && days <= 365))].sort((a, b) => b - a).slice(0, 12)
    : defaultSettings.pre_due_days;
  return {
    pre_due_days: intervals.length ? intervals : defaultSettings.pre_due_days,
    first_overdue_days: validInterval(value?.first_overdue_days, defaultSettings.first_overdue_days),
    overdue_repeat_days: validInterval(value?.overdue_repeat_days, defaultSettings.overdue_repeat_days),
    undated_repeat_days: validInterval(value?.undated_repeat_days, defaultSettings.undated_repeat_days),
    time_zone: "America/Vancouver",
  };
}

export function nextAutomaticReminderDate(dueDate: string | null, today: string, settings: ReminderSettings) {
  if (!dueDate) return today;
  if (dueDate >= today) {
    const scheduled = settings.pre_due_days.map((days) => addDays(dueDate, -days)).sort();
    if (scheduled.some((date) => date < today)) return today;
    return scheduled.find((date) => date >= today) || dueDate;
  }
  const first = addDays(dueDate, settings.first_overdue_days);
  if (first >= today) return first;
  const elapsed = Math.floor((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${first}T00:00:00Z`)) / 86_400_000);
  // If the app was closed on a scheduled reminder date, keep the reminder due
  // until the owner acts instead of skipping forward to a future interval.
  return addDays(first, Math.floor(elapsed / settings.overdue_repeat_days) * settings.overdue_repeat_days);
}

export function installCollectionReminderSchema(db: Database.Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS customer_collection_reminder_settings (
      singleton_id INTEGER PRIMARY KEY CHECK(singleton_id=1),
      pre_due_days_json TEXT NOT NULL DEFAULT '[7,3,0]',
      first_overdue_days INTEGER NOT NULL DEFAULT 1 CHECK(first_overdue_days BETWEEN 1 AND 365),
      overdue_repeat_days INTEGER NOT NULL DEFAULT 7 CHECK(overdue_repeat_days BETWEEN 1 AND 365),
      undated_repeat_days INTEGER NOT NULL DEFAULT 7 CHECK(undated_repeat_days BETWEEN 1 AND 365),
      time_zone TEXT NOT NULL DEFAULT 'America/Vancouver',
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS customer_collection_reminders (
      identification INTEGER PRIMARY KEY,
      obligation_key TEXT NOT NULL UNIQUE,
      source_type TEXT NOT NULL,
      source_identification INTEGER NOT NULL,
      rental_identification INTEGER,
      reminder_type TEXT NOT NULL CHECK(reminder_type IN ('collection','bank_reconciliation','review')),
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','resolved')),
      due_date TEXT,
      next_follow_up_date TEXT NOT NULL,
      follow_up_mode TEXT NOT NULL DEFAULT 'automatic' CHECK(follow_up_mode IN ('automatic','custom','contacted','snoozed')),
      snoozed_until TEXT,
      last_contacted_date TEXT,
      last_observed_remaining_cents INTEGER NOT NULL DEFAULT 0 CHECK(last_observed_remaining_cents>=0),
      resolved_at TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS customer_collection_reminders_rental_idx ON customer_collection_reminders(rental_identification,status,next_follow_up_date);
    CREATE TABLE IF NOT EXISTS customer_collection_reminder_events (
      identification INTEGER PRIMARY KEY,
      reminder_identification INTEGER NOT NULL REFERENCES customer_collection_reminders(identification) ON DELETE RESTRICT,
      event_type TEXT NOT NULL CHECK(event_type IN ('created','contacted','snoozed','follow_up_changed','note_added','resolved','reopened')),
      event_date TEXT NOT NULL,
      detail TEXT NOT NULL DEFAULT '',
      idempotency_key TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS customer_collection_reminder_events_reminder_idx ON customer_collection_reminder_events(reminder_identification,identification);
  `);
  db.prepare("INSERT OR IGNORE INTO customer_collection_reminder_settings(singleton_id) VALUES (1)").run();
  db.prepare("INSERT OR IGNORE INTO schema_migrations(version,name) VALUES (113,?)").run("persistent customer collection reminders and follow-ups");
}

export function getCollectionReminderSettings(db: Database.Database): ReminderSettings {
  const row = db.prepare("SELECT * FROM customer_collection_reminder_settings WHERE singleton_id=1").get() as any;
  let preDueDays: unknown = defaultSettings.pre_due_days;
  try { preDueDays = JSON.parse(row?.pre_due_days_json || "[7,3,0]"); } catch { /* Keep safe defaults. */ }
  return normalizeSettings({ ...row, pre_due_days: preDueDays });
}

export function updateCollectionReminderSettings(db: Database.Database, input: any) {
  if (!Array.isArray(input?.pre_due_days) || input.pre_due_days.length > 12 || input.pre_due_days.some((day: unknown) => !Number.isSafeInteger(Number(day)) || Number(day) < 0 || Number(day) > 365))
    throw new Error("Enter up to 12 whole-number reminders, in days before the due date (0 means the due date)");
  const settings = normalizeSettings(input);
  db.prepare(`UPDATE customer_collection_reminder_settings SET pre_due_days_json=?,first_overdue_days=?,overdue_repeat_days=?,undated_repeat_days=?,time_zone=?,updated_at=CURRENT_TIMESTAMP WHERE singleton_id=1`)
    .run(JSON.stringify(settings.pre_due_days), settings.first_overdue_days, settings.overdue_repeat_days, settings.undated_repeat_days, settings.time_zone);
  return settings;
}

export function syncCollectionReminderState(db: Database.Database, obligations: CollectionObligation[], today: string) {
  const settings = getCollectionReminderSettings(db);
  const currentKeys = new Set(obligations.map((row) => row.obligation_key));
  const byKey = new Map(obligations.map((row) => [row.obligation_key, row]));
  const insertEvent = db.prepare(`INSERT OR IGNORE INTO customer_collection_reminder_events(reminder_identification,event_type,event_date,detail,idempotency_key) VALUES (?,?,?,?,?)`);
  const upsert = db.prepare(`INSERT INTO customer_collection_reminders(obligation_key,source_type,source_identification,rental_identification,reminder_type,status,due_date,next_follow_up_date,last_observed_remaining_cents)
    VALUES (?,?,?,?,?,'active',?,?,?) ON CONFLICT(obligation_key) DO UPDATE SET source_type=excluded.source_type,source_identification=excluded.source_identification,
      rental_identification=excluded.rental_identification,reminder_type=excluded.reminder_type,due_date=excluded.due_date,last_observed_remaining_cents=excluded.last_observed_remaining_cents,
      next_follow_up_date=CASE WHEN customer_collection_reminders.follow_up_mode='automatic' THEN excluded.next_follow_up_date ELSE customer_collection_reminders.next_follow_up_date END,
      status='active',resolved_at=NULL,updated_at=CURRENT_TIMESTAMP`);
  const save = db.transaction(() => {
    for (const obligation of obligations) {
      const previous = db.prepare("SELECT * FROM customer_collection_reminders WHERE obligation_key=?").get(obligation.obligation_key) as any;
      let nextDate = nextAutomaticReminderDate(obligation.due_date, today, settings);
      if (previous && (previous.follow_up_mode === "automatic" || previous.follow_up_mode === "contacted")) {
        if (!obligation.due_date) nextDate = advanceRepeatDate(previous.next_follow_up_date, today, settings.undated_repeat_days);
        else if (obligation.due_date < today) {
          const firstOverdue = addDays(obligation.due_date, settings.first_overdue_days);
          const anchor = previous.next_follow_up_date < firstOverdue ? firstOverdue : previous.next_follow_up_date;
          nextDate = advanceRepeatDate(anchor, today, settings.overdue_repeat_days);
        } else if (previous.next_follow_up_date < today) {
          const scheduled = settings.pre_due_days.map((days) => addDays(obligation.due_date!, -days)).filter((date) => date >= today && date > previous.next_follow_up_date).sort();
          nextDate = scheduled[0] || today;
        }
      } else if (previous?.follow_up_mode === "custom" || previous?.follow_up_mode === "snoozed") nextDate = previous.next_follow_up_date;
      upsert.run(obligation.obligation_key, obligation.source_type, obligation.source_identification, obligation.rental_identification,
        obligation.reminder_type, obligation.due_date, nextDate, Math.max(0, obligation.remaining_amount_cents));
      const current = db.prepare("SELECT identification,status FROM customer_collection_reminders WHERE obligation_key=?").get(obligation.obligation_key) as any;
      if (!previous) insertEvent.run(current.identification, "created", today, "Reminder created from an outstanding source record", `reminder-created:${obligation.obligation_key}`);
      else if (previous.status === "resolved") insertEvent.run(current.identification, "reopened", today, "The canonical source balance became outstanding again", `reminder-reopened:${current.identification}:${today}`);
    }
    const active = db.prepare("SELECT identification,obligation_key FROM customer_collection_reminders WHERE status='active'").all() as any[];
    for (const row of active) if (!currentKeys.has(row.obligation_key)) {
      db.prepare("UPDATE customer_collection_reminders SET status='resolved',resolved_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE identification=? AND status='active'").run(row.identification);
      insertEvent.run(row.identification, "resolved", today, "Canonical source balance is no longer outstanding", `reminder-resolved:${row.identification}`);
    }
  });
  save();
  return listCollectionReminders(db, obligations);
}

export function listCollectionReminders(db: Database.Database, obligations: CollectionObligation[]) {
  const byKey = new Map(obligations.map((row) => [row.obligation_key, row]));
  const reminders = (db.prepare("SELECT * FROM customer_collection_reminders ORDER BY status='active' DESC,next_follow_up_date,identification").all() as any[])
    .map((state) => ({ ...state, obligation: byKey.get(state.obligation_key) || null,
      events: db.prepare("SELECT identification,event_type,event_date,detail,created_at FROM customer_collection_reminder_events WHERE reminder_identification=? ORDER BY identification").all(state.identification) }));
  return { settings: getCollectionReminderSettings(db), reminders };
}

export function applyCollectionReminderAction(db: Database.Database, reminderId: number, input: any, today: string) {
  const state = db.prepare("SELECT * FROM customer_collection_reminders WHERE identification=? AND status='active'").get(reminderId) as any;
  if (!state) throw new Error("Active collection reminder was not found");
  const action = String(input?.action || ""), key = String(input?.idempotency_key || "").trim();
  if (!key || key.length > 120) throw new Error("A reminder action key is required");
  if (db.prepare("SELECT 1 FROM customer_collection_reminder_events WHERE idempotency_key=?").get(key)) return { replayed: true };
  const detail = String(input?.detail || "").trim().slice(0, 1000);
  if (action === "contacted") {
    const settings = getCollectionReminderSettings(db);
    const repeatDays = state.reminder_type === "collection" && !state.due_date ? settings.undated_repeat_days : settings.overdue_repeat_days;
    db.prepare("UPDATE customer_collection_reminders SET last_contacted_date=?,next_follow_up_date=?,follow_up_mode='contacted',snoozed_until=NULL,updated_at=CURRENT_TIMESTAMP WHERE identification=?")
      .run(today, addDays(today, repeatDays), reminderId);
    db.prepare("INSERT INTO customer_collection_reminder_events(reminder_identification,event_type,event_date,detail,idempotency_key) VALUES (?,'contacted',?,?,?)").run(reminderId,today,detail,key);
  } else if (action === "snooze" || action === "set_follow_up") {
    const date = String(input?.date || "");
    if (!isValidIsoDate(date) || date < today || date > addDays(today, 365)) throw new Error("Choose a follow-up date from today through the next year");
    const type = action === "snooze" ? "snoozed" : "follow_up_changed";
    db.prepare("UPDATE customer_collection_reminders SET next_follow_up_date=?,follow_up_mode=?,snoozed_until=?,updated_at=CURRENT_TIMESTAMP WHERE identification=?")
      .run(date, action === "snooze" ? "snoozed" : "custom", action === "snooze" ? date : null, reminderId);
    db.prepare("INSERT INTO customer_collection_reminder_events(reminder_identification,event_type,event_date,detail,idempotency_key) VALUES (?,?,?,?,?)").run(reminderId,type,today,detail ? `${date} · ${detail}` : date,key);
  } else if (action === "note") {
    if (!detail) throw new Error("Enter a collection note");
    db.prepare("INSERT INTO customer_collection_reminder_events(reminder_identification,event_type,event_date,detail,idempotency_key) VALUES (?,'note_added',?,?,?)").run(reminderId,today,detail,key);
  } else throw new Error("Choose a supported reminder action");
  return { replayed: false, reminder: db.prepare("SELECT * FROM customer_collection_reminders WHERE identification=?").get(reminderId) };
}
