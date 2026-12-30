import assert from "node:assert/strict";
import test from "node:test";
import Database from "better-sqlite3";
import { applyCollectionReminderAction, getCollectionReminderSettings, installCollectionReminderSchema, nextAutomaticReminderDate, syncCollectionReminderState, updateCollectionReminderSettings } from "../server/collectionReminders";

function setup(){const db=new Database(":memory:");db.exec("CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY,name TEXT NOT NULL)");installCollectionReminderSchema(db);return db;}
const obligation=(amount=54631)=>({obligation_key:"management-balance:synthetic",source_type:"management_balance" as const,source_identification:1,rental_identification:19,renter:"Synthetic renter",vehicle_identification:2,reason:"Confirmed outstanding balance",original_amount_cents:79631,paid_amount_cents:79631-amount,remaining_amount_cents:amount,due_date:null,last_payment_date:"2026-12-20",reminder_type:"collection" as const});

test("reminder schedule uses agreed due dates and keeps undated balances out of overdue status",()=>{
  const db=setup(),settings={...getCollectionReminderSettings(db),pre_due_days:[7,3,0],first_overdue_days:1,overdue_repeat_days:7,undated_repeat_days:7,time_zone:"America/Vancouver" as const};
  assert.equal(nextAutomaticReminderDate("2027-01-20","2027-01-13",settings),"2027-01-13");
  assert.equal(nextAutomaticReminderDate("2027-01-20","2027-01-14",settings),"2027-01-14","missed pre-due reminders surface immediately when the app is reopened");
  assert.equal(nextAutomaticReminderDate("2027-01-20","2027-01-18",settings),"2027-01-18");
  assert.equal(nextAutomaticReminderDate("2027-01-20","2027-01-21",settings),"2027-01-21");
  assert.equal(nextAutomaticReminderDate("2027-01-20","2027-01-22",settings),"2027-01-21","missed reminder remains due until acknowledged");
  assert.equal(nextAutomaticReminderDate("2027-01-20","2027-01-28",settings),"2027-01-28","weekly repeat remains exact across month boundaries");
  assert.equal(nextAutomaticReminderDate(null,"2027-01-21",settings),"2027-01-21");
  db.close();
});

test("sync is idempotent, tracks partial balance changes, and resolves then reopens without ledger writes",()=>{
  const db=setup(),first=syncCollectionReminderState(db,[obligation()],"2027-01-01");
  assert.equal(first.reminders.length,1);assert.equal(first.reminders[0].last_observed_remaining_cents,54631);
  syncCollectionReminderState(db,[obligation()],"2027-01-01");assert.equal((db.prepare("SELECT COUNT(*) n FROM customer_collection_reminder_events WHERE event_type='created'").get() as any).n,1);
  syncCollectionReminderState(db,[obligation(25000)],"2027-01-02");assert.equal((db.prepare("SELECT last_observed_remaining_cents FROM customer_collection_reminders").get() as any).last_observed_remaining_cents,25000);
  syncCollectionReminderState(db,[],"2027-01-03");assert.equal((db.prepare("SELECT status FROM customer_collection_reminders").get() as any).status,"resolved");
  const reopened=syncCollectionReminderState(db,[obligation(10000)],"2027-01-04");assert.equal(reopened.reminders[0].status,"active");
  assert.equal((db.prepare("SELECT COUNT(*) n FROM customer_collection_reminder_events WHERE event_type='reopened'").get() as any).n,1);
  assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='journal_entries'").get(),undefined);
  db.close();
});

test("contact, snooze, custom follow-up, notes, and settings persist with replay protection",()=>{
  const db=setup();syncCollectionReminderState(db,[obligation()],"2027-02-01");const id=(db.prepare("SELECT identification FROM customer_collection_reminders").get() as any).identification;
  const contacted=applyCollectionReminderAction(db,id,{action:"contacted",idempotency_key:"contact-1"},"2027-02-01");assert.equal(contacted.replayed,false);
  assert.equal((db.prepare("SELECT next_follow_up_date FROM customer_collection_reminders WHERE identification=?").get(id) as any).next_follow_up_date,"2027-02-08");
  assert.equal(applyCollectionReminderAction(db,id,{action:"contacted",idempotency_key:"contact-1"},"2027-02-01").replayed,true);
  applyCollectionReminderAction(db,id,{action:"snooze",date:"2027-02-12",idempotency_key:"snooze-1"},"2027-02-01");
  applyCollectionReminderAction(db,id,{action:"note",detail:"Synthetic note",idempotency_key:"note-1"},"2027-02-01");
  assert.equal(updateCollectionReminderSettings(db,{pre_due_days:[14,7,3,0],first_overdue_days:2,overdue_repeat_days:5,undated_repeat_days:10}).undated_repeat_days,10);
  assert.deepEqual(getCollectionReminderSettings(db).pre_due_days,[14,7,3,0]);
  assert.equal((db.prepare("SELECT COUNT(*) n FROM customer_collection_reminder_events").get() as any).n,4);db.close();
});

test("automatic schedules refresh after settings change while contacted schedules remain user-controlled",()=>{
  const db=setup(),dated={...obligation(),obligation_key:"installment:synthetic",due_date:"2027-03-20"};
  syncCollectionReminderState(db,[dated],"2027-03-13");const id=(db.prepare("SELECT identification FROM customer_collection_reminders").get() as any).identification;
  assert.equal((db.prepare("SELECT next_follow_up_date FROM customer_collection_reminders").get() as any).next_follow_up_date,"2027-03-13");
  updateCollectionReminderSettings(db,{pre_due_days:[3,0],first_overdue_days:2,overdue_repeat_days:5,undated_repeat_days:9});
  syncCollectionReminderState(db,[dated],"2027-03-13");assert.equal((db.prepare("SELECT next_follow_up_date FROM customer_collection_reminders").get() as any).next_follow_up_date,"2027-03-17");
  applyCollectionReminderAction(db,id,{action:"contacted",idempotency_key:"contact-schedule"},"2027-03-13");
  syncCollectionReminderState(db,[dated],"2027-03-14");assert.equal((db.prepare("SELECT next_follow_up_date FROM customer_collection_reminders").get() as any).next_follow_up_date,"2027-03-18");
  db.close();
});

test("undated reminders follow the configured weekly cadence while the balance remains visible",()=>{
  const db=setup(),item=obligation();syncCollectionReminderState(db,[item],"2027-04-01");
  assert.equal((db.prepare("SELECT next_follow_up_date FROM customer_collection_reminders").get() as any).next_follow_up_date,"2027-04-01");
  syncCollectionReminderState(db,[item],"2027-04-02");assert.equal((db.prepare("SELECT next_follow_up_date FROM customer_collection_reminders").get() as any).next_follow_up_date,"2027-04-01","missed reminders remain due while the interval runs");
  syncCollectionReminderState(db,[item],"2027-04-08");assert.equal((db.prepare("SELECT next_follow_up_date FROM customer_collection_reminders").get() as any).next_follow_up_date,"2027-04-08");
  syncCollectionReminderState(db,[item],"2027-04-09");assert.equal((db.prepare("SELECT next_follow_up_date FROM customer_collection_reminders").get() as any).next_follow_up_date,"2027-04-08");
  syncCollectionReminderState(db,[item],"2027-04-15");assert.equal((db.prepare("SELECT next_follow_up_date FROM customer_collection_reminders").get() as any).next_follow_up_date,"2027-04-15");
  db.close();
});
