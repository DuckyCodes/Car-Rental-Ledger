import assert from "node:assert/strict";
import test from "node:test";
import Database from "better-sqlite3";
import { normalizeSqlitePayload, prepareSqliteUpdate } from "../server/sqlitePayload";
import { isValidIsoDate } from "../server/dateValidation";

test("ISO date validation rejects normalized impossible dates and accepts leap days", () => {
  assert.equal(isValidIsoDate("2026-02-31"), false);
  assert.equal(isValidIsoDate("2026-04-31"), false);
  assert.equal(isValidIsoDate("2024-02-29"), true);
  assert.equal(isValidIsoDate("2025-02-29"), false);
});
import { ensureRecurringExpenseColumns, insertExpenseBackupRow } from "../server/expenseDatabase";
import { numericInputText } from "../src/components/NumericInput";

test("numeric fields keep editable text, clear zero, and preserve saved values", () => {
  assert.equal(numericInputText(0), "");
  assert.equal(numericInputText("0"), "");
  assert.equal(numericInputText(1800), "1800");
  assert.equal(numericInputText("1500"), "1500");
  assert.equal(numericInputText("0.50"), "0.50");
  assert.equal(numericInputText(""), "");
  assert.equal(numericInputText(null), "");
});

test("SQLite payloads coerce valid scalar rental values and preserve nullable fields", () => {
  const db=new Database(":memory:");
  db.exec("CREATE TABLE rentals(identification INTEGER PRIMARY KEY, vehicle_identification INTEGER NOT NULL, renter TEXT NOT NULL, rental_type TEXT NOT NULL, monthly_rate REAL NOT NULL, entity_identification INTEGER, notes TEXT NOT NULL DEFAULT '')");
  const schema=db.prepare("PRAGMA table_info(rentals)").all() as any[];
  const input=normalizeSqlitePayload("rentals",{vehicle_identification:"4",renter:"Renter",rental_type:"monthly",monthly_rate:"1800.50",entity_identification:null,notes:""},schema,"POST /api/rentals",()=>{});
  const result=db.prepare("INSERT INTO rentals(vehicle_identification,renter,rental_type,monthly_rate,entity_identification,notes) VALUES (@vehicle_identification,@renter,@rental_type,@monthly_rate,@entity_identification,@notes)").run(input);
  assert.equal((db.prepare("SELECT monthly_rate FROM rentals WHERE identification=?").get(result.lastInsertRowid) as any).monthly_rate,1800.5);
  const update=normalizeSqlitePayload("rentals",{monthly_rate:"1500",entity_identification:null},schema,"PUT /api/rentals/1",()=>{});
  db.prepare("UPDATE rentals SET monthly_rate=@monthly_rate,entity_identification=@entity_identification WHERE identification=1").run(update);
  assert.deepEqual(db.prepare("SELECT monthly_rate,entity_identification FROM rentals WHERE identification=1").get(),{monthly_rate:1500,entity_identification:null});
  db.close();
});

test("monthly and short-term rental payloads bind; object and array fields fail before SQLite", () => {
  const schema=[{name:"rental_type",type:"TEXT",notnull:1},{name:"monthly_rate",type:"REAL",notnull:1},{name:"daily_rate",type:"REAL",notnull:1},{name:"notes",type:"TEXT",notnull:1}];
  for(const payload of [{rental_type:"monthly",monthly_rate:"1800",daily_rate:"0",notes:""},{rental_type:"short_term",monthly_rate:"0",daily_rate:"85.50",notes:""}])
    assert.doesNotThrow(()=>normalizeSqlitePayload("rentals",payload,schema,"POST /api/rentals",()=>{}));
  for(const invalid of [{notes:{unexpected:true}},{notes:["unexpected"]},{monthly_rate:"NaN"},{monthly_rate:"Infinity"}])
    assert.throws(()=>normalizeSqlitePayload("rentals",invalid,schema,"POST /api/rentals",()=>{}),/field/);
  const diagnostics:any[]=[];
  assert.throws(()=>normalizeSqlitePayload("rentals",{notes:["private"]},schema,"POST /api/rentals",row=>diagnostics.push(row)),/field "notes"/);
  assert.deepEqual(diagnostics[0],{event:"sqlite_payload_rejected",table:"rentals",endpoint:"POST /api/rentals",field:"notes",valueType:"array",isNull:false,isArray:true,isObject:true});
});

test("backup JSON round trips scalar database records without changing their types", () => {
  const row={identification:3,rental_type:"monthly",monthly_rate:1800.5,entity_identification:null};
  const restored=JSON.parse(JSON.stringify({version:2,tables:{rentals:[row]}}));
  assert.deepEqual(restored.tables.rentals[0],row);
});

test("expense recurring dates accept ISO dates and nullable clearing; integer booleans bind as 0/1", () => {
  const db = new Database(":memory:");
  db.exec("CREATE TABLE expenses(identification INTEGER PRIMARY KEY, recurring_start_date TEXT, recurring_end_date TEXT, recurring_monthly INTEGER NOT NULL DEFAULT 0)");
  const schema = db.prepare("PRAGMA table_info(expenses)").all() as any[];
  const valid = normalizeSqlitePayload("expenses", {
    recurring_start_date: "2026-01-01", recurring_end_date: "2026-02-28", recurring_monthly: true,
  }, schema, "POST /api/expenses", () => {});
  db.prepare("INSERT INTO expenses(recurring_start_date,recurring_end_date,recurring_monthly) VALUES (@recurring_start_date,@recurring_end_date,@recurring_monthly)").run(valid);
  assert.deepEqual(db.prepare("SELECT recurring_start_date,recurring_end_date,recurring_monthly FROM expenses").get(), {
    recurring_start_date: "2026-01-01", recurring_end_date: "2026-02-28", recurring_monthly: 1,
  });
  const cleared = normalizeSqlitePayload("expenses", {
    recurring_start_date: null, recurring_end_date: null, recurring_monthly: false,
  }, schema, "PUT /api/expenses/1", () => {});
  db.prepare("UPDATE expenses SET recurring_start_date=@recurring_start_date,recurring_end_date=@recurring_end_date,recurring_monthly=@recurring_monthly WHERE identification=1").run(cleared);
  assert.deepEqual(db.prepare("SELECT recurring_start_date,recurring_end_date,recurring_monthly FROM expenses").get(), {
    recurring_start_date: null, recurring_end_date: null, recurring_monthly: 0,
  });
  db.close();
});

test("recurring date startup migration upgrades legacy schema and restore preserves new and old backups",()=>{
  const db=new Database(":memory:");
  db.exec(`CREATE TABLE expenses(identification INTEGER PRIMARY KEY,date TEXT NOT NULL,category TEXT NOT NULL,amount REAL NOT NULL,treatment TEXT NOT NULL,recurring_monthly INTEGER NOT NULL DEFAULT 0);
    INSERT INTO expenses(identification,date,category,amount,treatment,recurring_monthly) VALUES (5,'2026-01-01','Insurance — fixed',100,'operating',1);`);
  const first=ensureRecurringExpenseColumns(db);
  const second=ensureRecurringExpenseColumns(db);
  assert.ok(first.some((column)=>column.name==='recurring_start_date'));
  assert.ok(second.some((column)=>column.name==='recurring_end_date'));
  assert.equal(first.find((column)=>column.name==='recurring_start_date')?.notnull,0);
  const schema=db.prepare("PRAGMA table_info(expenses)").all() as any[];
  const existing=prepareSqliteUpdate("expenses",5,{identification:5,recurring_start_date:null,recurring_end_date:null},schema,"PUT /api/expenses/5");
  db.prepare(`UPDATE expenses SET ${existing.columns.map((column)=>`${column}=@${column}`).join(",")} WHERE identification=@identification`).run({...existing.body,identification:existing.identification});
  db.prepare("INSERT INTO expenses(identification,date,category,amount,treatment,recurring_monthly,recurring_start_date,recurring_end_date) VALUES (6,'2026-01-01','Insurance — fixed',100,'operating',1,?,?)").run("2026-01-01","2026-03-31");
  assert.deepEqual(db.prepare("SELECT recurring_start_date,recurring_end_date FROM expenses WHERE identification=5").get(),{recurring_start_date:null,recurring_end_date:null});
  assert.deepEqual(db.prepare("SELECT recurring_start_date,recurring_end_date FROM expenses WHERE identification=6").get(),{recurring_start_date:"2026-01-01",recurring_end_date:"2026-03-31"});

  insertExpenseBackupRow(db,{identification:7,date:"2026-02-01",category:"Insurance — fixed",amount:120,treatment:"operating",recurring_monthly:1,recurring_start_date:"2026-02-01",recurring_end_date:"2026-04-30"});
  insertExpenseBackupRow(db,{identification:8,date:"2026-02-01",category:"Insurance — fixed",amount:80,treatment:"operating",recurring_monthly:1});
  assert.deepEqual(db.prepare("SELECT recurring_start_date,recurring_end_date FROM expenses WHERE identification=7").get(),{recurring_start_date:"2026-02-01",recurring_end_date:"2026-04-30"});
  assert.deepEqual(db.prepare("SELECT recurring_start_date,recurring_end_date FROM expenses WHERE identification=8").get(),{recurring_start_date:null,recurring_end_date:null});
  db.close();
});

test("expense updates strip matching body IDs, reject mismatches, and retain payment and journal rows", () => {
  const db=new Database(":memory:");
  db.exec("CREATE TABLE expenses(identification INTEGER PRIMARY KEY,amount REAL NOT NULL,category TEXT NOT NULL,treatment TEXT NOT NULL); CREATE TABLE expense_payments(identification INTEGER PRIMARY KEY,expense_identification INTEGER,amount_cents INTEGER); CREATE TABLE journal_entries(identification INTEGER PRIMARY KEY,source_identification INTEGER,entry_date TEXT); INSERT INTO expenses VALUES(7,100,'Insurance — fixed','operating'); INSERT INTO expense_payments VALUES(1,7,10000); INSERT INTO journal_entries VALUES(1,7,'2026-12-03')");
  const schema=db.prepare("PRAGMA table_info(expenses)").all() as any[];
  const prepared=prepareSqliteUpdate("expenses","7",{identification:7,amount:"125",category:"Insurance — fixed",treatment:"operating"},schema,"PUT /api/expenses/7");
  assert.equal(prepared.identification,7);
  assert.equal(prepared.columns.includes("identification"),false);
  db.prepare(`UPDATE expenses SET ${prepared.columns.map(c=>`${c}=@${c}`).join(",")} WHERE identification=@identification`).run({...prepared.body,identification:prepared.identification});
  assert.equal((db.prepare("SELECT amount FROM expenses WHERE identification=7").get() as any).amount,125);
  assert.throws(()=>prepareSqliteUpdate("expenses","7",{identification:8,amount:"130"},schema,"PUT /api/expenses/7"),/must match the URL/);
  assert.throws(()=>prepareSqliteUpdate("expenses","1.5",{amount:"130"},schema,"PUT /api/expenses/1.5"),/positive safe integer/);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM expense_payments WHERE expense_identification=7").get() as any).n,1);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM journal_entries WHERE source_identification=7").get() as any).n,1);
  db.close();
});

test("expense PUT drops system timestamps while saving recurring dates enabled or disabled",()=>{
  const db=new Database(":memory:");
  db.exec(`CREATE TABLE expenses(identification INTEGER PRIMARY KEY,recurring_monthly INTEGER NOT NULL DEFAULT 0,recurring_start_date TEXT,recurring_end_date TEXT,created_at TEXT NOT NULL,updated_at TEXT,deleted_at TEXT);
    INSERT INTO expenses(identification,recurring_monthly,created_at) VALUES (4,0,'2025-07-01 10:11:12');`);
  const schema=db.prepare("PRAGMA table_info(expenses)").all() as any[];
  const apply=(payload:Record<string,unknown>)=>{
    const prepared=prepareSqliteUpdate("expenses",4,payload,schema,"PUT /api/expenses/4");
    assert.ok(!prepared.columns.some((column)=>["identification","created_at","updated_at","deleted_at"].includes(column)));
    db.prepare(`UPDATE expenses SET ${prepared.columns.map((column)=>`${column}=@${column}`).join(",")} WHERE identification=@identification`).run({...prepared.body,identification:prepared.identification});
  };
  apply({identification:4,created_at:"2026-12-03 00:00:00",updated_at:"2026-12-03 00:00:00",deleted_at:null,recurring_monthly:true,recurring_start_date:"2026-01-01",recurring_end_date:"2026-12-31"});
  assert.deepEqual(db.prepare("SELECT recurring_monthly,recurring_start_date,recurring_end_date,created_at FROM expenses WHERE identification=4").get(),{recurring_monthly:1,recurring_start_date:"2026-01-01",recurring_end_date:"2026-12-31",created_at:"2025-07-01 10:11:12"});
  apply({identification:4,created_at:"2026-12-04 00:00:00",recurring_monthly:false,recurring_start_date:null,recurring_end_date:null});
  assert.deepEqual(db.prepare("SELECT recurring_monthly,recurring_start_date,recurring_end_date,created_at FROM expenses WHERE identification=4").get(),{recurring_monthly:0,recurring_start_date:null,recurring_end_date:null,created_at:"2025-07-01 10:11:12"});
  db.close();
});
