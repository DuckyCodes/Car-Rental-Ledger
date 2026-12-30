import express from 'express';
import cors from 'cors';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { appendRentalSwitchContractAdjustment, adjustRentalContract, allocateRentalCollectionPlanPayment, buildRentalAssignmentReconciliationPreview, ensureRentalBaseContractTerm, getLedgerAccountBalanceCents, installAccountingSchema, listRentalCollectionPlans, postExpenseAccrual, postJournal, postRentalAssignmentExpenseReclassification, postRentalAssignmentRevenueReclassification, postRentalRecognitionThrough, recordExpensePayment, recordRentalPayment, recordConfirmedUnreconciledRentalPayment, resolveConfirmedRentalPaymentReconciliation, saveRentalCollectionPlan, summarizeUnreconciledRentalConfirmations, recordInsuranceReimbursement, voidInsuranceReimbursement, reverseActiveSourceJournals, postConfirmedRentalReceiptToClearing, recordClearedRentalPayment } from './accounting';
import { installInsuranceSchema, insuranceBackupTables } from './insuranceSchema';
import { installCustomerReimbursementSchema, customerReimbursementBackupTables, recordCustomerReimbursementReceipt, voidCustomerReimbursementReceipt } from './customerReimbursements';
import { allocateCentsByWeights, installmentStatus, planInstallmentAllocations } from '../src/rentalReceivables';
import { calculateInsurancePassThroughCents, calculateMileageLedger } from '../src/rentalModels';
import { normalizeSqlitePayload, prepareSqliteUpdate } from './sqlitePayload';
import { ensureRecurringExpenseColumns, insertExpenseBackupRow } from './expenseDatabase';
import { expenseTreatmentIsConsistent, suggestTreatmentForExpenseCategory, validateRecurringExpenseDates } from '../src/financialCalculations';
import { isValidIsoDate } from './dateValidation';
import { validateRentalAssignmentAvailability } from './vehicleAssignmentValidation';
import { validateAvailabilityBlockConflicts, validateAvailabilityBlock, validateRentalAssignmentsAgainstAvailabilityBlocks } from './fleetAvailabilityValidation';
import { validateVehicleAssignments } from '../src/rentalAssignments';
import { calculateRentalSwitchPrice, rentalSwitchPricingModes, type RentalSwitchPricing } from '../src/rentalSwitch';
import { MAX_BACKUP_BYTES, MAX_RECEIPT_BYTES, parseBackupJson, validateBackupReceipts } from './backupValidation';
import { dateInTimeZone } from '../src/businessDate';
import { normalizeVehicleVin } from '../src/vehicleVin';
import { installVehicleFinancingSchema, registerVehicleFinancingApi } from './vehicleFinancingApi';
import { normalizeBankHolidayDates } from '../src/vehicleFinancingRules';
import { applyCollectionReminderAction, getCollectionReminderSettings, installCollectionReminderSchema, listCollectionReminders, syncCollectionReminderState, updateCollectionReminderSettings, type CollectionObligation } from './collectionReminders';
import { confirmInsuranceReimbursementReceipt, confirmOwnerInsuranceReimbursementObligation, getInsuranceReimbursementCollection, listOwnerConfirmedInsuranceReimbursementCollections, matchInsuranceReimbursementReceipt, saveInsuranceReimbursementCollectionPlan, voidInsuranceReimbursementReceiptConfirmation } from './insuranceReimbursementCollections';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const businessToday = () => dateInTimeZone(new Date(), process.env.RENTAL_LEDGER_TIME_ZONE || 'America/Vancouver');
const dataDir = path.resolve(process.env.RENTAL_LEDGER_DATA_DIR||path.join(root,'data'));
const receiptDir = path.join(dataDir, 'receipts');
fs.mkdirSync(receiptDir, { recursive: true });
const databasePath=path.resolve(process.env.RENTAL_LEDGER_DB_PATH||path.join(dataDir,'rental-ledger.sqlite'));
fs.mkdirSync(path.dirname(databasePath),{recursive:true});
const db = new Database(databasePath);
console.info(JSON.stringify({event:'sqlite_database_open'}));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.exec(`
CREATE TABLE IF NOT EXISTS cars (identification INTEGER PRIMARY KEY, name TEXT NOT NULL, make_model TEXT DEFAULT '', year INTEGER, purchase_date TEXT, purchase_price REAL DEFAULT 0, current_value REAL DEFAULT 0, odometer_km REAL DEFAULT 0, depreciation_per_km REAL DEFAULT 0.15, notes TEXT DEFAULT '', created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS rentals (identification INTEGER PRIMARY KEY, vehicle_identification INTEGER NOT NULL REFERENCES cars(identification) ON DELETE CASCADE, renter TEXT DEFAULT '', start_date TEXT NOT NULL, end_date TEXT NOT NULL, start_km REAL DEFAULT 0, end_km REAL DEFAULT 0, daily_rate REAL DEFAULT 0, extra_km_rate REAL DEFAULT 0, included_km_per_day REAL DEFAULT 0, extra_km_revenue REAL DEFAULT 0, other_revenue REAL DEFAULT 0, late_fee REAL NOT NULL DEFAULT 0, add_on_fee REAL NOT NULL DEFAULT 0, notes TEXT DEFAULT '', created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS expenses (identification INTEGER PRIMARY KEY, vehicle_identification INTEGER REFERENCES cars(identification) ON DELETE SET NULL, rental_identification INTEGER REFERENCES rentals(identification) ON DELETE SET NULL, date TEXT NOT NULL, category TEXT NOT NULL, description TEXT DEFAULT '', amount REAL NOT NULL DEFAULT 0, treatment TEXT NOT NULL DEFAULT 'operating', receipt_path TEXT DEFAULT '', notes TEXT DEFAULT '', created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS valuations (identification INTEGER PRIMARY KEY, vehicle_identification INTEGER NOT NULL REFERENCES cars(identification) ON DELETE CASCADE, date TEXT NOT NULL, odometer_km REAL DEFAULT 0, market_value REAL NOT NULL DEFAULT 0, notes TEXT DEFAULT '', created_at TEXT DEFAULT CURRENT_TIMESTAMP);
`);
db.exec(`CREATE TABLE IF NOT EXISTS fleet_availability_blocks (
  identification INTEGER PRIMARY KEY,
  vehicle_identification INTEGER NOT NULL REFERENCES cars(identification) ON DELETE RESTRICT,
  block_type TEXT NOT NULL CHECK(block_type IN ('maintenance','cleaning','personal_use','other')),
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','cancelled')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);`);
const rentalColumns = db.prepare('PRAGMA table_info(rentals)').all() as {name:string}[];
if (!rentalColumns.some(column => column.name === 'manually_entered_total_kilometres')) db.exec('ALTER TABLE rentals ADD COLUMN manually_entered_total_kilometres REAL NOT NULL DEFAULT 0');
if (!rentalColumns.some(column => column.name === 'commercial_insurance_used')) db.exec('ALTER TABLE rentals ADD COLUMN commercial_insurance_used INTEGER NOT NULL DEFAULT 0');
 for (const [name, definition] of [['booking_source',"TEXT NOT NULL DEFAULT 'Direct'"],['direct_total_income','REAL NOT NULL DEFAULT 0'],['turo_gross_income','REAL NOT NULL DEFAULT 0'],['turo_discount','REAL NOT NULL DEFAULT 0'],['turo_fee','REAL NOT NULL DEFAULT 0'],['turo_provincial_sales_tax','REAL NOT NULL DEFAULT 0'],['turo_goods_services_tax','REAL NOT NULL DEFAULT 0'],['on_trip_charging_fee','REAL NOT NULL DEFAULT 0'],['post_trip_charging_fee','REAL NOT NULL DEFAULT 0'],['ticket_fee','REAL NOT NULL DEFAULT 0'],['late_fee','REAL NOT NULL DEFAULT 0'],['add_on_fee','REAL NOT NULL DEFAULT 0'],['other_platform_fee','REAL NOT NULL DEFAULT 0'],['damage_fee','REAL NOT NULL DEFAULT 0'],['admin_fee','REAL NOT NULL DEFAULT 0'],['cleaning_fee','REAL NOT NULL DEFAULT 0'],['deposit_collected','REAL NOT NULL DEFAULT 0'],['deposit_returned','REAL NOT NULL DEFAULT 0']] as const) {
  if (!rentalColumns.some(column => column.name === name)) db.exec(`ALTER TABLE rentals ADD COLUMN ${name} ${definition}`);
}
if (!(db.prepare('PRAGMA table_info(rentals)').all() as {name:string}[]).some(column => column.name === 'drop_off_fee')) db.exec('ALTER TABLE rentals ADD COLUMN drop_off_fee REAL NOT NULL DEFAULT 0');
for (const [name, definition] of [['rental_type',"TEXT NOT NULL DEFAULT 'short_term' CHECK(rental_type IN ('monthly','short_term'))"],['weekly_rate','REAL NOT NULL DEFAULT 0'],['monthly_rate','REAL NOT NULL DEFAULT 0'],['included_km_per_month','REAL NOT NULL DEFAULT 0'],['carry_forward_policy',"TEXT NOT NULL DEFAULT 'none' CHECK(carry_forward_policy IN ('none','unlimited','capped'))"],['carry_forward_cap_km','REAL NOT NULL DEFAULT 0'],['excess_km_rate','REAL NOT NULL DEFAULT 0'],['billing_frequency',"TEXT NOT NULL DEFAULT 'monthly' CHECK(billing_frequency IN ('monthly','weekly','one_time'))"],['billing_due_day','INTEGER NOT NULL DEFAULT 1'],['insurance_responsibility',"TEXT NOT NULL DEFAULT 'owner' CHECK(insurance_responsibility IN ('owner','renter','shared'))"],['start_time',"TEXT NOT NULL DEFAULT ''"],['end_time',"TEXT NOT NULL DEFAULT ''"],['weekly_discount_percent','REAL NOT NULL DEFAULT 0'],['use_weekly_package','INTEGER NOT NULL DEFAULT 0'],['early_termination_date','TEXT'],['availability_override_reason',"TEXT NOT NULL DEFAULT ''"]] as const) {
  if (!(db.prepare('PRAGMA table_info(rentals)').all() as {name:string}[]).some(column => column.name === name)) db.exec(`ALTER TABLE rentals ADD COLUMN ${name} ${definition}`);
}
for(const [name,definition] of [['insurance_arrangement',"TEXT NOT NULL DEFAULT 'included' CHECK(insurance_arrangement IN ('included','fixed_contribution','actual_cost_pass_through'))"],['insurance_included_in_rent','INTEGER NOT NULL DEFAULT 1'],['insurance_fixed_monthly_contribution_cents','INTEGER NOT NULL DEFAULT 0'],['insurance_actual_cost_passthrough','INTEGER NOT NULL DEFAULT 0'],['insurance_terms',"TEXT NOT NULL DEFAULT ''"],['fsd_monthly_charge_cents','INTEGER NOT NULL DEFAULT 0'],['premium_connectivity_monthly_charge_cents','INTEGER NOT NULL DEFAULT 0'],['other_recurring_monthly_charge_cents','INTEGER NOT NULL DEFAULT 0']] as const){if(!(db.prepare('PRAGMA table_info(rentals)').all() as {name:string}[]).some(column=>column.name===name))db.exec(`ALTER TABLE rentals ADD COLUMN ${name} ${definition}`);}
if (!(db.prepare('PRAGMA table_info(rentals)').all() as {name:string}[]).some(column => column.name === 'vehicle_assignments_json')) db.exec("ALTER TABLE rentals ADD COLUMN vehicle_assignments_json TEXT NOT NULL DEFAULT '[]'");
db.exec(`CREATE TABLE IF NOT EXISTS monthly_contract_terms (
  identification INTEGER PRIMARY KEY, rental_identification INTEGER NOT NULL REFERENCES rentals(identification) ON DELETE CASCADE,
  effective_date TEXT NOT NULL, contract_start TEXT NOT NULL, contract_end TEXT NOT NULL, monthly_rate_cents INTEGER NOT NULL,
  included_km_per_month REAL NOT NULL DEFAULT 0, carry_forward_policy TEXT NOT NULL DEFAULT 'none', carry_forward_cap_km REAL NOT NULL DEFAULT 0,
  excess_km_rate_cents INTEGER NOT NULL DEFAULT 0, billing_frequency TEXT NOT NULL DEFAULT 'monthly', insurance_responsibility TEXT NOT NULL DEFAULT 'owner', reason TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS rental_billing_schedule (
  identification INTEGER PRIMARY KEY, rental_identification INTEGER NOT NULL REFERENCES rentals(identification) ON DELETE CASCADE,
  service_start TEXT NOT NULL, service_end TEXT NOT NULL, due_date TEXT NOT NULL, amount_cents INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'scheduled' CHECK(status IN ('scheduled','invoiced','paid','void')), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(rental_identification,service_start,service_end));
CREATE TABLE IF NOT EXISTS rental_mileage_ledger (
  identification INTEGER PRIMARY KEY, rental_identification INTEGER NOT NULL REFERENCES rentals(identification) ON DELETE CASCADE,
  period_start TEXT NOT NULL, period_end TEXT NOT NULL, reading_date TEXT NOT NULL, odometer_km REAL NOT NULL,
  actual_km REAL NOT NULL DEFAULT 0, available_km REAL NOT NULL DEFAULT 0, excess_km REAL NOT NULL DEFAULT 0,
  carry_forward_km REAL NOT NULL DEFAULT 0, excess_charge_cents INTEGER NOT NULL DEFAULT 0,
  adjustment_reason TEXT NOT NULL DEFAULT '', previous_payload TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(rental_identification,period_start,period_end));
CREATE TABLE IF NOT EXISTS rental_adjustments (
  identification INTEGER PRIMARY KEY, rental_identification INTEGER NOT NULL REFERENCES rentals(identification) ON DELETE CASCADE,
  effective_date TEXT NOT NULL, adjustment_type TEXT NOT NULL, amount_cents INTEGER NOT NULL DEFAULT 0,
  details TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS rental_installments (
  identification INTEGER PRIMARY KEY, rental_identification INTEGER NOT NULL REFERENCES rentals(identification) ON DELETE CASCADE,
  installment_number INTEGER NOT NULL, service_start TEXT NOT NULL, service_end TEXT NOT NULL, issue_date TEXT NOT NULL, due_date TEXT NOT NULL,
  original_amount_cents INTEGER NOT NULL CHECK(original_amount_cents>=0), status_override TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE(rental_identification,installment_number));
CREATE TABLE IF NOT EXISTS rental_installment_adjustments (
  identification INTEGER PRIMARY KEY, installment_identification INTEGER NOT NULL REFERENCES rental_installments(identification),
  effective_date TEXT NOT NULL, amount_cents INTEGER NOT NULL CHECK(amount_cents!=0), reason TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS rental_payment_allocations (
  identification INTEGER PRIMARY KEY, payment_identification INTEGER REFERENCES rental_payments(identification),
  installment_identification INTEGER NOT NULL REFERENCES rental_installments(identification), amount_cents INTEGER NOT NULL CHECK(amount_cents!=0),
  allocation_type TEXT NOT NULL DEFAULT 'payment' CHECK(allocation_type IN ('payment','refund','reversal','manual_adjustment')),
  reverses_allocation_identification INTEGER REFERENCES rental_payment_allocations(identification), reason TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS rental_contract_events (
  identification INTEGER PRIMARY KEY, rental_identification INTEGER NOT NULL REFERENCES rentals(identification) ON DELETE CASCADE,
  event_type TEXT NOT NULL, effective_date TEXT NOT NULL, previous_payload TEXT, new_payload TEXT, reason TEXT NOT NULL DEFAULT '',
  actor_name TEXT NOT NULL DEFAULT 'Local operator', actor_role TEXT NOT NULL DEFAULT 'administrator', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS rental_authorization_audit (
  identification INTEGER PRIMARY KEY, actor_name TEXT NOT NULL, actor_role TEXT NOT NULL, action TEXT NOT NULL,
  rental_identification INTEGER, previous_payload TEXT, new_payload TEXT, reason TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX IF NOT EXISTS rental_installments_due_idx ON rental_installments(due_date,status_override);
CREATE INDEX IF NOT EXISTS rental_allocations_installment_idx ON rental_payment_allocations(installment_identification);
CREATE INDEX IF NOT EXISTS rental_schedule_due_idx ON rental_billing_schedule(due_date,status);`);
for(const [name,definition] of [['insurance_arrangement',"TEXT NOT NULL DEFAULT 'included'"],['insurance_included_in_rent','INTEGER NOT NULL DEFAULT 1'],['insurance_fixed_monthly_contribution_cents','INTEGER NOT NULL DEFAULT 0'],['insurance_actual_cost_passthrough','INTEGER NOT NULL DEFAULT 0'],['insurance_terms',"TEXT NOT NULL DEFAULT ''"],['fsd_monthly_charge_cents','INTEGER NOT NULL DEFAULT 0'],['premium_connectivity_monthly_charge_cents','INTEGER NOT NULL DEFAULT 0'],['other_recurring_monthly_charge_cents','INTEGER NOT NULL DEFAULT 0']] as const){if(!(db.prepare('PRAGMA table_info(monthly_contract_terms)').all() as {name:string}[]).some(column=>column.name===name))db.exec(`ALTER TABLE monthly_contract_terms ADD COLUMN ${name} ${definition}`);}
db.exec(`INSERT OR IGNORE INTO rental_installments(rental_identification,installment_number,service_start,service_end,issue_date,due_date,original_amount_cents)
 SELECT s.rental_identification,(SELECT COUNT(*) FROM rental_billing_schedule p WHERE p.rental_identification=s.rental_identification AND (p.due_date<s.due_date OR (p.due_date=s.due_date AND p.identification<=s.identification))),s.service_start,s.service_end,s.service_start,s.due_date,s.amount_cents
 FROM rental_billing_schedule s`);
for (const [table,column,definition] of [['rental_adjustments','actor_name',"TEXT NOT NULL DEFAULT 'Local operator'"],['rental_adjustments','actor_role',"TEXT NOT NULL DEFAULT 'administrator'"]] as const) {
  if (!(db.prepare(`PRAGMA table_info(${table})`).all() as {name:string}[]).some((item)=>item.name===column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}
let expenseColumns = db.prepare('PRAGMA table_info(expenses)').all() as {name:string}[];
if (!expenseColumns.some(column => column.name === 'recurring_monthly')) db.exec('ALTER TABLE expenses ADD COLUMN recurring_monthly INTEGER NOT NULL DEFAULT 0');
expenseColumns = db.prepare('PRAGMA table_info(expenses)').all() as {name:string}[];
const migratedExpenseSchema = ensureRecurringExpenseColumns(db);
if (!['recurring_start_date','recurring_end_date'].every((name)=>migratedExpenseSchema.some((column)=>column.name===name)))
  throw new Error('Expense recurring date migration did not update the active SQLite schema');
const carColumns = db.prepare('PRAGMA table_info(cars)').all() as {name:string}[];
if (!carColumns.some(column => column.name === 'depreciation_model')) db.exec("ALTER TABLE cars ADD COLUMN depreciation_model TEXT NOT NULL DEFAULT 'mileage'");
if (!carColumns.some(column => column.name === 'annual_decline_rate')) db.exec('ALTER TABLE cars ADD COLUMN annual_decline_rate REAL NOT NULL DEFAULT 0.2');
if (!carColumns.some(column => column.name === 'residual_value')) db.exec('ALTER TABLE cars ADD COLUMN residual_value REAL NOT NULL DEFAULT 0');
if (!carColumns.some(column => column.name === 'personal_insurance_monthly')) db.exec('ALTER TABLE cars ADD COLUMN personal_insurance_monthly REAL NOT NULL DEFAULT 0');
if (!carColumns.some(column => column.name === 'commercial_insurance_daily')) db.exec('ALTER TABLE cars ADD COLUMN commercial_insurance_daily REAL NOT NULL DEFAULT 0');
if (!carColumns.some(column => column.name === 'loan_original_amount')) db.exec('ALTER TABLE cars ADD COLUMN loan_original_amount REAL NOT NULL DEFAULT 0');
if (!carColumns.some(column => column.name === 'loan_annual_interest_rate')) db.exec('ALTER TABLE cars ADD COLUMN loan_annual_interest_rate REAL NOT NULL DEFAULT 0');
if (!carColumns.some(column => column.name === 'loan_term_months')) db.exec('ALTER TABLE cars ADD COLUMN loan_term_months INTEGER NOT NULL DEFAULT 0');
if (!carColumns.some(column => column.name === 'loan_start_date')) db.exec('ALTER TABLE cars ADD COLUMN loan_start_date TEXT DEFAULT NULL');
if (!carColumns.some(column => column.name === 'loan_current_balance')) db.exec('ALTER TABLE cars ADD COLUMN loan_current_balance REAL NOT NULL DEFAULT 0');
if (!carColumns.some(column => column.name === 'loan_balance_effective_date')) db.exec('ALTER TABLE cars ADD COLUMN loan_balance_effective_date TEXT');
if (!carColumns.some(column => column.name === 'loan_monthly_payment')) db.exec('ALTER TABLE cars ADD COLUMN loan_monthly_payment REAL NOT NULL DEFAULT 0');
if (!carColumns.some(column => column.name === 'loan_total_interest')) db.exec('ALTER TABLE cars ADD COLUMN loan_total_interest REAL NOT NULL DEFAULT 0');
if (!carColumns.some(column => column.name === 'trim')) db.exec("ALTER TABLE cars ADD COLUMN trim TEXT NOT NULL DEFAULT ''");
if (!carColumns.some(column => column.name === 'province')) db.exec("ALTER TABLE cars ADD COLUMN province TEXT NOT NULL DEFAULT ''");
if (!carColumns.some(column => column.name === 'postal_code')) db.exec("ALTER TABLE cars ADD COLUMN postal_code TEXT NOT NULL DEFAULT ''");
for (const [name, definition] of [
  ['vin', 'TEXT'],
  ['loan_lender', "TEXT NOT NULL DEFAULT ''"], ['loan_borrower', "TEXT NOT NULL DEFAULT ''"],
  ['loan_co_borrower', "TEXT NOT NULL DEFAULT ''"], ['loan_agreement_reference', "TEXT NOT NULL DEFAULT ''"],
  ['loan_rate_type', "TEXT NOT NULL DEFAULT ''"], ['loan_amortization_months', 'INTEGER NOT NULL DEFAULT 0'],
  ['loan_payment_frequency', "TEXT NOT NULL DEFAULT ''"], ['loan_payment_day', 'INTEGER NOT NULL DEFAULT 0'],
  ['loan_first_payment_date', 'TEXT'], ['loan_maturity_date', 'TEXT'], ['loan_balloon_payment', 'REAL NOT NULL DEFAULT 0'],
  ['loan_contractual_total_interest', 'REAL NOT NULL DEFAULT 0'], ['loan_contractual_total_repayments', 'REAL NOT NULL DEFAULT 0'],
  ['loan_payment_bank', "TEXT NOT NULL DEFAULT ''"], ['loan_interest_method', "TEXT NOT NULL DEFAULT ''"],
  ['loan_rental_authorization_status', "TEXT NOT NULL DEFAULT 'unverified'"],
  ['vehicle_sales_taxes', 'REAL NOT NULL DEFAULT 0'], ['vehicle_registration_fees', 'REAL NOT NULL DEFAULT 0'],
  ['vehicle_administration_fees', 'REAL NOT NULL DEFAULT 0'], ['gross_acquisition_outlay', 'REAL NOT NULL DEFAULT 0'],
  ['cash_down_payment', 'REAL NOT NULL DEFAULT 0'], ['manufacturer_rebate', 'REAL NOT NULL DEFAULT 0'],
  ['net_acquisition_outlay', 'REAL NOT NULL DEFAULT 0']
] as const) {
  if (!(db.prepare('PRAGMA table_info(cars)').all() as {name:string}[]).some(column => column.name === name))
    db.exec(`ALTER TABLE cars ADD COLUMN ${name} ${definition}`);
}
db.exec("CREATE UNIQUE INDEX IF NOT EXISTS cars_vin_unique_idx ON cars(vin) WHERE vin IS NOT NULL");
db.exec(`CREATE TRIGGER IF NOT EXISTS cars_vin_valid_insert BEFORE INSERT ON cars
  WHEN NEW.vin IS NOT NULL AND (length(NEW.vin)!=17 OR NEW.vin GLOB '*[^A-HJ-NPR-Z0-9]*')
  BEGIN SELECT RAISE(ABORT,'VIN must be exactly 17 valid VIN characters'); END;
  CREATE TRIGGER IF NOT EXISTS cars_vin_valid_update BEFORE UPDATE OF vin ON cars
  WHEN NEW.vin IS NOT NULL AND (length(NEW.vin)!=17 OR NEW.vin GLOB '*[^A-HJ-NPR-Z0-9]*')
  BEGIN SELECT RAISE(ABORT,'VIN must be exactly 17 valid VIN characters'); END;`);
const legacyColumns:Record<string,string[]> = { cars: ['id'], rentals: ['id','car_id','vehicle_id'], expenses: ['id','car_id','vehicle_id','rental_id'], valuations: ['id','car_id','vehicle_id'] };
for (const [table, columnsToRename] of Object.entries(legacyColumns)) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as {name:string}[];
  for (const oldColumn of columnsToRename) {
    const newColumn = oldColumn === 'id' ? 'identification' : (oldColumn === 'car_id' || oldColumn === 'vehicle_id') ? 'vehicle_identification' : 'rental_identification';
    if (columns.some(column => column.name === oldColumn) && !columns.some(column => column.name === newColumn)) db.exec(`ALTER TABLE ${table} RENAME COLUMN ${oldColumn} TO ${newColumn}`);
  }
}
installAccountingSchema(db);
installCollectionReminderSchema(db);
installInsuranceSchema(db);
installCustomerReimbursementSchema(db);
installVehicleFinancingSchema(db);
if (!(db.prepare('PRAGMA table_info(valuations)').all() as {name:string}[]).some((column)=>column.name==='deleted_at'))
  db.exec('ALTER TABLE valuations ADD COLUMN deleted_at TEXT');
// Do not reconcile or append rental journal entries merely because the server
// starts. Startup can run against the owner's live business database, so
// accounting changes must stay on explicit rental/payment/approval workflows.
const app = express(); app.use(cors({ origin: 'http://127.0.0.1:5173' }));
app.use('/api', (_req,res,next) => { res.setHeader('Cache-Control','no-store'); next(); });
const restoreRawBody = express.raw({ type: 'application/json', limit: `${MAX_BACKUP_BYTES}b` });
app.use('/api/restore', (req, res, next) => restoreRawBody(req, res, (error: any) => {
  if (error) return res.status(error.status === 413 ? 413 : 400).json({ error: error.status === 413 ? 'Backup exceeds the 128 MB restore limit.' : 'Unable to read backup upload.' });
  next();
}));
app.use(express.json({ limit: '18mb' }));
const actorName=String(process.env.RENTAL_LEDGER_ACTOR||'Local operator').slice(0,120);
const actorRole=String(process.env.RENTAL_LEDGER_ROLE||'administrator');
const roleRank:Record<string,number>={ 'read-only':0, staff:1, manager:2, administrator:3 };
const requireRole=(minimum:'staff'|'manager'|'administrator')=>{ if((roleRank[actorRole]??-1)<roleRank[minimum]) { const error:any=new Error(`This action requires ${minimum} access; server role is ${actorRole}`); error.statusCode=403; throw error; } };
registerVehicleFinancingApi(app,db,requireRole,{name:actorName,role:actorRole});
const autoTraderProvinceCode:Record<string,string> = { BC: 'bc', AB: 'ab', SK: 'sk', MB: 'mb', ON: 'on', QC: 'qc', NB: 'nb', NS: 'ns', PE: 'pe', NL: 'nl' };
const publicMarketSources = {
  listings: 'https://www.autotrader.ca/valuations/',
  carfax: 'https://go.carfax.ca/data-driven-valuation',
  trend: 'https://www.canadianblackbook.com/wp-content/uploads/2026/11/CBB_MarketInsights_11032026.pdf',
};
const collectJsonLd = (value:any, out:any[] = []) => {
  if (Array.isArray(value)) value.forEach((item) => collectJsonLd(item, out));
  else if (value && typeof value === 'object') {
    out.push(value);
    Object.values(value).forEach((item) => collectJsonLd(item, out));
  }
  return out;
};
const median = (values:number[]) => {
  const sorted = values.slice().sort((a,b) => a-b);
  if (!sorted.length) return 0;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
app.get('/api/market-estimate', async (req,res) => {
  const identification = Number(req.query.vehicle_identification);
  const car:any = db.prepare('SELECT * FROM cars WHERE identification=?').get(identification);
  if (!car) return res.status(404).json({ error: 'Vehicle not found' });
  const province = String(car.province || '').trim().toUpperCase();
  const provinceCode = autoTraderProvinceCode[province];
  const makeModel = String(car.make_model || '').toLowerCase();
  if (!provinceCode || !makeModel.includes('tesla') || !makeModel.includes('model y'))
    return res.status(422).json({ error: 'Public market estimate is not available for this vehicle yet' });
  const sourceUrl = `https://www.autotrader.ca/cars/tesla/model-y/my_${Number(car.year)}/reg_${provinceCode}/ot_used`;
  try {
    const response = await fetch(sourceUrl, { headers: { 'User-Agent': 'RentalLedger public market estimate' } });
    if (!response.ok) return res.status(502).json({ error: `Public market source returned ${response.status}` });
    const html = await response.text();
    const listings:any[] = [];
    for (const match of html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
      try { collectJsonLd(JSON.parse(match[1]), listings); } catch {}
    }
    const requestedTrim = String(car.trim || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const comparableListings = listings
      .filter((item) => {
        const config = String(item.vehicleConfiguration || item.name || '').toLowerCase();
        const price = Number(item.offers?.price);
        const kilometres = Number(item.mileageFromOdometer?.value);
        if (!price || !kilometres || !config.includes('model y')) return false;
        if (!requestedTrim) return true;
        if (requestedTrim === 'rwd') return config.includes('rwd') && !config.includes('awd');
        return config.includes(requestedTrim);
      })
      .map((item) => ({
        name: String(item.name || item.vehicleConfiguration || 'Tesla Model Y'),
        price: Number(item.offers.price),
        kilometres: Number(item.mileageFromOdometer.value),
        url: String(item.offers.url || sourceUrl),
      }))
      .filter((item, index, all) => all.findIndex((candidate) => candidate.url === item.url) === index);
    if (!comparableListings.length) {
      const fallbackPattern = /"name":"([^"]*Model Y[^"]*)"[\s\S]*?"mileageFromOdometer":\{"@type":"QuantitativeValue","value":([0-9]+)[\s\S]*?"offers":\{"@type":"Offer","price":([0-9]+)/g;
      for (const match of html.matchAll(fallbackPattern)) {
        const config = match[1].toLowerCase();
        const trimMatches = requestedTrim === 'rwd'
          ? config.includes('rwd') && !config.includes('awd')
          : !requestedTrim || config.includes(requestedTrim);
        if (trimMatches) comparableListings.push({
          name: match[1],
          price: Number(match[3]),
          kilometres: Number(match[2]),
          url: sourceUrl,
        });
      }
    }
    if (!comparableListings.length) return res.status(404).json({ error: 'No public comparables found for this trim' });
    const marketValue = median(comparableListings.map((item) => item.price));
    const weeklyMarketDecline = 0.0031;
    const annualDepreciationRate = 1 - Math.pow(1 - weeklyMarketDecline, 52);
    const projectedValues = [1,2,3,4,5].map((years) => ({
      years,
      value: marketValue * Math.pow(1 - annualDepreciationRate, years),
    }));
    res.json({
      marketValue,
      annualDepreciationRate,
      projectedValues,
      comparableCount: comparableListings.length,
      comparables: comparableListings,
      asOf: new Date().toISOString(),
      sourceUrl,
      sourceName: 'AutoTrader Canada public listings',
      trendSourceUrl: publicMarketSources.trend,
      trendDescription: 'Canadian Black Book Truck/SUV market trend, annualized from a 0.31% weekly change',
      postalCode: car.postal_code || '',
      province,
      referenceSources: [
        { name: 'AutoTrader Canada', url: sourceUrl, purpose: 'Exact-trim public asking-price comparables' },
        { name: 'CARFAX Canada', url: publicMarketSources.carfax, purpose: 'Market-based valuation reference; no free automated quote is exposed' },
        { name: 'Canadian Black Book', url: publicMarketSources.trend, purpose: 'Canadian used truck/SUV market trend used for the depreciation scenario' },
      ],
    });
  } catch (error:any) {
    res.status(502).json({ error: `Could not read public market data: ${error.message}` });
  }
});
const allowed = new Set(['cars','rentals','expenses','valuations']);
const validateRentalAssignmentsForSave = (rental:any, rawAssignments:unknown, excludedRentalId:number|null, skipConflicts:boolean) => {
  const vehicleIds=new Set((db.prepare('SELECT identification FROM cars').all() as any[]).map((row)=>Number(row.identification)));
  const existing=(db.prepare('SELECT identification,vehicle_identification,start_date,end_date,vehicle_assignments_json FROM rentals WHERE deleted_at IS NULL AND identification!=COALESCE(?,0)').all(excludedRentalId) as any[]);
  const cancelled=new Set((db.prepare(`SELECT e.rental_identification FROM rental_contract_events e
    WHERE e.identification=(SELECT MAX(x.identification) FROM rental_contract_events x WHERE x.rental_identification=e.rental_identification)
      AND e.event_type='cancelled'`).all() as any[]).map((row)=>Number(row.rental_identification)));
  const result=validateRentalAssignmentAvailability(rental,rawAssignments,vehicleIds,skipConflicts?[]:existing,cancelled);
  if(!result.valid) throw new Error(result.error);
  if(result.assignments[0]?.vehicle_identification!==Number(rental.vehicle_identification))
    throw new Error('The primary vehicle must match the first dated vehicle assignment.');
  const blocks=db.prepare("SELECT * FROM fleet_availability_blocks WHERE status='active'").all() as any[];
  const blockConflict=validateRentalAssignmentsAgainstAvailabilityBlocks(result.assignments,blocks);
  if(!blockConflict.valid) throw new Error(blockConflict.error);
  return JSON.stringify(result.assignments);
};
const validateFleetAvailabilityBlockForSave = (raw:unknown, excludedBlockId?:number) => {
  const parsed=validateAvailabilityBlock(raw);
  if(!parsed.valid) throw new Error(parsed.error);
  const vehicleIds=new Set((db.prepare('SELECT identification FROM cars').all() as {identification:number}[]).map((row)=>Number(row.identification)));
  if(!vehicleIds.has(parsed.block.vehicle_identification)) throw new Error('Choose a vehicle that exists in the fleet.');
  const rentals=db.prepare('SELECT identification,vehicle_identification,start_date,end_date,vehicle_assignments_json FROM rentals WHERE deleted_at IS NULL').all() as any[];
  const existingBlocks=db.prepare('SELECT * FROM fleet_availability_blocks').all() as any[];
  const cancelledRentalIds=new Set((db.prepare(`SELECT e.rental_identification FROM rental_contract_events e
    WHERE e.identification=(SELECT MAX(x.identification) FROM rental_contract_events x WHERE x.rental_identification=e.rental_identification)
      AND e.event_type='cancelled'`).all() as any[]).map((row)=>Number(row.rental_identification)));
  const conflicts=validateAvailabilityBlockConflicts(parsed.block,vehicleIds,rentals,existingBlocks,excludedBlockId,cancelledRentalIds);
  if(!conflicts.valid) throw new Error(conflicts.error);
  return parsed.block;
};
const normalizeExpensePayload = (input:any, existing:any = {}) => {
  const body = { ...existing, ...input };
  const category = String(body.category || '');
  const isReimbursement = category.toLowerCase().includes('reimbursement') && category.toLowerCase().includes('insurance');
  const expenseDate = String(body.date || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(expenseDate) ||
      Number.isNaN(Date.parse(`${expenseDate}T00:00:00Z`)) ||
      new Date(`${expenseDate}T00:00:00Z`).toISOString().slice(0, 10) !== expenseDate)
    throw new Error('Expense date must be a valid calendar date');
  if (body.rental_identification !== null && body.rental_identification !== undefined && body.rental_identification !== '') {
    const rentalId = Number(body.rental_identification);
    if (!Number.isInteger(rentalId) || rentalId <= 0) throw new Error('Choose a valid rental');
    const rental:any = db.prepare('SELECT * FROM rentals WHERE identification=? AND deleted_at IS NULL').get(rentalId);
    if (!rental) throw new Error('Linked rental was not found');
    const vehicleIds=new Set((db.prepare('SELECT identification FROM cars').all() as {identification:number}[]).map((row)=>Number(row.identification)));
    const timeline=validateVehicleAssignments(rental,rental.vehicle_assignments_json||'[]',vehicleIds);
    if(!timeline.valid) throw new Error('The linked rental has an invalid vehicle assignment timeline and needs review first.');
    const assigned=timeline.assignments.find((a)=>expenseDate>=a.start_date&&(expenseDate<a.end_date||a.start_date===a.end_date&&expenseDate===a.start_date));
    if(!assigned) throw new Error('The expense date is outside this rental’s assigned service period. Enter the date the cost was incurred or unlink the rental.');
    if(body.vehicle_identification&&Number(body.vehicle_identification)!==assigned.vehicle_identification)
      throw new Error(`On ${expenseDate}, this rental was assigned to vehicle #${assigned.vehicle_identification}.`);
    body.rental_identification = rentalId;
    body.vehicle_identification = assigned.vehicle_identification;
  }
  const requiresVehicle = isReimbursement || category.toLowerCase().includes('finance payment');
  if (requiresVehicle && !(Number.isInteger(Number(body.vehicle_identification)) && Number(body.vehicle_identification) > 0))
    throw new Error('Choose a vehicle for insurance reimbursements and finance payments');
  const amount = Number(body.amount);
  if (!Number.isFinite(amount)) throw new Error('Expense amount must be a valid number');
  if (amount < 0 && !isReimbursement) throw new Error('Only insurance reimbursements can be entered as negative amounts');
  body.amount = Math.round(Math.abs(amount) * 100) / 100 * (isReimbursement ? -1 : 1);
  if (isReimbursement&&String(body.treatment)!=='shareholder_advance') {
    body.treatment = 'insurance_reimbursement';
    body.recurring_monthly = 0;
  } else if(!Object.prototype.hasOwnProperty.call(input,'treatment')) {
    body.treatment=existing.identification?existing.treatment:suggestTreatmentForExpenseCategory(category);
  }
  if(String(body.treatment)!=='shareholder_advance'&&!expenseTreatmentIsConsistent(category,String(body.treatment)))
    throw new Error(`Expense category "${category}" conflicts with accounting treatment "${body.treatment}". Choose a matching category and treatment before saving. Existing records should be reclassified only after their source evidence is reviewed.`);
  const hasRecurringDate=body.recurring_start_date!==null&&body.recurring_start_date!==undefined&&body.recurring_start_date!==''||body.recurring_end_date!==null&&body.recurring_end_date!==undefined&&body.recurring_end_date!=='';
  if(hasRecurringDate) validateRecurringExpenseDates(body.recurring_start_date,body.recurring_end_date,expenseDate);
  if(Number(body.recurring_monthly)===1)
    Object.assign(body,validateRecurringExpenseDates(body.recurring_start_date,body.recurring_end_date,expenseDate));
  const itcStatuses=['pending_review','eligible','not_eligible','not_applicable'];
  body.input_tax_credit_status=body.input_tax_credit_status||'pending_review';
  if(!itcStatuses.includes(String(body.input_tax_credit_status))) throw new Error('Choose a valid input tax credit status');
  for(const field of ['gst_amount_cents','pst_amount_cents']) if(body[field]!==null&&body[field]!==undefined&&(!Number.isSafeInteger(Number(body[field]))||Number(body[field])<0)) throw new Error(`${field==='gst_amount_cents'?'GST':'PST'} amount must be a non-negative whole number of cents`);
  return body;
};
const rentalPaymentSummary = (rentalId:number) => {
  const rental = db.prepare('SELECT contract_amount_cents,entity_identification FROM rentals WHERE identification=?').get(rentalId) as any;
  const totals = db.prepare(`SELECT
    COALESCE(SUM(CASE WHEN payment_type='rental_receipt' AND status='posted' THEN amount_cents ELSE 0 END),0) AS received_cents,
    COALESCE(SUM(CASE WHEN payment_type='rental_refund' AND status='posted' THEN amount_cents ELSE 0 END),0) AS refunded_cents,
    COALESCE(SUM(CASE WHEN payment_type='deposit_receipt' AND status='posted' THEN amount_cents ELSE 0 END),0) AS deposit_received_cents,
    COALESCE(SUM(CASE WHEN payment_type='deposit_refund' AND status='posted' THEN amount_cents ELSE 0 END),0) AS deposit_refunded_cents,
    COALESCE(SUM(CASE WHEN payment_type='deposit_retained' AND status='posted' THEN amount_cents ELSE 0 END),0) AS deposit_retained_cents
    FROM rental_payments WHERE rental_identification=?`).get(rentalId) as any;
  const received = Number(totals.received_cents), refunded = Number(totals.refunded_cents);
  const net = received - refunded;
  const contract = rental?.contract_amount_cents == null ? null : Number(rental.contract_amount_cents);
  const installments=installmentsForRental(rentalId);
  const installmentOutstanding=installments.reduce((sum:any,row:any)=>sum+(row.status==='cancelled'?0:Math.max(0,row.outstanding_cents)),0);
  const installmentPaid=installments.reduce((sum:any,row:any)=>sum+row.paid_cents,0);
  const confirmations=db.prepare("SELECT * FROM rental_payment_reconciliations WHERE rental_identification=?").all(rentalId) as any[];
  const confirmed=summarizeUnreconciledRentalConfirmations(confirmations,contract===null?null:Math.max(0,contract-net));
  const postedStatus = contract === null ? 'needs_review' : net <= 0 && refunded > 0 ? 'refunded' : refunded > 0 && net < contract ? 'partially_refunded' : net === 0 ? 'unpaid' : net < contract ? 'partially_paid' : net === contract ? 'paid' : 'overpaid';
  const status=confirmed.rentalReceiptCents>0&&confirmed.renterDueAfterConfirmedReceiptsCents!==null&&confirmed.renterDueAfterConfirmedReceiptsCents===0&&postedStatus!=='paid'?'confirmed_paid_unreconciled':confirmed.rentalReceiptCents>0&&confirmed.renterDueAfterConfirmedReceiptsCents!==null&&confirmed.renterDueAfterConfirmedReceiptsCents>0?'partially_confirmed_unreconciled':postedStatus;
  return {
    contract_amount_cents: contract,
    total_received_cents: received,
    total_refunded_cents: refunded,
    net_received_cents: net,
    remaining_balance_cents: contract === null ? null : Math.max(0, contract - net),
    renter_balance_after_confirmed_receipts_cents:confirmed.renterDueAfterConfirmedReceiptsCents,
    confirmed_rental_receipt_unreconciled_cents:confirmed.rentalReceiptCents,
    confirmed_deposit_receipt_unreconciled_cents:confirmed.depositReceiptCents,
    overpaid_cents: contract === null ? null : Math.max(0, net - contract),
    installment_paid_cents: installmentPaid,
    installment_outstanding_cents: installmentOutstanding,
    unallocated_credit_cents:Math.max(0,net-installmentPaid),
    installment_count:installments.length,
    payment_status: status,
    deposit_received_cents: Number(totals.deposit_received_cents),
    deposit_refunded_cents: Number(totals.deposit_refunded_cents),
    deposit_retained_cents: Number(totals.deposit_retained_cents),
    deposit_held_cents: Math.max(0, Number(totals.deposit_received_cents) - Number(totals.deposit_refunded_cents) - Number(totals.deposit_retained_cents)),
  };
};
const installmentsForRental=(rentalId:number) => {
  const todayDate=businessToday();
  const rows=db.prepare(`SELECT i.*,i.original_amount_cents+COALESCE((SELECT SUM(a.amount_cents) FROM rental_installment_adjustments a WHERE a.installment_identification=i.identification),0) AS amount_cents,
    COALESCE((SELECT SUM(a.amount_cents) FROM rental_payment_allocations a JOIN rental_payments p ON p.identification=a.payment_identification WHERE a.installment_identification=i.identification AND p.status='posted'),0)+
    COALESCE((SELECT SUM(a.amount_cents) FROM rental_payment_allocations a WHERE a.installment_identification=i.identification AND a.payment_identification IS NULL),0) AS paid_cents
    FROM rental_installments i WHERE i.rental_identification=? ORDER BY i.installment_number`).all(rentalId) as any[];
  return rows.map((row:any)=>{
    const amount=Math.max(0,Number(row.amount_cents)),paid=Number(row.paid_cents),balance=Math.max(0,amount-paid);
    const status=installmentStatus({amountCents:amount,paidCents:paid,dueDate:row.due_date,issueDate:row.issue_date,today:todayDate,cancelled:row.status_override==='cancelled',adjusted:Number(row.original_amount_cents)!==amount});
    return {...row,amount_cents:amount,paid_cents:paid,outstanding_cents:balance,status};
  });
};
const currentCustomerCollectionObligations=():CollectionObligation[]=>{
  const obligations:CollectionObligation[]=[];
  const rentals=db.prepare(`SELECT r.*,c.name AS vehicle_name FROM rentals r LEFT JOIN cars c ON c.identification=r.vehicle_identification
    WHERE r.accounting_review_status='confirmed' OR EXISTS (
      SELECT 1 FROM rental_payment_reconciliations confirmed_balance
      WHERE confirmed_balance.rental_identification=r.identification AND confirmed_balance.confirmation_type='balance_due'
        AND confirmed_balance.payment_type='rental_receipt' AND confirmed_balance.status='confirmed_unreconciled'
    ) OR EXISTS (
      SELECT 1 FROM rental_payment_reconciliations confirmed_receipt
      WHERE confirmed_receipt.rental_identification=r.identification AND confirmed_receipt.confirmation_type='payment_amount'
        AND confirmed_receipt.status='confirmed_unreconciled'
    ) ORDER BY r.identification`).all() as any[];
  const add=(row:CollectionObligation)=>{if(row.remaining_amount_cents>0)obligations.push(row);};
  for(const rental of rentals){
    const rentalId=Number(rental.identification);
    const lastEvent=db.prepare('SELECT event_type FROM rental_contract_events WHERE rental_identification=? ORDER BY effective_date DESC,identification DESC LIMIT 1').get(rentalId) as any;
    if(lastEvent?.event_type==='cancelled')continue;
    const summary:any=rentalPaymentSummary(rentalId);
    const confirmations=db.prepare(`SELECT r.*,c.status AS clearing_status FROM rental_payment_reconciliations r
      LEFT JOIN confirmed_receipt_clearings c ON c.reconciliation_identification=r.identification WHERE r.rental_identification=?
      ORDER BY r.identification`).all(rentalId) as any[];
    const confirmationSummary=summarizeUnreconciledRentalConfirmations(confirmations,summary.remaining_balance_cents);
    const lastPayment=db.prepare(`SELECT payment_date,payment_status FROM (
      SELECT transaction_date AS payment_date,'posted' AS payment_status FROM rental_payments WHERE rental_identification=? AND status='posted' AND payment_type='rental_receipt'
      UNION ALL SELECT confirmed_transaction_date AS payment_date,'confirmed_unreconciled' AS payment_status FROM rental_payment_reconciliations WHERE rental_identification=? AND status='confirmed_unreconciled' AND confirmation_type='payment_amount' AND payment_type='rental_receipt' AND confirmed_transaction_date IS NOT NULL
    ) WHERE payment_date IS NOT NULL ORDER BY payment_date DESC,payment_status LIMIT 1`).get(rentalId,rentalId) as any;
    const base={rental_identification:rentalId,renter:String(rental.renter||`Rental #${rentalId}`),vehicle_identification:rental.vehicle_identification==null?null:Number(rental.vehicle_identification),last_payment_date:lastPayment?.payment_date||null,last_payment_status:lastPayment?.payment_status||null};
    const managementId=confirmationSummary.managementBalanceReconciliationIdentification;
    const managementRemaining=Number(confirmationSummary.managementBalanceRemainingCents||0);
    if(managementId!=null&&managementRemaining>0){
      const plans=listRentalCollectionPlans(db,rentalId,businessToday()).filter((plan:any)=>plan.status==='active'&&plan.source_management_balance_identification===managementId);
      const plan=plans.at(-1);
      if(plan){
        for(const item of plan.installments.filter((row:any)=>row.remaining_cents>0))add({...base,obligation_key:`management-plan:${plan.identification}:installment:${item.identification}`,source_type:'management_balance',source_identification:Number(item.identification),reason:`Agreed collection-plan installment ${item.ordinal}`,original_amount_cents:Number(item.amount_cents),paid_amount_cents:Number(item.allocated_cents),remaining_amount_cents:Number(item.remaining_cents),due_date:item.due_date||null,reminder_type:'collection'});
      }else{
        const original=Number(confirmationSummary.managementBalanceSnapshotCents||managementRemaining);
        add({...base,obligation_key:`management-balance:${managementId}`,source_type:'management_balance',source_identification:Number(managementId),reason:'Confirmed outstanding customer balance',original_amount_cents:original,paid_amount_cents:Math.max(0,original-managementRemaining),remaining_amount_cents:managementRemaining,due_date:null,reminder_type:'collection'});
      }
    }else{
      const remaining=summary.renter_balance_after_confirmed_receipts_cents==null?summary.remaining_balance_cents:Number(summary.renter_balance_after_confirmed_receipts_cents);
      if(remaining!=null&&Number(remaining)>0){
        const installments=installmentsForRental(rentalId).filter((row:any)=>row.status!=='cancelled'&&row.outstanding_cents>0);
        const hasUnallocated=Number(summary.confirmed_rental_receipt_unreconciled_cents||0)>0||Number(summary.unallocated_credit_cents||0)>0;
        if(installments.length&&!hasUnallocated){
          for(const item of installments)add({...base,obligation_key:`rental-installment:${item.identification}`,source_type:'rental_installment',source_identification:Number(item.identification),reason:`Rental installment ${item.installment_number}`,original_amount_cents:Number(item.amount_cents),paid_amount_cents:Number(item.paid_cents),remaining_amount_cents:Number(item.outstanding_cents),due_date:String(item.due_date||'')||null,reminder_type:'collection'});
        }else{
          const contract=Number(summary.contract_amount_cents||0);
          add({...base,obligation_key:`rental-balance:${rentalId}`,source_type:'rental_balance',source_identification:rentalId,reason:'Confirmed rental contract balance',original_amount_cents:contract,paid_amount_cents:Math.max(0,contract-Number(remaining)),remaining_amount_cents:Number(remaining),due_date:null,reminder_type:'collection'});
        }
      }
    }
    for(const confirmation of confirmations){
      if(confirmation.confirmation_type!=='payment_amount'||confirmation.status!=='confirmed_unreconciled'||confirmation.clearing_status==='matched')continue;
      const amount=Number(confirmation.amount_cents||0);if(amount<=0)continue;
      add({...base,obligation_key:`bank-reconciliation:${confirmation.identification}`,source_type:'bank_reconciliation',source_identification:Number(confirmation.identification),reason:`Confirm bank match for ${String(confirmation.payment_type).replaceAll('_',' ')}`,original_amount_cents:amount,paid_amount_cents:amount,remaining_amount_cents:amount,due_date:null,last_payment_date:confirmation.confirmed_transaction_date||null,reminder_type:'bank_reconciliation'});
    }
  }
  for(const collection of listOwnerConfirmedInsuranceReimbursementCollections(db)){
    const record=db.prepare(`SELECT i.insurance_identification,ir.vehicle_identification,i.rental_identification,r.renter
      FROM insurance_reimbursement_obligations i JOIN insurance_records ir ON ir.identification=i.insurance_identification
      JOIN rentals r ON r.identification=i.rental_identification
      WHERE i.identification=?`).get(Number(collection!.identification)) as any;
    if(!record)continue;
    const base={rental_identification:Number(record.rental_identification),insurance_identification:Number(record.insurance_identification),renter:String(record.renter||`Rental #${record.rental_identification}`),vehicle_identification:record.vehicle_identification==null?null:Number(record.vehicle_identification)};
    const plan=collection!.collection_plan;
    if(plan&&plan.status==='active'){
      for(const installment of plan.installments.filter((item:any)=>item.remaining_cents>0))add({...base,obligation_key:`insurance-reimbursement-plan:${collection!.identification}:${plan.version}:${installment.identification}`,source_type:'insurance_reimbursement',source_identification:Number(collection!.identification),reason:`Agreed insurance reimbursement installment ${installment.ordinal}`,original_amount_cents:Number(installment.amount_cents),paid_amount_cents:Number(installment.allocated_cents),remaining_amount_cents:Number(installment.remaining_cents),due_date:installment.due_date||null,last_payment_date:null,reminder_type:'collection'});
    }else if(Number(collection!.remaining_amount_cents)>0){
      add({...base,obligation_key:`insurance-reimbursement-obligation:${collection!.identification}`,source_type:'insurance_reimbursement',source_identification:Number(collection!.identification),reason:'Owner-confirmed insurance reimbursement owed to the business',original_amount_cents:Number(collection!.amount_cents),paid_amount_cents:Number(collection!.paid_amount_cents),remaining_amount_cents:Number(collection!.remaining_amount_cents),due_date:null,last_payment_date:null,reminder_type:'collection'});
    }
    for(const confirmation of collection!.receipt_confirmations.filter((item:any)=>item.status==='confirmed_unreconciled')){
      const amount=Number(confirmation.amount_cents||0);if(amount<=0)continue;
      add({...base,obligation_key:`insurance-reimbursement-bank:${confirmation.identification}`,source_type:'bank_reconciliation',source_identification:Number(confirmation.identification),reason:'Match confirmed insurance reimbursement to bank evidence',original_amount_cents:amount,paid_amount_cents:0,confirmed_amount_cents:amount,remaining_amount_cents:amount,due_date:null,last_payment_date:confirmation.confirmed_transaction_date||null,reminder_type:'bank_reconciliation'});
    }
  }
  const insurance=db.prepare(`SELECT i.*,r.renter,r.accounting_review_status,c.name AS vehicle_name FROM insurance_records i
    JOIN rentals r ON r.identification=i.rental_identification LEFT JOIN cars c ON c.identification=i.vehicle_identification
    WHERE r.accounting_review_status='confirmed' AND i.reimbursement_expected_cents>0
      AND NOT EXISTS (SELECT 1 FROM insurance_reimbursement_obligations o WHERE o.insurance_identification=i.identification AND o.status='active')
    ORDER BY i.identification`).all() as any[];
  for(const record of insurance){
    const paidRows=db.prepare(`SELECT
      COALESCE((SELECT SUM(amount_cents) FROM insurance_reimbursements WHERE insurance_identification=? AND status='posted'),0)+
      COALESCE((SELECT SUM(a.amount_cents) FROM customer_reimbursement_allocations a JOIN customer_reimbursement_receipts rr ON rr.identification=a.receipt_identification WHERE a.insurance_identification=? AND rr.status='posted'),0) AS total,
      MAX((SELECT MAX(transaction_date) FROM insurance_reimbursements WHERE insurance_identification=? AND status='posted'),
          (SELECT MAX(rr.transaction_date) FROM customer_reimbursement_allocations a JOIN customer_reimbursement_receipts rr ON rr.identification=a.receipt_identification WHERE a.insurance_identification=? AND rr.status='posted')) AS last_date`).get(record.identification,record.identification,record.identification,record.identification) as any;
    const paid=Number(paidRows.total||0)+Number(record.legacy_reimbursement_cents||0);
    const remaining=Math.max(0,Number(record.reimbursement_expected_cents)-paid);if(remaining<=0)continue;
    const expense=record.expense_identification?db.prepare(`SELECT e.accounting_review_status,e.deleted_at FROM expenses e WHERE e.identification=?`).get(record.expense_identification) as any:null;
    const expensePosted=expense&&!expense.deleted_at&&expense.accounting_review_status==='confirmed'&&Boolean(db.prepare("SELECT 1 FROM journal_entries WHERE source_type='expense' AND source_identification=? AND status='posted' LIMIT 1").get(record.expense_identification));
    const conflicted=record.responsibility==='renter'||!expensePosted;
    add({obligation_key:`insurance-reimbursement:${record.identification}`,source_type:conflicted?'classification_review':'insurance_reimbursement',source_identification:Number(record.identification),rental_identification:Number(record.rental_identification),renter:String(record.renter||`Rental #${record.rental_identification}`),vehicle_identification:record.vehicle_identification==null?null:Number(record.vehicle_identification),reason:conflicted?'Insurance reimbursement needs payer/expense review':'Confirmed insurance reimbursement',original_amount_cents:Number(record.reimbursement_expected_cents),paid_amount_cents:paid,remaining_amount_cents:remaining,due_date:null,last_payment_date:paidRows.last_date||null,reminder_type:conflicted?'review':'collection'});
  }
  return obligations;
};
const allocateReceipt=(paymentId:number,rentalId:number) => {
  const payment:any=db.prepare("SELECT * FROM rental_payments WHERE identification=? AND status='posted' AND payment_type IN ('rental_receipt','rental_refund')").get(paymentId);
  if(!payment) return;
  const direction=payment.payment_type==='rental_refund'?-1:1;
  const already=Number((db.prepare('SELECT COALESCE(SUM(amount_cents),0) AS amount FROM rental_payment_allocations WHERE payment_identification=?').get(paymentId) as any).amount);
  let remaining=Math.max(0,Number(payment.amount_cents)-Math.abs(already));
  const plan=planInstallmentAllocations(installmentsForRental(rentalId),remaining,direction as 1|-1);
  for(const allocation of plan.allocations) db.prepare('INSERT INTO rental_payment_allocations(payment_identification,installment_identification,amount_cents,allocation_type,reason) VALUES (?,?,?,?,?)').run(paymentId,allocation.installment_identification,allocation.amount_cents,direction>0?'payment':'refund','Automatic oldest-due installment allocation');
};
app.get('/api/accounting/entities', (_req,res) => {
  res.json(db.prepare('SELECT identification,name,entity_type,active FROM accounting_entities WHERE active=1 ORDER BY identification').all());
});
app.put('/api/accounting/entities/:identification', (req,res) => {
  const identification=Number(req.params.identification);
  const name = String(req.body?.name || '').trim();
  if (!name || name.length > 100) return res.status(400).json({error:'Enter an entity name under 100 characters'});
  const result=db.prepare('UPDATE accounting_entities SET name=? WHERE identification=?').run(name,identification);
  if(!result.changes) return res.status(404).json({error:'Accounting entity not found'});
  res.json(db.prepare('SELECT identification,name,entity_type,active FROM accounting_entities WHERE identification=?').get(identification));
});
app.get('/api/accounting/review', (_req,res) => {
  const flags = db.prepare(`SELECT * FROM accounting_review_flags WHERE status='open' ORDER BY source_type,source_identification`).all();
  res.json(flags);
});
app.post('/api/accounting/review/:identification/resolve', (req,res) => {
  const id=Number(req.params.identification),reason=String(req.body?.reason||'').trim();
  if(reason.length<8) return res.status(400).json({error:'Record what you checked before resolving this flag'});
  const flag=db.prepare("SELECT * FROM accounting_review_flags WHERE identification=? AND status='open'").get(id) as any;
  if(!flag) return res.status(404).json({error:'Open review flag not found'});
  try {
    db.transaction(()=>{
      db.prepare("UPDATE accounting_review_flags SET status='resolved',resolved_at=CURRENT_TIMESTAMP WHERE identification=?").run(id);
      db.prepare("INSERT INTO source_record_audit(source_type,source_identification,action,reason) VALUES (?,?,?,?)").run(flag.source_type,flag.source_identification,'accounting_classified',reason);
    })();
    res.json({ok:true});
  } catch(e:any) { res.status(400).json({error:e.message}); }
});
app.get('/api/accounting/accounts', (_req,res) => res.json(db.prepare('SELECT * FROM accounts WHERE active=1 ORDER BY code').all()));
app.get('/api/accounting/summary', (req,res) => {
  const entityId = Number(req.query.entity_identification || 1);
  const from = String(req.query.from || '0001-01-01'), to = String(req.query.to || '9999-12-31');
  const balances = db.prepare(`SELECT a.code,a.name,a.account_type,a.normal_balance,
    COALESCE(SUM(CASE WHEN je.identification IS NOT NULL THEN jl.debit_cents ELSE 0 END),0) AS debits_cents,
    COALESCE(SUM(CASE WHEN je.identification IS NOT NULL THEN jl.credit_cents ELSE 0 END),0) AS credits_cents
    FROM accounts a LEFT JOIN journal_lines jl ON jl.account_identification=a.identification
    LEFT JOIN journal_entries je ON je.identification=jl.journal_entry_identification AND je.entity_identification=? AND je.entry_date BETWEEN ? AND ?
    WHERE a.active=1 GROUP BY a.identification ORDER BY a.code`).all(entityId,from,to) as any[];
  const totals = Object.fromEntries(balances.map((row) => [row.code, Number(row.debits_cents)-Number(row.credits_cents)]));
  const amount = (code:string) => totals[code] || 0;
  const reviewCount = (db.prepare("SELECT COUNT(*) AS count FROM accounting_review_flags WHERE status='open'").get() as any).count;
  const expenseRecordsWithoutPaymentCount = Number((db.prepare(`SELECT COUNT(*) AS count FROM expenses e
    WHERE e.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM expense_payments ep WHERE ep.expense_identification=e.identification)`).get() as any).count);
  const cashAccounts = db.prepare("SELECT COUNT(*) AS count FROM financial_accounts WHERE entity_identification=? AND active=1 AND reconciliation_status!='reconciled'").get(entityId) as any;
  res.json({
    entity_identification:entityId,from,to,accounts:balances.map((row) => ({...row,balance_cents:row.normal_balance==='debit'?Number(row.debits_cents)-Number(row.credits_cents):Number(row.credits_cents)-Number(row.debits_cents)})),
    cash_balance_cents:amount('1000'),accounts_receivable_cents:amount('1100'),accounts_payable_cents:-amount('2000'),
    deferred_revenue_cents:-amount('2100'),security_deposits_held_cents:-amount('2200'),vehicle_loan_liabilities_cents:-amount('2300'),
    shareholder_loan_balance_cents:-amount('2400'),shareholder_payable_cents:-amount('2410'),shareholder_receivable_cents:amount('2420'),
    rental_revenue_earned_cents:-amount('4000'),other_revenue_cents:-amount('4100'),operating_expenses_cents:amount('5000'),
    interest_expense_cents:amount('6100'),depreciation_expense_cents:amount('6200'),open_review_count:reviewCount,
    expense_records_without_payment_count:expenseRecordsWithoutPaymentCount,
    cash_reconciliation_required:Number(cashAccounts.count)>0,
  });
});
app.get('/api/accounting/journal', (req,res) => {
  const entityId = Number(req.query.entity_identification || 1);
  const rows = db.prepare(`SELECT je.identification,je.entity_identification,je.entry_date,je.memo,je.source_type,je.source_identification,je.status,
    a.code AS account_code,a.name AS account_name,jl.debit_cents,jl.credit_cents,jl.vehicle_identification,jl.rental_identification,jl.expense_identification,jl.memo AS line_memo
    FROM journal_entries je JOIN journal_lines jl ON jl.journal_entry_identification=je.identification
    JOIN accounts a ON a.identification=jl.account_identification
    WHERE je.entity_identification=? ORDER BY je.entry_date DESC,je.identification DESC,jl.identification`).all(entityId);
  res.json(rows);
});
app.get('/api/accounting/receivables', (req,res) => {
  const entityId=Number(req.query.entity_identification||1);
  const rows=db.prepare(`SELECT jl.rental_identification AS rental_identification,COALESCE(r.renter,'') AS customer,r.vehicle_identification,
    COALESCE(SUM(jl.debit_cents-jl.credit_cents),0) AS balance_cents,MIN(je.entry_date) AS oldest_date
    FROM journal_lines jl JOIN journal_entries je ON je.identification=jl.journal_entry_identification
    JOIN accounts a ON a.identification=jl.account_identification LEFT JOIN rentals r ON r.identification=jl.rental_identification
    WHERE a.code='1100' AND je.entity_identification=? AND jl.rental_identification IS NOT NULL
    GROUP BY jl.rental_identification HAVING balance_cents>0 ORDER BY oldest_date`).all(entityId);
  res.json((rows as any[]).map(row=>{const summary=rentalPaymentSummary(Number(row.rental_identification));return {...row,confirmed_rental_receipt_unreconciled_cents:summary.confirmed_rental_receipt_unreconciled_cents,renter_balance_after_confirmed_receipts_cents:summary.renter_balance_after_confirmed_receipts_cents};}));
});
app.get('/api/accounting/payables', (req,res) => {
  const entityId=Number(req.query.entity_identification||1);
  const rows=db.prepare(`SELECT jl.expense_identification,COALESCE(e.vendor,'') AS vendor,e.category,e.description,e.vehicle_identification,
    COALESCE(SUM(jl.credit_cents-jl.debit_cents),0) AS balance_cents,MIN(je.entry_date) AS oldest_date
    FROM journal_lines jl JOIN journal_entries je ON je.identification=jl.journal_entry_identification
    JOIN accounts a ON a.identification=jl.account_identification LEFT JOIN expenses e ON e.identification=jl.expense_identification
    WHERE a.code='2000' AND je.entity_identification=? AND jl.expense_identification IS NOT NULL
    GROUP BY jl.expense_identification HAVING balance_cents>0 ORDER BY oldest_date`).all(entityId);
  res.json(rows);
});
app.get('/api/accounting/payment-history', (req,res) => {
  const from=String(req.query.from||'0001-01-01'),to=String(req.query.to||'9999-12-31'),entityId=Number(req.query.entity_identification||1);
  const rows=db.prepare(`SELECT rp.identification,rp.transaction_date,rp.payment_type AS type,rp.amount_cents,rp.payment_method,rp.transaction_reference,rp.status,r.renter AS counterparty,'rental' AS source_type,rp.rental_identification AS source_id
    FROM rental_payments rp JOIN rentals r ON r.identification=rp.rental_identification WHERE rp.entity_identification=? AND rp.transaction_date BETWEEN ? AND ?
    UNION ALL SELECT ep.identification,ep.transaction_date,'expense_payment',ep.amount_cents,ep.payment_method,ep.transaction_reference,ep.status,e.vendor,'expense' AS source_type,ep.expense_identification
    FROM expense_payments ep JOIN expenses e ON e.identification=ep.expense_identification WHERE ep.entity_identification=? AND ep.transaction_date BETWEEN ? AND ?
    UNION ALL SELECT ir.identification,ir.transaction_date,'insurance_reimbursement',ir.amount_cents,ir.payment_method,ir.transaction_reference,ir.status,'Insurance reimbursement' AS counterparty,'insurance' AS source_type,ir.insurance_identification AS source_id
    FROM insurance_reimbursements ir WHERE ir.entity_identification=? AND ir.transaction_date BETWEEN ? AND ?
    UNION ALL SELECT rr.identification,rr.transaction_date,'customer_reimbursement',rr.amount_cents,rr.payment_method,rr.transaction_reference,rr.status,r.renter AS counterparty,'customer_reimbursement' AS source_type,rr.rental_identification AS source_id
    FROM customer_reimbursement_receipts rr JOIN rentals r ON r.identification=rr.rental_identification WHERE rr.entity_identification=? AND rr.transaction_date BETWEEN ? AND ?
    ORDER BY transaction_date DESC,identification DESC`).all(entityId,from,to,entityId,from,to,entityId,from,to,entityId,from,to);
  res.json(rows);
});
// Minimal posted transaction feed for the Overview dashboard. Keep cash activity
// sourced from payment records; rental values and expense dates are not cash.
app.get('/api/dashboard/cash-transactions', (_req,res) => {
  const rows=db.prepare(`SELECT rp.identification,rp.transaction_date,rp.payment_type AS type,rp.amount_cents,
      'rental' AS source_type,rp.rental_identification AS source_id,r.vehicle_identification,
      rp.status,'' AS expense_category,'' AS expense_treatment,'' AS funding_source,NULL AS rental_identification
    FROM rental_payments rp JOIN rentals r ON r.identification=rp.rental_identification
    UNION ALL
    SELECT ep.identification,ep.transaction_date,'expense_payment',ep.amount_cents,
      'expense' AS source_type,ep.expense_identification AS source_id,e.vehicle_identification,
      ep.status,e.category AS expense_category,e.treatment AS expense_treatment,ep.funding_source,e.rental_identification
    FROM expense_payments ep JOIN expenses e ON e.identification=ep.expense_identification
    UNION ALL
    SELECT ir.identification,ir.transaction_date,'insurance_reimbursement',ir.amount_cents,
      'insurance' AS source_type,ir.insurance_identification AS source_id,ins.vehicle_identification,
      ir.status,'' AS expense_category,'insurance_reimbursement' AS expense_treatment,'' AS funding_source,NULL AS rental_identification
    FROM insurance_reimbursements ir JOIN insurance_records ins ON ins.identification=ir.insurance_identification
    UNION ALL
    SELECT rr.identification,rr.transaction_date,'customer_reimbursement',rr.amount_cents,
      'customer_reimbursement' AS source_type,rr.identification AS source_id,r.vehicle_identification,
      rr.status,'Customer reimbursement' AS expense_category,'customer_reimbursement' AS expense_treatment,'' AS funding_source,rr.rental_identification
    FROM customer_reimbursement_receipts rr JOIN rentals r ON r.identification=rr.rental_identification
    ORDER BY 2,1`).all();
  const cancelled=db.prepare(`SELECT e.rental_identification FROM rental_contract_events e
    WHERE e.identification=(SELECT MAX(x.identification) FROM rental_contract_events x WHERE x.rental_identification=e.rental_identification)
      AND e.event_type='cancelled'`).all().map((row:any)=>Number(row.rental_identification));
  const recognizedRentalRevenue=db.prepare(`SELECT jl.rental_identification,jl.vehicle_identification,substr(je.entry_date,1,7) AS month,
      SUM(jl.credit_cents-jl.debit_cents) AS revenue_cents,MAX(je.entry_date) AS posted_through_date
    FROM journal_lines jl JOIN journal_entries je ON je.identification=jl.journal_entry_identification
    JOIN accounts a ON a.identification=jl.account_identification
    JOIN rentals r ON r.identification=jl.rental_identification
    WHERE a.code='4000' AND jl.rental_identification IS NOT NULL AND je.entry_date<=?
    GROUP BY jl.rental_identification,jl.vehicle_identification,substr(je.entry_date,1,7)`).all(businessToday());
  const switchPriceTerms=db.prepare(`SELECT rental_identification,switch_date,original_vehicle_identification,replacement_vehicle_identification,
      original_segment_subtotal_cents,replacement_segment_subtotal_cents FROM rental_switch_price_terms ORDER BY rental_identification,switch_date,identification`).all();
  const otherCashFlows=db.prepare(`SELECT je.entry_date AS transaction_date,jl.vehicle_identification,
      SUM(jl.debit_cents-jl.credit_cents) AS amount_cents
    FROM journal_lines jl JOIN journal_entries je ON je.identification=jl.journal_entry_identification
    JOIN accounts a ON a.identification=jl.account_identification
    WHERE a.account_type='asset' AND a.code LIKE '10%' AND je.source_type NOT LIKE '%rental_payment%'
      AND je.source_type NOT LIKE '%expense_payment%' AND je.source_type NOT LIKE '%insurance_reimbursement%'
      AND je.source_type NOT LIKE '%customer_reimbursement_receipt%'
      AND je.source_type NOT LIKE '%expense%' AND je.status IN ('posted','reversal')
    GROUP BY je.entry_date,jl.vehicle_identification`).all();
  const rentalIds=(db.prepare('SELECT identification FROM rentals WHERE deleted_at IS NULL ORDER BY identification').all() as any[]).map(row=>Number(row.identification));
  const rentalInstallments=rentalIds.flatMap(rentalId=>installmentsForRental(rentalId).map((row:any)=>({...row,rental_identification:rentalId})));
  const rentalBalances=rentalIds.map(rentalId=>({rental_identification:rentalId,...rentalPaymentSummary(rentalId)}));
  const confirmedRentalReceipts=db.prepare(`SELECT r.identification AS reconciliation_identification,r.rental_identification,r.confirmation_type,r.payment_type,r.amount_cents,r.status,r.applies_to_reconciliation_identification,c.status AS clearing_status
    FROM rental_payment_reconciliations r LEFT JOIN confirmed_receipt_clearings c ON c.reconciliation_identification=r.identification
    WHERE r.confirmation_type='payment_amount' AND r.payment_type='rental_receipt'
    ORDER BY r.identification`).all();
  const managementBalanceConfirmations=db.prepare(`SELECT r.* FROM rental_payment_reconciliations r
    WHERE r.confirmation_type='balance_due' AND r.payment_type='rental_receipt' ORDER BY r.rental_identification,r.identification`).all();
  const ownerConfirmedInsuranceReimbursementCollections=listOwnerConfirmedInsuranceReimbursementCollections(db).map(collection=>{
    const record=db.prepare(`SELECT i.vehicle_identification FROM insurance_records i WHERE i.identification=?`).get(Number(collection!.insurance_identification)) as any;
    return {identification:Number(collection!.identification),insurance_identification:Number(collection!.insurance_identification),rental_identification:Number(collection!.rental_identification),vehicle_identification:record?.vehicle_identification==null?null:Number(record.vehicle_identification),amount_cents:Number(collection!.amount_cents),paid_amount_cents:Number(collection!.paid_amount_cents),remaining_amount_cents:Number(collection!.remaining_amount_cents)};
  });
  res.json({transactions:rows,cancelledRentalIds:cancelled,recognizedRentalRevenue,switchPriceTerms,otherCashFlows,rentalInstallments,rentalBalances,confirmedRentalReceipts,managementBalanceConfirmations,ownerConfirmedInsuranceReimbursementCollections});
});
app.get('/api/rentals/:identification/payments', (req,res) => {
  const rentalId=Number(req.params.identification);
  const payments=db.prepare('SELECT * FROM rental_payments WHERE rental_identification=? ORDER BY transaction_date DESC,identification DESC').all(rentalId);
  const paymentReconciliations=db.prepare(`SELECT r.*,c.identification AS clearing_identification,c.status AS clearing_status,c.journal_entry_identification AS clearing_journal_entry_identification,c.payment_identification AS clearing_payment_identification,c.created_at AS clearing_created_at,c.matched_at AS clearing_matched_at
    FROM rental_payment_reconciliations r LEFT JOIN confirmed_receipt_clearings c ON c.reconciliation_identification=r.identification
    WHERE r.rental_identification=? ORDER BY r.created_at DESC,r.identification DESC`).all(rentalId);
  const rental=db.prepare('SELECT identification,start_date,end_date,contract_amount_cents FROM rentals WHERE identification=?').get(rentalId);
  const summary=rentalPaymentSummary(rentalId);
  const confirmed=summarizeUnreconciledRentalConfirmations(paymentReconciliations as any[],summary.remaining_balance_cents);
  res.json({payments,payment_reconciliations:paymentReconciliations,collection_plans:listRentalCollectionPlans(db,rentalId,businessToday()),confirmed_payment_unreconciled_cents:confirmed.confirmedPaymentCents,confirmed_balance_due_unreconciled_cents:confirmed.confirmedBalanceDueCents,confirmed_rental_receipt_unreconciled_cents:confirmed.rentalReceiptCents,confirmed_deposit_receipt_unreconciled_cents:confirmed.depositReceiptCents,renter_due_after_confirmed_receipts_cents:confirmed.renterDueAfterConfirmedReceiptsCents,management_balance_reconciliation_identification:confirmed.managementBalanceReconciliationIdentification,management_balance_snapshot_cents:confirmed.managementBalanceSnapshotCents,management_balance_confirmed_payments_cents:confirmed.managementBalancePaymentsCents,management_balance_remaining_cents:confirmed.managementBalanceRemainingCents,summary,rental,installments:installmentsForRental(rentalId),allocations:db.prepare(`SELECT a.* FROM rental_payment_allocations a JOIN rental_installments i ON i.identification=a.installment_identification WHERE i.rental_identification=? ORDER BY a.created_at,a.identification`).all(rentalId)});
});
const addBusinessDays=(date:string,days:number)=>{const [year,month,day]=date.split('-').map(Number);const value=new Date(Date.UTC(year,month-1,day+days));return `${value.getUTCFullYear()}-${String(value.getUTCMonth()+1).padStart(2,'0')}-${String(value.getUTCDate()).padStart(2,'0')}`;};
const customerCollectionDashboardPayload=()=>{
  const todayDate=businessToday(),obligations=currentCustomerCollectionObligations();
  const {settings,reminders}=listCollectionReminders(db,obligations);
  const collectionItems=obligations.filter(row=>row.reminder_type==='collection');
  const bankItems=obligations.filter(row=>row.reminder_type==='bank_reconciliation');
  const reviewItems=obligations.filter(row=>row.reminder_type==='review');
  const amount=(rows:CollectionObligation[])=>rows.reduce((sum,row)=>sum+row.remaining_amount_cents,0);
  const due=(days:number)=>collectionItems.filter(row=>row.due_date&&row.due_date>=todayDate&&row.due_date<=addBusinessDays(todayDate,days));
  const activeReminders=reminders.filter((state:any)=>state.status==='active'&&state.obligation&&(!state.snoozed_until||state.snoozed_until<=todayDate));
  const recentPosted=db.prepare(`SELECT p.identification,p.rental_identification,p.payment_type,p.amount_cents,p.transaction_date,p.status,r.renter,r.vehicle_identification
    FROM rental_payments p JOIN rentals r ON r.identification=p.rental_identification
    WHERE p.status='posted' AND p.payment_type='rental_receipt' AND p.transaction_date>=? ORDER BY p.transaction_date DESC,p.identification DESC LIMIT 10`).all(addBusinessDays(todayDate,-30)) as any[];
  const recentConfirmed=db.prepare(`SELECT p.identification,p.rental_identification,p.payment_type,p.amount_cents,p.confirmed_transaction_date AS transaction_date,p.status,r.renter,r.vehicle_identification
    FROM rental_payment_reconciliations p JOIN rentals r ON r.identification=p.rental_identification
    WHERE p.status='confirmed_unreconciled' AND p.confirmation_type='payment_amount' AND p.payment_type='rental_receipt'
      AND p.confirmed_transaction_date>=? ORDER BY p.confirmed_transaction_date DESC,p.identification DESC LIMIT 10`).all(addBusinessDays(todayDate,-30)) as any[];
  const recentPartialPayments=[...recentPosted.map(row=>({...row,confirmation_status:'posted'})),...recentConfirmed.map(row=>({...row,confirmation_status:'confirmed_unreconciled'}))]
    .map((row:any)=>({...row,remaining_balance_cents:Number(rentalPaymentSummary(Number(row.rental_identification)).renter_balance_after_confirmed_receipts_cents??0)}))
    .filter((row:any)=>row.remaining_balance_cents>0).sort((a,b)=>String(b.transaction_date||'').localeCompare(String(a.transaction_date||''))).slice(0,10);
  const rentersOwing=new Set(collectionItems.map(row=>String(row.renter||'').trim().toLocaleLowerCase()).filter(Boolean));
  return {today:todayDate,settings,obligations,reminders,summary:{total_outstanding_cents:amount(collectionItems),renters_owing_count:rentersOwing.size,
      overdue_cents:amount(collectionItems.filter(row=>row.due_date&&row.due_date<todayDate)),due_today_cents:amount(due(0)),due_within_7_days_cents:amount(due(7)),due_within_30_days_cents:amount(due(30)),undated_cents:amount(collectionItems.filter(row=>!row.due_date)),
      outstanding_insurance_reimbursements_cents:amount(collectionItems.filter(row=>row.source_type==='insurance_reimbursement')),insurance_review_cents:amount(reviewItems),bank_reconciliation_cents:amount(bankItems)},
    collection_items:collectionItems,bank_reconciliation_items:bankItems,review_items:reviewItems,recent_partial_payments:recentPartialPayments,
    upcoming_followups:activeReminders.filter((state:any)=>state.obligation?.reminder_type==='collection'&&state.next_follow_up_date<=addBusinessDays(todayDate,7))};
};
app.get('/api/customer-collections',(_req,res)=>{try{requireRole('manager');}catch(e:any){return res.status(403).json({error:e.message});}return res.json(customerCollectionDashboardPayload());});
app.post('/api/customer-collections/sync',(_req,res)=>{try{requireRole('manager');}catch(e:any){return res.status(403).json({error:e.message});}try{const obligations=currentCustomerCollectionObligations();const reminders=db.transaction(()=>syncCollectionReminderState(db,obligations,businessToday()))();return res.json({...customerCollectionDashboardPayload(),...reminders});}catch(e:any){return res.status(400).json({error:e.message});}});
app.put('/api/customer-collection-reminder-settings',(req,res)=>{try{requireRole('manager');}catch(e:any){return res.status(403).json({error:e.message});}try{return res.json(db.transaction(()=>updateCollectionReminderSettings(db,req.body))());}catch(e:any){return res.status(400).json({error:e.message});}});
app.post('/api/customer-collection-reminders/:identification/actions',(req,res)=>{try{requireRole('manager');}catch(e:any){return res.status(403).json({error:e.message});}try{
  const obligations=currentCustomerCollectionObligations();db.transaction(()=>syncCollectionReminderState(db,obligations,businessToday()))();
  const saved=db.transaction(()=>applyCollectionReminderAction(db,Number(req.params.identification),req.body,businessToday()))();return res.json(saved);
}catch(e:any){return res.status(400).json({error:e.message});}});
app.post('/api/rentals/:identification/collection-plans', (req,res) => {
  const rentalId=Number(req.params.identification);
  try { requireRole('manager'); } catch(e:any) { return res.status(403).json({error:e.message}); }
  try {
    const saved=db.transaction(()=>saveRentalCollectionPlan(db,{...req.body,rental_identification:rentalId,today:businessToday(),actor_name:actorName}))();
    res.status(saved.replayed?200:201).json(saved);
  } catch(e:any) { res.status(400).json({error:e.message}); }
});
app.post('/api/rentals/:identification/collection-plans/:planId/allocations', (req,res) => {
  const rentalId=Number(req.params.identification),planId=Number(req.params.planId);
  try { requireRole('manager'); } catch(e:any) { return res.status(403).json({error:e.message}); }
  try {
    const saved=db.transaction(()=>allocateRentalCollectionPlanPayment(db,{...req.body,rental_identification:rentalId,plan_identification:planId,actor_name:actorName}))();
    res.status(saved.replayed?200:201).json(saved);
  } catch(e:any) { res.status(400).json({error:e.message}); }
});
app.post('/api/rentals/:identification/payment-reconciliations', (req,res) => {
  const rentalId=Number(req.params.identification);
  try { requireRole('manager'); } catch(e:any) { return res.status(403).json({error:e.message}); }
  try {
    const saved=db.transaction(()=>recordConfirmedUnreconciledRentalPayment(db,{...req.body,rental_identification:rentalId}))();
    res.status(201).json(saved);
  } catch(e:any) { res.status(400).json({error:e.message}); }
});
app.post('/api/rentals/:identification/payment-reconciliations/:reconciliationId/resolve', (req,res) => {
  const rentalId=Number(req.params.identification), reconciliationId=Number(req.params.reconciliationId);
  try { requireRole('manager'); } catch(e:any) { return res.status(403).json({error:e.message}); }
  try {
    const clearing=db.prepare("SELECT status FROM confirmed_receipt_clearings WHERE reconciliation_identification=?").get(reconciliationId) as any;
    if(clearing?.status==='awaiting_bank') return res.status(409).json({error:'This confirmed amount has been posted to receipt clearing. Match actual bank evidence through the clearing workflow to avoid recording the receipt twice.'});
    const saved=db.transaction(()=>resolveConfirmedRentalPaymentReconciliation(db,{...req.body,rental_identification:rentalId,reconciliation_identification:reconciliationId}))();
    res.json(saved);
  } catch(e:any) { res.status(400).json({error:e.message}); }
});
app.post('/api/rentals/:identification/payment-reconciliations/:reconciliationId/clear', (req,res) => {
  const rentalId=Number(req.params.identification),reconciliationId=Number(req.params.reconciliationId);
  try { requireRole('manager'); } catch(e:any) { return res.status(403).json({error:e.message}); }
  const reason=String(req.body?.reason||'').trim();
  if(reason.length<8||reason.length>1000) return res.status(400).json({error:'Enter a clearing reason from 8 to 1000 characters.'});
  try {
    const saved=db.transaction(()=>postConfirmedRentalReceiptToClearing(db,{rental_identification:rentalId,reconciliation_identification:reconciliationId,adjustment_date:businessToday(),reason}))();
    res.status(201).json(saved);
  } catch(e:any) { res.status(400).json({error:e.message}); }
});
app.post('/api/rentals/:identification/payment-reconciliations/:reconciliationId/resolve-clearing', (req,res) => {
  const rentalId=Number(req.params.identification),reconciliationId=Number(req.params.reconciliationId);
  try { requireRole('manager'); } catch(e:any) { return res.status(403).json({error:e.message}); }
  try {
    const rental=db.prepare('SELECT entity_identification,rental_type FROM rentals WHERE identification=? AND deleted_at IS NULL').get(rentalId) as any;
    if(!rental?.entity_identification) return res.status(400).json({error:'A confirmed rental entity is required before matching bank evidence.'});
    const saved=db.transaction(()=>{const result=recordClearedRentalPayment(db,{...req.body,rental_identification:rentalId,reconciliation_identification:reconciliationId,entity_identification:Number(rental.entity_identification)});if(result.payment?.payment_type==='rental_receipt'&&rental.rental_type==='monthly') allocateReceipt(Number(result.payment.identification),rentalId);return result;})();
    res.json(saved);
  } catch(e:any) { res.status(400).json({error:e.message}); }
});
app.get('/api/monthly-contracts', (_req,res) => {
  const todayDate=businessToday(), soon=new Date();soon.setDate(soon.getDate()+30);const soonDate=soon.toISOString().slice(0,10);
  const rows=db.prepare("SELECT * FROM rentals WHERE rental_type='monthly' AND deleted_at IS NULL ORDER BY start_date DESC,identification DESC").all() as any[];
  res.json(rows.map((rental:any)=>{const event=db.prepare('SELECT event_type FROM rental_contract_events WHERE rental_identification=? ORDER BY effective_date DESC,identification DESC LIMIT 1').get(rental.identification) as any;const status=event?.event_type==='early_termination'?'terminated':event?.event_type==='cancelled'?'cancelled':rental.accounting_review_status!=='confirmed'?'draft':rental.start_date>todayDate?'upcoming':rental.end_date<todayDate?'completed':rental.end_date<=soonDate?'expiring_soon':'active';const installments=installmentsForRental(rental.identification);const summary=rentalPaymentSummary(rental.identification);return {...rental,contract_status:status,total_paid_cents:summary.installment_paid_cents,posted_installment_outstanding_cents:summary.installment_outstanding_cents,confirmed_rental_receipt_unreconciled_cents:summary.confirmed_rental_receipt_unreconciled_cents,outstanding_cents:summary.renter_balance_after_confirmed_receipts_cents??summary.installment_outstanding_cents,overdue_cents:installments.filter((i:any)=>i.status==='overdue').reduce((sum:number,i:any)=>sum+i.outstanding_cents,0),partially_paid_count:installments.filter((i:any)=>i.status==='partially_paid').length,due_next_7_days_cents:installments.filter((i:any)=>i.due_date>=todayDate&&i.due_date<=new Date(Date.now()+7*86400000).toISOString().slice(0,10)).reduce((sum:number,i:any)=>sum+i.outstanding_cents,0),next_due_date:installments.find((i:any)=>['scheduled','unpaid','partially_paid','overdue'].includes(i.status))?.due_date||null};}));
});
app.post('/api/rentals/:identification/installment-allocations', (req,res) => {
  const rentalId=Number(req.params.identification), b=req.body||{};
  try { const result=db.transaction(()=>{
    requireRole('manager');
    const payment:any=db.prepare("SELECT * FROM rental_payments WHERE identification=? AND rental_identification=? AND status='posted' AND payment_type IN ('rental_receipt','rental_refund')").get(Number(b.payment_identification),rentalId);
    if(!payment) throw new Error('Choose a posted rental receipt or refund');
    if(!Array.isArray(b.allocations)||!b.allocations.length) throw new Error('Add at least one installment allocation');
    if(b.replace_existing) {
      const active=db.prepare('SELECT installment_identification,SUM(amount_cents) AS amount FROM rental_payment_allocations WHERE payment_identification=? GROUP BY installment_identification HAVING amount!=0').all(payment.identification) as any[];
      for(const row of active) db.prepare('INSERT INTO rental_payment_allocations(payment_identification,installment_identification,amount_cents,allocation_type,reverses_allocation_identification,reason) VALUES (?,?,?,\'reversal\',NULL,?)').run(payment.identification,row.installment_identification,-Number(row.amount),'Reallocated by authorized operator');
    }
    const signed=payment.payment_type==='rental_refund'?-1:1;
    const prior=Math.abs(Number((db.prepare('SELECT COALESCE(SUM(amount_cents),0) AS amount FROM rental_payment_allocations WHERE payment_identification=?').get(payment.identification) as any).amount));
    const requested=b.allocations.reduce((sum:number,item:any)=>sum+Number(item.amount_cents||0),0);
    if(!Number.isSafeInteger(requested)||requested<=0||prior+requested>Number(payment.amount_cents)) throw new Error('Allocation exceeds the unallocated payment amount');
    for(const item of b.allocations) {
      const installment=installmentsForRental(rentalId).find((row:any)=>row.identification===Number(item.installment_identification));
      const amount=Number(item.amount_cents);
      if(!installment||installment.status==='cancelled'||!Number.isSafeInteger(amount)||amount<=0) throw new Error('Choose a valid active installment and positive cent amount');
      if(amount>(signed>0?installment.outstanding_cents:installment.paid_cents)) throw new Error('Allocation exceeds the installment balance available');
      db.prepare('INSERT INTO rental_payment_allocations(payment_identification,installment_identification,amount_cents,allocation_type,reason) VALUES (?,?,?,?,?)').run(payment.identification,installment.identification,signed*amount,signed>0?'payment':'refund',String(b.reason||'Manual installment allocation').slice(0,500));
    }
    return {installments:installmentsForRental(rentalId),summary:rentalPaymentSummary(rentalId)};
  })(); res.json(result); } catch(e:any) {res.status(400).json({error:e.message});}
});
app.post('/api/rentals/:identification/installments/:installmentId/adjustments', (req,res) => {
  const rentalId=Number(req.params.identification),installmentId=Number(req.params.installmentId),b=req.body||{};
  try {const result=db.transaction(()=>{requireRole('manager');const current=installmentsForRental(rentalId).find((row:any)=>row.identification===installmentId);if(!current)throw new Error('Installment not found');const delta=Number(b.amount_cents),reason=String(b.reason||'').trim(),date=String(b.effective_date||'');if(!Number.isSafeInteger(delta)||delta===0||reason.length<5||!/^\d{4}-\d{2}-\d{2}$/.test(date))throw new Error('Enter a non-zero cent adjustment, effective date and reason');if(Number(current.amount_cents)+delta<0)throw new Error('Adjustment cannot reduce the installment below zero');adjustRentalContract(db,{rental_identification:rentalId,effective_date:date,delta_cents:delta,reason:`Installment #${current.installment_number}: ${reason}`});db.prepare('INSERT INTO rental_installment_adjustments(installment_identification,effective_date,amount_cents,reason) VALUES (?,?,?,?)').run(installmentId,date,delta,reason);db.prepare('INSERT INTO rental_adjustments(rental_identification,effective_date,adjustment_type,amount_cents,details,actor_name,actor_role) VALUES (?,? ,\'installment_adjustment\',?,?,?,?)').run(rentalId,date,delta,JSON.stringify({installmentId,reason}),actorName,actorRole);db.prepare('INSERT INTO rental_authorization_audit(actor_name,actor_role,action,rental_identification,previous_payload,new_payload,reason) VALUES (?,?,\'installment_adjustment\',?,?,?,?)').run(actorName,actorRole,rentalId,JSON.stringify(current),JSON.stringify({delta,date}),reason);return installmentsForRental(rentalId);})();res.json({installments:result,summary:rentalPaymentSummary(rentalId)});}catch(e:any){res.status(400).json({error:e.message});}
});
app.post('/api/rentals/:identification/installment-schedule-reconciliation', (req,res) => {
  const rentalId=Number(req.params.identification),body=req.body||{};
  const idempotencyKey=String(body.idempotency_key||'').trim(),reason=String(body.reason||'').trim(),items=body.items;
  if(!Number.isSafeInteger(rentalId)||rentalId<=0||!idempotencyKey||idempotencyKey.length>120||reason.length<8||reason.length>1000||!Array.isArray(items)||items.length<1||items.length>60)
    return res.status(400).json({error:'Provide a rental, idempotency key, reason, and complete schedule correction items.'});
  const allocationMethod=String(body.allocation_method||'').trim().slice(0,120);
  if(!allocationMethod) return res.status(400).json({error:'Describe how corrected installment amounts were allocated.'});
  const requestHash=createHash('sha256').update(JSON.stringify({rentalId,items,reason,allocationMethod})).digest('hex');
  try {
    const result=db.transaction(()=>{
      requireRole('manager');
      const replay:any=db.prepare('SELECT request_hash,new_payload FROM rental_schedule_reconciliations WHERE idempotency_key=?').get(idempotencyKey);
      if(replay) {
        if(replay.request_hash!==requestHash) { const error:any=new Error('This schedule key was already used for different correction details.');error.statusCode=409;throw error; }
        return {...JSON.parse(replay.new_payload),replayed:true};
      }
      const rental:any=db.prepare("SELECT * FROM rentals WHERE identification=? AND deleted_at IS NULL").get(rentalId);
      if(!rental||rental.contract_amount_cents==null||!Number.isSafeInteger(Number(rental.contract_amount_cents))) throw new Error('A confirmed rental contract total is required before correcting its installment schedule.');
      const current=installmentsForRental(rentalId),seen=new Set<number>(),seenSchedules=new Set<number>();
      if(items.length!==current.length) throw new Error('Include every installment so the full schedule can be reconciled.');
      const scheduleRows=db.prepare('SELECT * FROM rental_billing_schedule WHERE rental_identification=? ORDER BY service_start,identification').all(rentalId) as any[];
      if(scheduleRows.length!==current.length) throw new Error('The installment and billing schedule rows do not match one-to-one. Resolve the schedule discrepancy before correction.');
      const previous:any[]=[];
      let targetTotal=0;
      const normalized=items.map((item:any)=>{
        const installmentId=Number(item.installment_identification),expected=Number(item.expected_amount_cents),target=Number(item.corrected_amount_cents),scheduleId=Number(item.schedule_identification),expectedSchedule=Number(item.expected_schedule_amount_cents);
        if(!Number.isSafeInteger(installmentId)||!Number.isSafeInteger(expected)||!Number.isSafeInteger(target)||target<=0||!Number.isSafeInteger(scheduleId)||!Number.isSafeInteger(expectedSchedule)||seen.has(installmentId)||seenSchedules.has(scheduleId)) throw new Error('Each schedule correction must contain unique valid installment and billing row amounts.');
        seen.add(installmentId);
        seenSchedules.add(scheduleId);
        const inst=current.find((row:any)=>Number(row.identification)===installmentId);
        const schedule=scheduleRows.find(row=>Number(row.identification)===scheduleId);
        if(!inst||!schedule||Number(inst.amount_cents)!==expected||Number(schedule.amount_cents)!==expectedSchedule||inst.service_start!==schedule.service_start||inst.service_end!==schedule.service_end)
          { const error:any=new Error('Installment or billing forecast changed after review. Refresh the schedule and retry.');error.statusCode=409;throw error; }
        const paid=Number(inst.paid_cents||0);
        if(target<paid) throw new Error('A corrected installment cannot be lower than posted allocations.');
        targetTotal+=target;
        previous.push({installment:inst, schedule});
        return {installment_identification:installmentId,schedule_identification:scheduleId,expected_amount_cents:expected,corrected_amount_cents:target,expected_schedule_amount_cents:expectedSchedule,delta_cents:target-expected};
      });
      if(targetTotal!==Number(rental.contract_amount_cents)) throw new Error('The reviewed correction must preserve the confirmed contract total exactly.');
      const priorPayload=JSON.stringify({rental_identification:rentalId,contract_amount_cents:rental.contract_amount_cents,installments:previous});
      for(const item of normalized) {
        if(item.delta_cents) db.prepare('INSERT INTO rental_installment_adjustments(installment_identification,effective_date,amount_cents,reason) VALUES (?,?,?,?)').run(item.installment_identification,businessToday(),item.delta_cents,reason);
        const schedule=scheduleRows.find(row=>Number(row.identification)===item.schedule_identification);
        if(item.expected_schedule_amount_cents!==item.corrected_amount_cents) {
          const updated=db.prepare('UPDATE rental_billing_schedule SET amount_cents=? WHERE identification=? AND amount_cents=?').run(item.corrected_amount_cents,item.schedule_identification,item.expected_schedule_amount_cents);
          if(!updated.changes) { const error:any=new Error('A billing schedule row changed during correction.');error.statusCode=409;throw error; }
          const next={...schedule,amount_cents:item.corrected_amount_cents};
          db.prepare('INSERT INTO source_record_audit(source_type,source_identification,action,previous_payload,new_payload,reason) VALUES (\'rental_billing_schedule\',?,\'updated\',?,?,?)').run(item.schedule_identification,JSON.stringify(schedule),JSON.stringify(next),reason);
        }
      }
      const nextPayload={rental_identification:rentalId,contract_amount_cents:rental.contract_amount_cents,allocation_method:allocationMethod,items:normalized};
      const action=db.prepare(`INSERT INTO rental_schedule_reconciliations(rental_identification,idempotency_key,request_hash,previous_payload,new_payload,reason,actor_name,actor_role) VALUES (?,?,?,?,?,?,?,?)`)
        .run(rentalId,idempotencyKey,requestHash,priorPayload,JSON.stringify(nextPayload),reason,actorName,actorRole);
      db.prepare('INSERT INTO rental_authorization_audit(actor_name,actor_role,action,rental_identification,previous_payload,new_payload,reason) VALUES (?,?,\'installment_schedule_reconciled\',?,?,?,?)').run(actorName,actorRole,rentalId,priorPayload,JSON.stringify(nextPayload),reason);
      db.prepare('INSERT INTO source_record_audit(source_type,source_identification,action,previous_payload,new_payload,reason) VALUES (\'rental_schedule_reconciliation\',?,\'created\',?,?,?)').run(Number(action.lastInsertRowid),priorPayload,JSON.stringify(nextPayload),reason);
      return {reconciliation_identification:Number(action.lastInsertRowid),...nextPayload,installments:installmentsForRental(rentalId),replayed:false};
    })();
    res.json(result);
  } catch(e:any) { res.status(Number(e?.statusCode)||400).json({error:e.message}); }
});
app.post('/api/rentals/:identification/revenue-allocation-method', (req,res) => {
  const rentalId=Number(req.params.identification),body=req.body||{};
  const termId=Number(body.contract_term_identification),expected=String(body.expected_method||''),method=String(body.revenue_allocation_method||''),reason=String(body.reason||'').trim(),idempotencyKey=String(body.idempotency_key||'').trim();
  if(!Number.isSafeInteger(rentalId)||rentalId<=0||!Number.isSafeInteger(termId)||termId<=0||!['calendar_month','service_days'].includes(expected)||!['calendar_month','service_days'].includes(method)||expected===method||reason.length<8||reason.length>1000||!idempotencyKey||idempotencyKey.length>120)
    return res.status(400).json({error:'Provide a contract term, a different supported allocation method, an idempotency key, and a reason.'});
  const requestHash=createHash('sha256').update(JSON.stringify({rentalId,termId,expected,method,reason})).digest('hex');
  try {
    const result=db.transaction(()=>{
      requireRole('manager');
      const replay:any=db.prepare('SELECT request_hash,new_payload FROM rental_revenue_allocation_actions WHERE idempotency_key=?').get(idempotencyKey);
      if(replay) {
        if(replay.request_hash!==requestHash) { const error:any=new Error('This revenue allocation key was already used for different details.');error.statusCode=409;throw error; }
        return {...JSON.parse(replay.new_payload),replayed:true};
      }
      const rental:any=db.prepare("SELECT * FROM rentals WHERE identification=? AND deleted_at IS NULL").get(rentalId);
      if(!rental||rental.accounting_review_status!=='confirmed'||!rental.entity_identification||rental.contract_amount_cents==null) throw new Error('A confirmed rental contract and accounting entity are required before changing revenue allocation.');
      const term:any=db.prepare('SELECT * FROM rental_contract_terms WHERE identification=? AND rental_identification=?').get(termId,rentalId);
      if(!term) throw new Error('The selected contract term does not belong to this rental.');
      if(String(term.revenue_allocation_method||'calendar_month')!==expected) { const error:any=new Error('The contract allocation method changed after review. Refresh before retrying.');error.statusCode=409;throw error; }
      const termTotal=Number((db.prepare('SELECT COALESCE(SUM(amount_cents),0) AS amount FROM rental_contract_terms WHERE rental_identification=?').get(rentalId) as any).amount);
      if(termTotal!==Number(rental.contract_amount_cents)) throw new Error('Contract terms do not sum to the confirmed contract total. Reconcile contract adjustments first.');
      const before={rental_identification:rentalId,contract_term_identification:termId,contract_amount_cents:rental.contract_amount_cents,previous_method:expected,previous_term:term};
      db.prepare('UPDATE rental_contract_terms SET revenue_allocation_method=? WHERE identification=?').run(method,termId);
      const updatedRental=db.prepare('SELECT * FROM rentals WHERE identification=?').get(rentalId);
      postRentalRecognitionThrough(db,updatedRental,businessToday());
      const afterTerm=db.prepare('SELECT * FROM rental_contract_terms WHERE identification=?').get(termId);
      const after={rental_identification:rentalId,contract_term_identification:termId,contract_amount_cents:rental.contract_amount_cents,previous_method:expected,revenue_allocation_method:method,term:afterTerm,through_date:businessToday()};
      const action=db.prepare('INSERT INTO rental_revenue_allocation_actions(rental_identification,contract_term_identification,idempotency_key,request_hash,previous_payload,new_payload,reason,actor_name,actor_role) VALUES (?,?,?,?,?,?,?,?,?)').run(rentalId,termId,idempotencyKey,requestHash,JSON.stringify(before),JSON.stringify(after),reason,actorName,actorRole);
      const payload={...after,reconciliation_identification:Number(action.lastInsertRowid),replayed:false};
      db.prepare('INSERT INTO rental_authorization_audit(actor_name,actor_role,action,rental_identification,previous_payload,new_payload,reason) VALUES (?,?,\'revenue_allocation_method_changed\',?,?,?,?)').run(actorName,actorRole,rentalId,JSON.stringify(before),JSON.stringify(payload),reason);
      db.prepare('INSERT INTO source_record_audit(source_type,source_identification,action,previous_payload,new_payload,reason) VALUES (\'rental_revenue_allocation\',?,\'updated\',?,?,?)').run(termId,JSON.stringify(before),JSON.stringify(payload),reason);
      return payload;
    })();
    res.json(result);
  } catch(e:any) { res.status(Number(e?.statusCode)||400).json({error:e.message}); }
});
app.post('/api/rentals/:identification/contract-adjustments', (req,res) => {
  const rentalId=Number(req.params.identification);
  try {
    const result=db.transaction(()=>{
      requireRole('manager');
      const before:any=db.prepare("SELECT * FROM rentals WHERE identification=? AND rental_type='monthly'").get(rentalId);
      const adjusted=adjustRentalContract(db,{...req.body,rental_identification:rentalId});
      if(before) {
        const after:any=adjusted.rental, reason=String(req.body?.reason||'');
        const type=after.end_date<before.end_date?'early_termination':after.end_date>before.end_date?'extension':'renewal_or_price_adjustment';
        if(after.end_date>before.end_date) {
          const overlap=db.prepare("SELECT identification FROM rentals WHERE vehicle_identification=? AND identification!=? AND deleted_at IS NULL AND start_date<=? AND end_date>=?").get(before.vehicle_identification,rentalId,after.end_date,before.end_date);
          if(overlap) throw new Error(`Extension overlaps rental #${(overlap as any).identification}`);
        }
        db.prepare(`INSERT INTO monthly_contract_terms(rental_identification,effective_date,contract_start,contract_end,monthly_rate_cents,included_km_per_month,carry_forward_policy,carry_forward_cap_km,excess_km_rate_cents,billing_frequency,insurance_responsibility,reason,insurance_arrangement,insurance_included_in_rent,insurance_fixed_monthly_contribution_cents,insurance_actual_cost_passthrough,insurance_terms,fsd_monthly_charge_cents,premium_connectivity_monthly_charge_cents,other_recurring_monthly_charge_cents)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(rentalId,req.body.effective_date,req.body.effective_date,after.end_date,Math.round(Number(after.monthly_rate||0)*100),Number(after.included_km_per_month||0),after.carry_forward_policy||'none',Number(after.carry_forward_cap_km||0),Math.round(Number(after.excess_km_rate||0)*100),after.billing_frequency||'monthly',after.insurance_responsibility||'owner',reason,after.insurance_arrangement||'included',Number(after.insurance_included_in_rent||0),Number(after.insurance_fixed_monthly_contribution_cents||0),Number(after.insurance_actual_cost_passthrough||0),String(after.insurance_terms||''),Number(after.fsd_monthly_charge_cents||0),Number(after.premium_connectivity_monthly_charge_cents||0),Number(after.other_recurring_monthly_charge_cents||0));
        const actualDelta=Number(after.contract_amount_cents)-Number(before.contract_amount_cents);
        db.prepare('INSERT INTO rental_adjustments(rental_identification,effective_date,adjustment_type,amount_cents,details,actor_name,actor_role) VALUES (?,?,?,?,?,?,?)').run(rentalId,req.body.effective_date,type,actualDelta,reason,actorName,actorRole);
        db.prepare('INSERT INTO rental_contract_events(rental_identification,event_type,effective_date,previous_payload,new_payload,reason,actor_name,actor_role) VALUES (?,?,?,?,?,?,?,?)').run(rentalId,type,req.body.effective_date,JSON.stringify(before),JSON.stringify(after),reason,actorName,actorRole);
        db.prepare('INSERT INTO rental_authorization_audit(actor_name,actor_role,action,rental_identification,previous_payload,new_payload,reason) VALUES (?,?,?, ?,?,?,?)').run(actorName,actorRole,type,rentalId,JSON.stringify(before),JSON.stringify(after),reason);
        if(after.end_date<before.end_date) {
          const cancelled=db.prepare("SELECT i.*,i.original_amount_cents+COALESCE((SELECT SUM(a.amount_cents) FROM rental_installment_adjustments a WHERE a.installment_identification=i.identification),0) AS effective_amount FROM rental_installments i WHERE i.rental_identification=? AND i.service_start>=? AND i.status_override!='cancelled'").all(rentalId,req.body.effective_date) as any[];
          for(const installment of cancelled) { db.prepare("UPDATE rental_installments SET status_override='cancelled' WHERE identification=?").run(installment.identification); if(Number(installment.effective_amount)) db.prepare("INSERT INTO rental_installment_adjustments(installment_identification,effective_date,amount_cents,reason) VALUES (?,?,?,?)").run(installment.identification,req.body.effective_date,-Number(installment.effective_amount),'Future installment cancelled by early termination'); }
          db.prepare("UPDATE rental_billing_schedule SET status='void' WHERE rental_identification=? AND service_start>? AND status='scheduled'").run(rentalId,req.body.effective_date);
        }
        if(after.end_date>before.end_date&&after.billing_frequency!=='one_time') {
          const statement=db.prepare('INSERT OR IGNORE INTO rental_billing_schedule(rental_identification,service_start,service_end,due_date,amount_cents) VALUES (?,?,?,?,?)');
          let cursor=new Date(`${before.end_date}T12:00:00`), end=new Date(`${after.end_date}T12:00:00`);
          while(cursor<end) { const start=cursor.toISOString().slice(0,10), monthEnd=new Date(cursor.getFullYear(),cursor.getMonth()+1,1,12), serviceEnd=monthEnd<end?monthEnd:end; const dueDay=Math.min(28,Math.max(1,Number(after.billing_due_day||1))), due=new Date(cursor.getFullYear(),cursor.getMonth(),dueDay,12); const days=Math.floor((serviceEnd.getTime()-cursor.getTime())/86400000), totalDays=new Date(cursor.getFullYear(),cursor.getMonth()+1,0).getDate(),monthlyCents=Math.round(Number(after.monthly_rate||0)*100)+Number(after.fsd_monthly_charge_cents||0)+Number(after.premium_connectivity_monthly_charge_cents||0)+Number(after.other_recurring_monthly_charge_cents||0)+(after.insurance_arrangement==='fixed_contribution'?Number(after.insurance_fixed_monthly_contribution_cents||0):0); statement.run(rentalId,start,serviceEnd.toISOString().slice(0,10),(due<cursor?start:due.toISOString().slice(0,10)),Math.round(monthlyCents*days/totalDays)); cursor=new Date(serviceEnd.toISOString().slice(0,10)+"T12:00:00"); }
        }
        const missingInstallments=db.prepare(`SELECT s.* FROM rental_billing_schedule s WHERE s.rental_identification=? AND NOT EXISTS(SELECT 1 FROM rental_installments i WHERE i.rental_identification=s.rental_identification AND i.service_start=s.service_start AND i.service_end=s.service_end) ORDER BY s.due_date,s.identification`).all(rentalId) as any[];
        if(type==='extension'&&missingInstallments.length&&Number.isSafeInteger(Number(req.body.delta_cents))) { const amounts=allocateCentsByWeights(missingInstallments.map((item:any)=>Number(item.amount_cents)),Number(req.body.delta_cents)); for(let index=0;index<missingInstallments.length;index++){db.prepare('UPDATE rental_billing_schedule SET amount_cents=? WHERE identification=?').run(amounts[index],missingInstallments[index].identification);missingInstallments[index].amount_cents=amounts[index];} }
        const insertNewInstallment=db.prepare('INSERT INTO rental_installments(rental_identification,installment_number,service_start,service_end,issue_date,due_date,original_amount_cents) VALUES (?,?,?,?,?,?,?)');
        let nextNumber=Number((db.prepare('SELECT COALESCE(MAX(installment_number),0)+1 AS n FROM rental_installments WHERE rental_identification=?').get(rentalId) as any).n);
        for(const item of missingInstallments) insertNewInstallment.run(rentalId,nextNumber++,item.service_start,item.service_end,item.service_start,item.due_date,item.amount_cents);
        if(type==='extension'&&!missingInstallments.length&&Number(req.body.delta_cents)) { const target:any=db.prepare('SELECT identification FROM rental_installments WHERE rental_identification=? AND status_override!=\'cancelled\' ORDER BY installment_number DESC LIMIT 1').get(rentalId);if(target)db.prepare('INSERT INTO rental_installment_adjustments(installment_identification,effective_date,amount_cents,reason) VALUES (?,?,?,?)').run(target.identification,req.body.effective_date,Number(req.body.delta_cents),reason); }
        if(type==='early_termination'||type==='renewal_or_price_adjustment') {
          const current=installmentsForRental(rentalId).filter((item:any)=>item.status!=='cancelled');
          let difference=Number(after.contract_amount_cents)-current.reduce((sum:number,item:any)=>sum+Number(item.amount_cents),0);
          const targets=type==='early_termination'?current.slice().reverse():current.filter((item:any)=>item.service_end>=req.body.effective_date);
          for(const item of targets) { if(!difference) break; const currentAmount=Number(item.amount_cents); const change=difference<0?Math.max(difference,-currentAmount):difference; if(change) { db.prepare('INSERT INTO rental_installment_adjustments(installment_identification,effective_date,amount_cents,reason) VALUES (?,?,?,?)').run(item.identification,req.body.effective_date,change,`${type}: ${reason}`); difference-=change; } }
          if(difference!==0) throw new Error('Could not reconcile installment totals with the adjusted contract value');
        }
      }
      return adjusted;
    })();
    res.json({...result,summary:rentalPaymentSummary(rentalId)});
  } catch(e:any) { res.status(400).json({error:e.message}); }
});
const assignmentReconciliationPreview = (rentalId:number, rawAssignments:unknown) => {
  const blockers:string[]=[];
  let proposal=rawAssignments;
  try {
    const rental:any=db.prepare('SELECT * FROM rentals WHERE identification=? AND deleted_at IS NULL').get(rentalId);
    if(!rental) return null;
    proposal=validateRentalAssignmentsForSave(rental,rawAssignments,rentalId,false);
  } catch(error:any) { blockers.push(String(error?.message||'Proposed assignment timeline is not available.')); }
  return buildRentalAssignmentReconciliationPreview(db,rentalId,proposal,businessToday(),blockers);
};
type RentalSwitchRequest = {
  switch_date:string; replacement_vehicle_identification:number;
  original_return_odometer_km?:number; replacement_start_odometer_km?:number;
  pricing:RentalSwitchPricing; reason:string; expected_contract_version:number;
};
const switchTimelineFor = (rental:any, request:RentalSwitchRequest) => {
  const ids=new Set((db.prepare('SELECT identification FROM cars').all() as any[]).map((row)=>Number(row.identification)));
  const current=validateVehicleAssignments(rental,rental.vehicle_assignments_json||'[]',ids);
  if(!current.valid) throw new Error(current.error);
  if(!isValidIsoDate(request.switch_date)||request.switch_date<rental.start_date||request.switch_date>=rental.end_date)
    throw new Error('Switch date must be inside the rental period and before its exclusive return date.');
  const replacementId=Number(request.replacement_vehicle_identification);
  if(!Number.isSafeInteger(replacementId)||!ids.has(replacementId)) throw new Error('Choose a vehicle that exists in the fleet.');
  const index=current.assignments.findIndex((a)=>request.switch_date>=a.start_date&&request.switch_date<a.end_date || a.start_date===a.end_date&&request.switch_date===a.start_date);
  if(index<0) throw new Error('Switch date does not fall inside a current vehicle assignment.');
  const source=current.assignments[index];
  if(source.vehicle_identification===replacementId) throw new Error('Choose a different replacement vehicle.');
  const returnKm=request.original_return_odometer_km==null?null:Number(request.original_return_odometer_km);
  const startKm=request.replacement_start_odometer_km==null?null:Number(request.replacement_start_odometer_km);
  for(const [label,value] of [['Original return odometer',returnKm],['Replacement starting odometer',startKm]] as const)
    if(value!=null&&(!Number.isFinite(value)||value<0)) throw new Error(`${label} must be a non-negative kilometre reading.`);
  if(request.switch_date>source.start_date&&(source.kilometres!=null||source.end_km!=null)&&returnKm==null)
    throw new Error('Enter the original vehicle return odometer before splitting a segment that already has a mileage total.');
  const timeline=[...current.assignments.slice(0,index),...(request.switch_date===source.start_date?[]:[{
    ...source,end_date:request.switch_date,end_km:returnKm,
    kilometres:source.start_km!=null&&returnKm!=null?Math.max(0,returnKm-Number(source.start_km)):null,
  }]),{
    vehicle_identification:replacementId,start_date:request.switch_date,end_date:source.end_date,
    start_km:startKm,end_km:null,kilometres:null,
  },...current.assignments.slice(index+1)];
  const normalized=validateVehicleAssignments(rental,timeline,ids);
  if(!normalized.valid) throw new Error(normalized.error);
  return {timeline:normalized.assignments,original_vehicle_identification:source.vehicle_identification,segment_end_date:source.end_date};
};
const rentalSwitchPriceContext = (rental:any, switchDate:string, endDate:string, originalStartDate:string) => {
  const totalDays=Math.max(1,Math.round((Date.parse(`${rental.end_date}T00:00:00Z`)-Date.parse(`${rental.start_date}T00:00:00Z`))/86400000));
  const serviceDays=Math.max(1,Math.round((Date.parse(`${endDate}T00:00:00Z`)-Date.parse(`${switchDate}T00:00:00Z`))/86400000));
  const terms=db.prepare('SELECT switch_date,service_end_date,contract_delta_cents FROM rental_switch_price_terms WHERE rental_identification=? ORDER BY identification').all(Number(rental.identification)) as any[];
  const priorDeltaTotal=terms.reduce((sum,term)=>sum+Number(term.contract_delta_cents||0),0);
  const currentSegmentAdjustmentCents=terms.reduce((sum,term)=>{
    const start=String(term.switch_date)>switchDate?String(term.switch_date):switchDate;
    const end=String(term.service_end_date)<endDate?String(term.service_end_date):endDate;
    const overlap=Math.max(0,Math.round((Date.parse(`${end}T00:00:00Z`)-Date.parse(`${start}T00:00:00Z`))/86400000));
    const termDays=Math.max(1,Math.round((Date.parse(`${term.service_end_date}T00:00:00Z`)-Date.parse(`${term.switch_date}T00:00:00Z`))/86400000));
    return sum+Math.round(Number(term.contract_delta_cents||0)*overlap/termDays);
  },0);
  const originalSegmentDays=Math.max(0,Math.round((Date.parse(`${switchDate}T00:00:00Z`)-Date.parse(`${originalStartDate}T00:00:00Z`))/86400000));
  const originalSegmentAdjustmentCents=terms.reduce((sum,term)=>{
    const start=String(term.switch_date)>originalStartDate?String(term.switch_date):originalStartDate;
    const end=String(term.service_end_date)<switchDate?String(term.service_end_date):switchDate;
    const overlap=Math.max(0,Math.round((Date.parse(`${end}T00:00:00Z`)-Date.parse(`${start}T00:00:00Z`))/86400000));
    const termDays=Math.max(1,Math.round((Date.parse(`${term.service_end_date}T00:00:00Z`)-Date.parse(`${term.switch_date}T00:00:00Z`))/86400000));
    return sum+Math.round(Number(term.contract_delta_cents||0)*overlap/termDays);
  },0);
  const baseWhole=calculateRentalSwitchPrice(rental,rental.start_date,rental.end_date,{mode:'keep_original'}).original_segment_subtotal_cents;
  const retainedChargesCents=Number(rental.contract_amount_cents)-baseWhole-priorDeltaTotal;
  const replacementRetainedChargeShareCents=Math.round(retainedChargesCents*serviceDays/totalDays);
  const originalRetainedChargeShareCents=Math.round(retainedChargesCents*originalSegmentDays/totalDays);
  const originalSegmentBaseCents=Math.round(baseWhole*originalSegmentDays/totalDays);
  return {currentSegmentAdjustmentCents,retainedChargeShareCents:replacementRetainedChargeShareCents,
    originalSegmentSubtotalCents:originalSegmentBaseCents+originalSegmentAdjustmentCents+originalRetainedChargeShareCents};
};
const rentalSwitchInstallmentPlan = (rentalId:number,switchDate:string,serviceEnd:string,deltaCents:number) => {
  const eligible=installmentsForRental(rentalId).filter((row:any)=>row.status!=='cancelled'&&String(row.service_start)<serviceEnd&&String(row.service_end)>switchDate);
  const terms=db.prepare('SELECT service_start_date,service_end_date,amount_cents FROM rental_contract_terms WHERE rental_identification=? ORDER BY identification').all(rentalId) as any[];
  const termAmountWithin=(term:any,rangeStart:string,rangeEnd:string) => {
    const start=Math.max(Date.parse(`${String(term.service_start_date)}T00:00:00Z`),Date.parse(`${rangeStart}T00:00:00Z`));
    const end=Math.min(Date.parse(`${String(term.service_end_date)}T00:00:00Z`),Date.parse(`${rangeEnd}T00:00:00Z`));
    const termStart=Date.parse(`${String(term.service_start_date)}T00:00:00Z`),termEnd=Date.parse(`${String(term.service_end_date)}T00:00:00Z`);
    if(!Number.isFinite(start)||!Number.isFinite(end)||!Number.isFinite(termStart)||!Number.isFinite(termEnd)||termEnd<=termStart||end<=start) return 0;
    let totalWeight=0,overlapWeight=0;
    for(let day=termStart;day<termEnd;day+=86_400_000) {
      const date=new Date(day),daysInMonth=new Date(Date.UTC(date.getUTCFullYear(),date.getUTCMonth()+1,0)).getUTCDate(),weight=1/daysInMonth;
      totalWeight+=weight;
      if(day>=start&&day<end) overlapWeight+=weight;
    }
    return totalWeight?Math.round(Number(term.amount_cents||0)*overlapWeight/totalWeight):0;
  };
  const overlapAmounts=eligible.map((row:any)=>{
    const start=String(row.service_start)>switchDate?String(row.service_start):switchDate;
    const end=String(row.service_end)<serviceEnd?String(row.service_end):serviceEnd;
    if(terms.length) return Math.max(0,terms.reduce((sum:number,term:any)=>sum+termAmountWithin(term,start,end),0));
    const periodDays=Math.max(1,Math.round((Date.parse(`${String(row.service_end)}T00:00:00Z`)-Date.parse(`${String(row.service_start)}T00:00:00Z`))/86400000));
    const overlapDays=Math.max(0,Math.round((Date.parse(`${end}T00:00:00Z`)-Date.parse(`${start}T00:00:00Z`))/86400000));
    return Math.max(0,Math.round(Number(row.amount_cents||0)*overlapDays/periodDays));
  });
  const creditCapacities=eligible.map((row:any,index:number)=>Math.min(Number(row.outstanding_cents||0),overlapAmounts[index]));
  const availableCredit=creditCapacities.reduce((sum:number,amount:number)=>sum+amount,0);
  const applicableDelta=deltaCents<0?-Math.min(-deltaCents,availableCredit):deltaCents;
  if(!eligible.length&&deltaCents<0) return {eligible:[],adjustments:[],createSupplement:false,service_end:serviceEnd,unapplied_credit_cents:-deltaCents};
  if(!eligible.length&&deltaCents>0) return {eligible:[],adjustments:[],createSupplement:true,service_end:serviceEnd};
  const weights=deltaCents<0?creditCapacities:overlapAmounts;
  const amounts=allocateCentsByWeights(weights,Math.abs(applicableDelta));
  return {eligible,adjustments:amounts.map((amount,index)=>({installment_identification:Number(eligible[index].identification),amount_cents:Math.sign(deltaCents)*amount})).filter((row)=>row.amount_cents!==0),createSupplement:false,service_end:serviceEnd,
    unapplied_credit_cents:Math.max(0,-deltaCents-availableCredit)};
};
const applyRentalSwitchInstallmentPlan = (rental:any,switchDate:string,plan:any,deltaCents:number,reason:string) => {
  if(rental.rental_type!=='monthly'||!deltaCents) return;
  if(plan.createSupplement) {
    const next=Number((db.prepare('SELECT COALESCE(MAX(installment_number),0)+1 AS n FROM rental_installments WHERE rental_identification=?').get(Number(rental.identification)) as any).n);
    db.prepare('INSERT INTO rental_installments(rental_identification,installment_number,service_start,service_end,issue_date,due_date,original_amount_cents) VALUES (?,?,?,?,?,?,?)')
      .run(Number(rental.identification),next,switchDate,String(plan.service_end||rental.end_date),businessToday(),switchDate,deltaCents);
    return;
  }
  for(const row of plan.adjustments) {
    db.prepare('INSERT INTO rental_installment_adjustments(installment_identification,effective_date,amount_cents,reason) VALUES (?,?,?,?)')
      .run(row.installment_identification,switchDate,row.amount_cents,`Vehicle switch pricing: ${reason}`);
    const installment:any=db.prepare('SELECT service_start,service_end FROM rental_installments WHERE identification=?').get(row.installment_identification);
    db.prepare('UPDATE rental_billing_schedule SET amount_cents=amount_cents+? WHERE rental_identification=? AND service_start=? AND service_end=?')
      .run(row.amount_cents,Number(rental.identification),installment.service_start,installment.service_end);
  }
};
const rentalSwitchPreview = (rentalId:number,request:RentalSwitchRequest) => {
  const rental:any=db.prepare('SELECT * FROM rentals WHERE identification=? AND deleted_at IS NULL').get(rentalId);
  if(!rental) return null;
  const blockers:string[]=[];
  let proposed:any[]=[];
  let originalVehicleId:number|null=null;
  let segmentEnd=rental.end_date;
  let price:any=null;
  let availabilityError:string|null=null;
  try {
    if(Number(request.expected_contract_version)!==Number(rental.contract_version||1)) throw new Error('Rental contract changed; reload the rental before previewing this switch.');
    if(rental.contract_amount_cents==null||!Number.isSafeInteger(Number(rental.contract_amount_cents))) throw new Error('Confirm the existing rental contract amount before switching vehicles.');
    if(String(request.reason||'').trim().length<8) throw new Error('Explain the agreed vehicle-switch price and reason (at least 8 characters).');
    const split=switchTimelineFor(rental,request); proposed=split.timeline; originalVehicleId=split.original_vehicle_identification; segmentEnd=split.segment_end_date;
    const validation=validateRentalAssignmentsForSave(rental,proposed,rentalId,false);
    const originalStart=proposed.find((assignment:any)=>assignment.vehicle_identification===split.original_vehicle_identification&&assignment.end_date===request.switch_date)?.start_date||request.switch_date;
    const context=rentalSwitchPriceContext(rental,request.switch_date,segmentEnd,originalStart);
    price=calculateRentalSwitchPrice(rental,request.switch_date,segmentEnd,request.pricing,context);
    if(Number(rental.contract_amount_cents)+price.contract_delta_cents<0) throw new Error('Revised contract total cannot be negative.');
    if(price.contract_delta_cents<0&&rental.rental_type==='monthly') rentalSwitchInstallmentPlan(rentalId,request.switch_date,segmentEnd,price.contract_delta_cents);
    if(price.contract_delta_cents>0&&rental.rental_type==='monthly') rentalSwitchInstallmentPlan(rentalId,request.switch_date,segmentEnd,price.contract_delta_cents);
    if(validation!==JSON.stringify(proposed)) proposed=JSON.parse(validation);
  } catch(error:any) { availabilityError=String(error?.message||'The replacement vehicle is not available for this period.'); blockers.push(availabilityError); }
  let assignmentPreview:any=null;
  if(proposed.length) {
    assignmentPreview=buildRentalAssignmentReconciliationPreview(db,rentalId,JSON.stringify(proposed),businessToday());
    for(const blocker of assignmentPreview.blockers||[]) if(!String(blocker).includes('would alter monthly rental revenue totals')) blockers.push(blocker);
  }
  let plan:any=null;
  try { if(price&&rental.rental_type==='monthly') plan=rentalSwitchInstallmentPlan(rentalId,request.switch_date,segmentEnd,price.contract_delta_cents); }
  catch(error:any) { if(!blockers.includes(error.message)) blockers.push(error.message); }
  const paid=rentalPaymentSummary(rentalId);
  const revised=price?Number(rental.contract_amount_cents)+Number(price.contract_delta_cents):Number(rental.contract_amount_cents);
  const openBlocks=db.prepare("SELECT identification,vehicle_identification,block_type,start_date,end_date,title FROM fleet_availability_blocks WHERE status='active' ORDER BY identification").all();
  const payments=db.prepare('SELECT identification,payment_type,amount_cents,transaction_date,status FROM rental_payments WHERE rental_identification=? ORDER BY identification').all(rentalId);
  const otherRentals=db.prepare('SELECT identification,vehicle_identification,start_date,end_date,vehicle_assignments_json FROM rentals WHERE deleted_at IS NULL AND identification!=? ORDER BY identification').all(rentalId);
  const terms=db.prepare('SELECT * FROM rental_switch_price_terms WHERE rental_identification=? ORDER BY identification').all(rentalId);
  const effectivePriorTerm=terms.filter((term:any)=>String(term.switch_date)<=request.switch_date&&request.switch_date<String(term.service_end_date)).at(-1) as any;
  const originalPricingMode=effectivePriorTerm?.pricing_mode||(rental.rental_type==='monthly'?'monthly':rental.use_weekly_package?'weekly':'daily');
  const originalRateCents=effectivePriorTerm?.rate_cents==null
    ? (originalPricingMode==='monthly'?Math.round(Number(rental.monthly_rate||0)*100):originalPricingMode==='weekly'?Math.round(Number(rental.weekly_rate||0)*100):originalPricingMode==='daily'?Math.round(Number(rental.daily_rate||0)*100):null)
    : Number(effectivePriorTerm.rate_cents);
  const result={rental_identification:rentalId,switch_date:request.switch_date,original_vehicle_identification:originalVehicleId,
    replacement_vehicle_identification:Number(request.replacement_vehicle_identification),original_segment_start_date:proposed.find((a)=>a.vehicle_identification===originalVehicleId&&a.end_date===request.switch_date)?.start_date||request.switch_date,
    original_segment_end_date:request.switch_date,replacement_segment_start_date:request.switch_date,replacement_segment_end_date:segmentEnd,
    original_pricing_mode:originalPricingMode,original_rate_basis:originalPricingMode,
    original_rate_cents:originalRateCents,
    replacement_rate_cents:price?.rate_cents??null,
    proposed_vehicle_assignments:proposed,pricing:request.pricing,original_segment_subtotal_cents:price?.original_segment_subtotal_cents??null,
    replacement_segment_subtotal_cents:price?.replacement_segment_subtotal_cents??null,rate_cents:price?.rate_cents??null,
    requires_confirmation:true,
    previous_contract_total_cents:rental.contract_amount_cents==null?null:Number(rental.contract_amount_cents),revised_contract_total_cents:Number.isSafeInteger(revised)?revised:null,
    contract_delta_cents:price?.contract_delta_cents??null,total_received_cents:paid.total_received_cents,total_refunded_cents:paid.total_refunded_cents,
    previous_balance_cents:paid.remaining_balance_cents,updated_balance_cents:price&&paid.net_received_cents!=null?Math.max(0,revised-Number(paid.net_received_cents)):paid.remaining_balance_cents,
    updated_overpaid_cents:price&&paid.net_received_cents!=null?Math.max(0,Number(paid.net_received_cents)-revised):paid.overpaid_cents,
    availability:{available:!availabilityError,conflicts:availabilityError?[availabilityError]:[]},
    monthly_installment_adjustments:plan?.adjustments||[],unapplied_monthly_credit_cents:plan?.unapplied_credit_cents||0,
    unchanged_charges_note:'Existing mileage, insurance, tax, platform fees, and one-off charges are left unchanged; only the agreed base segment price changes.',
    blockers:[...new Set(blockers)],expected_contract_version:Number(rental.contract_version||1)};
  const preview_hash=createHash('sha256').update(JSON.stringify({request,result,rental,assignments:rental.vehicle_assignments_json,
    payments,terms,openBlocks,otherRentals,assignmentPreview})).digest('hex');
  return {...result,preview_hash};
};
const parseRentalSwitchRequest = (body:any,confirm=false):RentalSwitchRequest => {
  const allowed=new Set(['switch_date','replacement_vehicle_identification','original_return_odometer_km','replacement_start_odometer_km','pricing','reason','expected_contract_version',...(confirm?['preview_hash','confirm_contract_change']:[])]);
  if(!body||typeof body!=='object'||Object.keys(body).some((key)=>!allowed.has(key))) throw new Error('Vehicle switch request contains unsupported fields.');
  if(confirm&&(body.confirm_contract_change!==true||!/^[a-f0-9]{64}$/.test(String(body.preview_hash||'')))) throw new Error('Confirm the displayed contract change using its current preview.');
  const pricing=body.pricing;
  if(!pricing||typeof pricing!=='object'||Array.isArray(pricing)||!rentalSwitchPricingModes.includes(pricing.mode)) throw new Error('Choose a supported vehicle-switch pricing option.');
  if(Object.keys(pricing).some((key)=>!['mode','rate_cents','adjustment_cents'].includes(key))) throw new Error('Pricing request contains unsupported fields.');
  if(!Number.isSafeInteger(Number(body.expected_contract_version))||Number(body.expected_contract_version)<1) throw new Error('Expected contract version is invalid.');
  return {switch_date:String(body.switch_date||''),replacement_vehicle_identification:Number(body.replacement_vehicle_identification),
    original_return_odometer_km:body.original_return_odometer_km==null?undefined:Number(body.original_return_odometer_km),
    replacement_start_odometer_km:body.replacement_start_odometer_km==null?undefined:Number(body.replacement_start_odometer_km),
    pricing:pricing as RentalSwitchPricing,reason:String(body.reason||''),expected_contract_version:Number(body.expected_contract_version)};
};
app.post('/api/rentals/:identification/switch/preview',(req,res)=>{
  const rentalId=Number(req.params.identification);
  if(!Number.isSafeInteger(rentalId)||rentalId<=0) return res.status(400).json({error:'Rental ID is invalid.'});
  try { requireRole('manager'); } catch(error:any) { return res.status(403).json({error:error.message}); }
  try {
    const input=parseRentalSwitchRequest(req.body,false);
    const preview=rentalSwitchPreview(rentalId,input);
    if(!preview) return res.status(404).json({error:'Rental not found.'});
    return res.json(preview);
  } catch(error:any) { return res.status(400).json({error:error.message}); }
});
app.post('/api/rentals/:identification/switch/confirm',(req,res)=>{
  const rentalId=Number(req.params.identification);
  if(!Number.isSafeInteger(rentalId)||rentalId<=0) return res.status(400).json({error:'Rental ID is invalid.'});
  try { requireRole('manager'); } catch(error:any) { return res.status(403).json({error:error.message}); }
  try {
    const input=parseRentalSwitchRequest(req.body,true), previewHash=String(req.body.preview_hash);
    const result=db.transaction(()=>{
      const replay:any=db.prepare('SELECT result_payload FROM rental_switch_price_terms WHERE rental_identification=? AND preview_hash=?').get(rentalId,previewHash);
      if(replay?.result_payload) return {...JSON.parse(replay.result_payload),replayed:true};
      const preview:any=rentalSwitchPreview(rentalId,input);
      if(!preview) { const error:any=new Error('Rental not found.'); error.statusCode=404; throw error; }
      if(preview.preview_hash!==previewHash) { const error:any=new Error('Rental, payments, availability, or pricing changed after preview. Generate a fresh preview.'); error.statusCode=409; throw error; }
      if(preview.blockers.length||!preview.availability.available) { const error:any=new Error(`Vehicle switch cannot be confirmed: ${preview.blockers.join(' ')||preview.availability.conflicts.join(' ')}`); error.statusCode=409; throw error; }
      const before:any=db.prepare('SELECT * FROM rentals WHERE identification=? AND deleted_at IS NULL').get(rentalId);
      if(!before) { const error:any=new Error('Rental not found.'); error.statusCode=404; throw error; }
      if(before.contract_amount_cents==null||!Number.isSafeInteger(Number(before.contract_amount_cents))) { const error:any=new Error('Confirm the existing rental contract amount before switching vehicles.'); error.statusCode=409; throw error; }
      const assignmentPreview=buildRentalAssignmentReconciliationPreview(db,rentalId,JSON.stringify(preview.proposed_vehicle_assignments),businessToday());
      if(!assignmentPreview) { const error:any=new Error('Vehicle assignment preview is no longer available. Refresh and try again.'); error.statusCode=409; throw error; }
      const blockers=(assignmentPreview.blockers||[]).filter((row:string)=>!String(row).includes('would alter monthly rental revenue totals'));
      if(blockers.length) { const error:any=new Error(`Vehicle switch cannot safely reclassify linked accounting: ${blockers.join(' ')}`); error.statusCode=409; throw error; }
      const journalStart=Number((db.prepare('SELECT COALESCE(MAX(identification),0) AS id FROM journal_entries').get() as any).id);
      let updated:any;
      const delta=Number(preview.contract_delta_cents);
      db.prepare('UPDATE rentals SET vehicle_identification=?,vehicle_assignments_json=? WHERE identification=?')
        .run(Number(preview.proposed_vehicle_assignments[0].vehicle_identification),JSON.stringify(preview.proposed_vehicle_assignments),rentalId);
      const current:any=db.prepare('SELECT * FROM rentals WHERE identification=?').get(rentalId);
      if(delta) updated=appendRentalSwitchContractAdjustment(db,{rental_identification:rentalId,effective_date:input.switch_date,delta_cents:delta,
        service_end_date:String(preview.replacement_segment_end_date),
        reason:`Vehicle switch (${input.pricing.mode}): ${input.reason}`});
      else {
        db.prepare('UPDATE rentals SET contract_version=contract_version+1 WHERE identification=?').run(rentalId);
        updated=db.prepare('SELECT * FROM rentals WHERE identification=?').get(rentalId);
      }
      const installmentPlan=rentalSwitchInstallmentPlan(rentalId,input.switch_date,String(preview.replacement_segment_end_date),delta);
      applyRentalSwitchInstallmentPlan(updated,input.switch_date,installmentPlan,delta,input.reason);
      for(const assignment of assignmentPreview.linked_expense_assignments||[]) {
        if(assignment.target_vehicle_identification==null||assignment.target_vehicle_identification===assignment.current_vehicle_identification) continue;
        const prior:any=db.prepare('SELECT * FROM expenses WHERE identification=?').get(Number(assignment.expense_identification));
        if(!prior) throw new Error(`Linked expense #${assignment.expense_identification} disappeared during switch confirmation.`);
        db.prepare('UPDATE expenses SET vehicle_identification=? WHERE identification=?').run(Number(assignment.target_vehicle_identification),Number(assignment.expense_identification));
        const next:any=db.prepare('SELECT * FROM expenses WHERE identification=?').get(Number(assignment.expense_identification));
        db.prepare("INSERT INTO source_record_audit(source_type,source_identification,action,previous_payload,new_payload,reason) VALUES ('expenses',?,'updated',?,?,?)")
          .run(Number(assignment.expense_identification),JSON.stringify(prior),JSON.stringify(next),`Vehicle switch for rental #${rentalId}: ${input.reason}`);
      }
      postRentalAssignmentExpenseReclassification(db,{rental_identification:rentalId,entity_identification:Number(updated.entity_identification),
        contract_version:Number(updated.contract_version||1),expense_by_month:assignmentPreview.expense_by_month||[],idempotency_key:`rental-switch:${rentalId}:${previewHash}`,reason:input.reason});
      updated=db.prepare('SELECT * FROM rentals WHERE identification=?').get(rentalId);
      postRentalRecognitionThrough(db,updated,businessToday());
      const previousPayments=rentalPaymentSummary(rentalId);
      const termResult=db.prepare(`INSERT INTO rental_switch_price_terms(rental_identification,contract_version,switch_date,original_vehicle_identification,replacement_vehicle_identification,service_end_date,pricing_mode,rate_cents,adjustment_cents,original_segment_subtotal_cents,replacement_segment_subtotal_cents,contract_delta_cents,reason,preview_hash,actor_name,actor_role)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(rentalId,Number(updated.contract_version||1),input.switch_date,Number(preview.original_vehicle_identification),Number(preview.replacement_vehicle_identification),String(preview.replacement_segment_end_date),input.pricing.mode,
          input.pricing.rate_cents==null?null:Number(input.pricing.rate_cents),input.pricing.adjustment_cents==null?null:Number(input.pricing.adjustment_cents),Number(preview.original_segment_subtotal_cents),Number(preview.replacement_segment_subtotal_cents),delta,input.reason,previewHash,actorName,actorRole);
      db.prepare('INSERT INTO rental_adjustments(rental_identification,effective_date,adjustment_type,amount_cents,details,actor_name,actor_role) VALUES (?,?,?,?,?,?,?)')
        .run(rentalId,input.switch_date,'vehicle_switch_price',delta,JSON.stringify({pricing:input.pricing,original_segment_subtotal_cents:preview.original_segment_subtotal_cents,
          replacement_segment_subtotal_cents:preview.replacement_segment_subtotal_cents,preview_hash:previewHash}),actorName,actorRole);
      db.prepare('INSERT INTO rental_contract_events(rental_identification,event_type,effective_date,previous_payload,new_payload,reason,actor_name,actor_role) VALUES (?,?,?,?,?,?,?,?)')
        .run(rentalId,'vehicle_switch',input.switch_date,JSON.stringify(before),JSON.stringify(updated),input.reason,actorName,actorRole);
      db.prepare('INSERT INTO rental_authorization_audit(actor_name,actor_role,action,rental_identification,previous_payload,new_payload,reason) VALUES (?,?,\'vehicle_switch_confirmed\',?,?,?,?)')
        .run(actorName,actorRole,rentalId,JSON.stringify(before),JSON.stringify({rental:updated,preview,paid_before:previousPayments}),input.reason);
      db.prepare("INSERT INTO source_record_audit(source_type,source_identification,action,previous_payload,new_payload,reason) VALUES ('rental',?,'updated',?,?,?)")
        .run(rentalId,JSON.stringify(before),JSON.stringify(updated),`Vehicle switch: ${input.reason}`);
      const journalIds=(db.prepare('SELECT identification FROM journal_entries WHERE identification>? ORDER BY identification').all(journalStart) as any[]).map((row)=>Number(row.identification));
      const response={rental:updated,preview,summary:rentalPaymentSummary(rentalId),installments:installmentsForRental(rentalId),journal_entry_identifications:journalIds,replayed:false};
      db.prepare('UPDATE rental_switch_price_terms SET result_payload=? WHERE identification=?').run(JSON.stringify(response),Number(termResult.lastInsertRowid));
      return response;
    })();
    return res.json(result);
  } catch(error:any) { return res.status(Number(error?.statusCode)||400).json({error:error.message}); }
});
app.post('/api/rentals/:identification/assignment-reconciliation/preview', (req,res) => {
  const rentalId=Number(req.params.identification);
  if(!Number.isSafeInteger(rentalId)||rentalId<=0) return res.status(400).json({error:'Rental ID is invalid.'});
  try { requireRole('manager'); } catch(error:any) { return res.status(403).json({error:error.message}); }
  if(!req.body||typeof req.body.vehicle_assignments_json!=='string'||req.body.vehicle_assignments_json.length>50000||Object.keys(req.body).some((key)=>key!=='vehicle_assignments_json'))
    return res.status(400).json({error:'Preview requires only a vehicle_assignments_json string.'});
  const preview=assignmentReconciliationPreview(rentalId,req.body.vehicle_assignments_json);
  if(!preview) return res.status(404).json({error:'Rental not found.'});
  return res.json(preview);
});
app.post('/api/rentals/:identification/assignment-reconciliation/decision', (req,res) => {
  const rentalId=Number(req.params.identification), body=req.body||{};
  if(!Number.isSafeInteger(rentalId)||rentalId<=0) return res.status(400).json({error:'Rental ID is invalid.'});
  try { requireRole('manager'); } catch(error:any) { return res.status(403).json({error:error.message}); }
  const decision=String(body.decision||''), rawAssignments=body.vehicle_assignments_json;
  const previewHash=String(body.preview_hash||''), idempotencyKey=String(body.idempotency_key||''), reason=String(body.reason||'').trim();
  const allowedKeys=new Set(['decision','vehicle_assignments_json','preview_hash','idempotency_key','reason']);
  if(Object.keys(body).some((key)=>!allowedKeys.has(key))||!['approve','reject'].includes(decision)||typeof rawAssignments!=='string'||rawAssignments.length>50000||!/^[a-f0-9]{64}$/.test(previewHash)||!idempotencyKey||idempotencyKey.length>120||reason.length<8||reason.length>1000)
    return res.status(400).json({error:'Enter a valid decision, assignment timeline, preview hash, idempotency key, and reason (at least 8 characters).'});
  const requestHash=createHash('sha256').update(JSON.stringify({rentalId,decision,rawAssignments,previewHash,reason})).digest('hex');
  try {
    const result=db.transaction(()=>{
      const replay:any=db.prepare('SELECT request_hash,result_payload FROM rental_assignment_reconciliation_actions WHERE idempotency_key=?').get(idempotencyKey);
      if(replay) {
        if(replay.request_hash!==requestHash) { const error:any=new Error('Idempotency key was already used for a different reconciliation decision.'); error.statusCode=409; throw error; }
        return { ...JSON.parse(replay.result_payload), replayed:true };
      }
      const preview=assignmentReconciliationPreview(rentalId,rawAssignments);
      if(!preview) { const error:any=new Error('Rental not found.'); error.statusCode=404; throw error; }
      if(preview.preview_hash!==previewHash) { const error:any=new Error('Rental or posted accounting changed after preview. Generate a fresh preview and try again.'); error.statusCode=409; throw error; }
      if(decision==='approve'&&preview.blockers.length) { const error:any=new Error(`Reconciliation cannot be approved: ${preview.blockers.join(' ')}`); error.statusCode=409; throw error; }
      const rental:any=db.prepare('SELECT * FROM rentals WHERE identification=? AND deleted_at IS NULL').get(rentalId);
      if(!rental) { const error:any=new Error('Rental not found.'); error.statusCode=404; throw error; }
      let updated=rental;
      const updatedLinkedExpenses:any[]=[];
      if(decision==='approve') {
        const normalizedJson=JSON.stringify(preview.proposed_assignments);
        db.prepare('UPDATE rentals SET vehicle_assignments_json=? WHERE identification=?').run(normalizedJson,rentalId);
        updated=db.prepare('SELECT * FROM rentals WHERE identification=?').get(rentalId) as any;
        postRentalAssignmentRevenueReclassification(db,{rental_identification:rentalId,entity_identification:Number(updated.entity_identification),
          contract_version:Number(updated.contract_version||1),by_month:preview.by_month,idempotency_key:idempotencyKey,reason});
        for(const assignment of preview.linked_expense_assignments) {
          if(assignment.target_vehicle_identification==null||assignment.target_vehicle_identification===assignment.current_vehicle_identification) continue;
          const beforeExpense:any=db.prepare('SELECT * FROM expenses WHERE identification=?').get(assignment.expense_identification);
          if(!beforeExpense) throw new Error(`Linked expense #${assignment.expense_identification} was not found during approval.`);
          db.prepare('UPDATE expenses SET vehicle_identification=? WHERE identification=?').run(assignment.target_vehicle_identification,assignment.expense_identification);
          const afterExpense:any=db.prepare('SELECT * FROM expenses WHERE identification=?').get(assignment.expense_identification);
          db.prepare("INSERT INTO source_record_audit(source_type,source_identification,action,previous_payload,new_payload,reason) VALUES ('expenses',?,'updated',?,?,?)")
            .run(assignment.expense_identification,JSON.stringify(beforeExpense),JSON.stringify(afterExpense),`Approved vehicle assignment reconciliation for rental #${rentalId}: ${reason}`);
          updatedLinkedExpenses.push({previous:beforeExpense,updated:afterExpense});
        }
        postRentalAssignmentExpenseReclassification(db,{rental_identification:rentalId,entity_identification:Number(updated.entity_identification),
          contract_version:Number(updated.contract_version||1),expense_by_month:preview.expense_by_month,idempotency_key:idempotencyKey,reason});
        updated=db.prepare('SELECT * FROM rentals WHERE identification=?').get(rentalId) as any;
      }
      const newJournalIds=decision==='approve'?(db.prepare("SELECT identification FROM journal_entries WHERE source_type='rental_assignment_reconciliation' AND source_identification=? AND idempotency_key LIKE ? ORDER BY identification").all(rentalId,`rental-assignment-reconciliation:${rentalId}:${idempotencyKey}:%`) as {identification:number}[]).map((row)=>Number(row.identification)):[];
      db.prepare('INSERT INTO rental_authorization_audit(actor_name,actor_role,action,rental_identification,previous_payload,new_payload,reason) VALUES (?,?,?,?,?,?,?)')
        .run(actorName,actorRole,decision==='approve'?'assignment_reconciliation_approved':'assignment_reconciliation_rejected',rentalId,JSON.stringify(rental),JSON.stringify({decision,proposed_assignments:preview.proposed_assignments,preview_hash:preview.preview_hash,updated_rental:decision==='approve'?updated:null,updated_linked_expenses:updatedLinkedExpenses}),reason);
      if(decision==='approve') db.prepare("INSERT INTO source_record_audit(source_type,source_identification,action,previous_payload,new_payload,reason) VALUES ('rental',?,'updated',?,?,?)")
        .run(rentalId,JSON.stringify(rental),JSON.stringify(updated),`Approved assignment reconciliation: ${reason}`);
      const response={decision,rental:updated,preview,journal_entry_identifications:newJournalIds,replayed:false};
      db.prepare(`INSERT INTO rental_assignment_reconciliation_actions(rental_identification,idempotency_key,request_hash,preview_hash,decision,reason,preview_payload,result_payload)
        VALUES (?,?,?,?,?,?,?,?)`).run(rentalId,idempotencyKey,requestHash,previewHash,decision,reason,JSON.stringify(preview),JSON.stringify(response));
      return response;
    })();
    return res.json(result);
  } catch(error:any) { return res.status(Number(error?.statusCode)||400).json({error:error.message}); }
});
app.post('/api/rentals/:identification/payments', (req,res) => {
  const rentalId=Number(req.params.identification);
  const body={...req.body,rental_identification:rentalId};
  try {
    requireRole('manager');
    const saved=db.transaction(() => {const payment:any=recordRentalPayment(db,body);const rental:any=db.prepare('SELECT rental_type FROM rentals WHERE identification=?').get(rentalId);if(rental?.rental_type==='monthly'&&body.status!=='pending')allocateReceipt(Number(payment.identification),rentalId);return payment;})();
    res.json({payment:saved,summary:rentalPaymentSummary(rentalId),installments:installmentsForRental(rentalId)});
  } catch(e:any) { res.status(400).json({error:e.message}); }
});
app.post('/api/rentals/:rentalId/payments/:paymentId/void', (req,res) => {
  const rentalId=Number(req.params.rentalId),paymentId=Number(req.params.paymentId);
  const payment=db.prepare('SELECT * FROM rental_payments WHERE identification=? AND rental_identification=?').get(paymentId,rentalId) as any;
  if(!payment) return res.status(404).json({error:'Payment not found'});
  const reason=String(req.body?.reason||'').trim();
  if(!reason) return res.status(400).json({error:'Enter a reason for voiding this payment'});
  try {
    db.transaction(() => {
      requireRole('manager');
      reverseActiveSourceJournals(db,'rental_payment',paymentId,businessToday(),reason);
      db.prepare("UPDATE rental_payments SET status='void' WHERE identification=?").run(paymentId);
      db.prepare('INSERT INTO rental_authorization_audit(actor_name,actor_role,action,rental_identification,previous_payload,new_payload,reason) VALUES (?,?,\'payment_void\',?,?,?,?)').run(actorName,actorRole,rentalId,JSON.stringify(payment),JSON.stringify({...payment,status:'void'}),reason);
    })();
    res.json({ok:true,summary:rentalPaymentSummary(rentalId)});
  } catch(e:any) { res.status(400).json({error:e.message}); }
});
app.post('/api/rentals/:rentalId/payments/:paymentId/split-rental-and-deposit', (req,res) => {
  const rentalId=Number(req.params.rentalId),paymentId=Number(req.params.paymentId),body=req.body||{};
  const rentalAmount=Number(body.rental_amount_cents),depositAmount=Number(body.deposit_amount_cents);
  const idempotencyKey=String(body.idempotency_key||'').trim(),reason=String(body.reason||'').trim();
  if(!Number.isSafeInteger(rentalId)||!Number.isSafeInteger(paymentId)||rentalId<=0||paymentId<=0||
      !Number.isSafeInteger(rentalAmount)||rentalAmount<=0||!Number.isSafeInteger(depositAmount)||depositAmount<=0||
      !idempotencyKey||idempotencyKey.length>100||reason.length<8||reason.length>1000)
    return res.status(400).json({error:'Provide positive rental and deposit amounts, an idempotency key, and a correction reason.'});
  const requestHash=createHash('sha256').update(JSON.stringify({rentalId,paymentId,rentalAmount,depositAmount,reason})).digest('hex');
  try {
    const result=db.transaction(()=>{
      requireRole('manager');
      const replay:any=db.prepare('SELECT request_hash,new_payload FROM rental_receipt_split_actions WHERE idempotency_key=?').get(idempotencyKey);
      if(replay) {
        if(replay.request_hash!==requestHash) { const error:any=new Error('This split key was already used for different correction details.');error.statusCode=409;throw error; }
        const saved=JSON.parse(replay.new_payload),currentRental:any=db.prepare('SELECT * FROM rentals WHERE identification=?').get(rentalId);
        return {...saved,rental:currentRental,deposit_fields_after:{deposit_collected:Number(currentRental?.deposit_collected||0),deposit_returned:Number(currentRental?.deposit_returned||0)},replayed:true};
      }
      const original:any=db.prepare('SELECT * FROM rental_payments WHERE identification=? AND rental_identification=?').get(paymentId,rentalId);
      if(!original||original.status!=='posted'||original.payment_type!=='rental_receipt') { const error:any=new Error('Choose the existing posted rental receipt being split.');error.statusCode=409;throw error; }
      if(rentalAmount+depositAmount!==Number(original.amount_cents)) { const error:any=new Error('Rental and deposit portions must equal the original receipt exactly.');error.statusCode=409;throw error; }
      if(db.prepare("SELECT 1 FROM rental_payments WHERE rental_identification=? AND payment_type IN ('deposit_receipt','deposit_refund','deposit_retained') AND status!='void' LIMIT 1").get(rentalId)) { const error:any=new Error('Existing active deposit transactions exist. Reconcile deposit history before splitting this receipt.');error.statusCode=409;throw error; }
      const rental:any=db.prepare('SELECT * FROM rentals WHERE identification=? AND deleted_at IS NULL').get(rentalId);
      if(!rental) throw new Error('Rental was not found');
      const before=JSON.stringify({rental,original_payment:original});
      reverseActiveSourceJournals(db,'rental_payment',paymentId,businessToday(),reason);
      db.prepare("UPDATE rental_payments SET status='void',void_reason=? WHERE identification=? AND status='posted'").run(`Split into rental and deposit receipts: ${reason}`,paymentId);
      const common={rental_identification:rentalId,entity_identification:original.entity_identification,transaction_date:original.transaction_date,payment_method:original.payment_method,transaction_reference:original.transaction_reference,financial_account_identification:original.financial_account_identification,status:'posted'};
      const rentalPayment=recordRentalPayment(db,{...common,payment_type:'rental_receipt',amount_cents:rentalAmount,idempotency_key:`${idempotencyKey}:rental`,notes:`Rental portion of original payment #${paymentId}; classification correction, no additional cash. ${reason}`});
      allocateReceipt(Number(rentalPayment.identification),rentalId);
      const depositPayment=recordRentalPayment(db,{...common,payment_type:'deposit_receipt',amount_cents:depositAmount,idempotency_key:`${idempotencyKey}:deposit`,notes:`Refundable deposit portion of original payment #${paymentId}; classification correction, no additional cash. ${reason}`});
      const depositBefore={deposit_collected:rental.deposit_collected,deposit_returned:rental.deposit_returned};
      db.prepare('UPDATE rentals SET deposit_collected=?,deposit_returned=0 WHERE identification=?').run(depositAmount/100,rentalId);
      const updatedRental=db.prepare('SELECT * FROM rentals WHERE identification=?').get(rentalId);
      const next={rental_payment:rentalPayment,deposit_payment:depositPayment,original_payment_identification:paymentId,net_cash_change_cents:0,deposit_fields_before:depositBefore,deposit_fields_after:{deposit_collected:depositAmount/100,deposit_returned:0},rental:updatedRental};
      const action=db.prepare(`INSERT INTO rental_receipt_split_actions(rental_identification,original_payment_identification,rental_payment_identification,deposit_payment_identification,idempotency_key,request_hash,previous_payload,new_payload,reason,actor_name,actor_role)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(rentalId,paymentId,Number(rentalPayment.identification),Number(depositPayment.identification),idempotencyKey,requestHash,before,JSON.stringify(next),reason,actorName,actorRole);
      db.prepare('INSERT INTO rental_authorization_audit(actor_name,actor_role,action,rental_identification,previous_payload,new_payload,reason) VALUES (?,?,\'payment_split\',?,?,?,?)').run(actorName,actorRole,rentalId,before,JSON.stringify(next),reason);
      db.prepare('INSERT INTO source_record_audit(source_type,source_identification,action,previous_payload,new_payload,reason) VALUES (\'rental_receipt_split\',?,\'created\',?,?,?)').run(Number(action.lastInsertRowid),before,JSON.stringify(next),reason);
      return {...next,replayed:false};
    })();
    res.json(result);
  } catch(e:any) { res.status(Number(e?.statusCode)||400).json({error:e.message}); }
});
app.post('/api/rentals/:rentalId/assignment-balance-reconciliation', (req,res) => {
  const rentalId=Number(req.params.rentalId),body=req.body||{};
  const fromVehicle=Number(body.from_vehicle_identification),toVehicle=Number(body.to_vehicle_identification);
  const expectedDeferred=Number(body.expected_from_deferred_cents),expectedReceivable=Number(body.expected_to_receivable_cents),expectedTargetDeferred=Number(body.expected_to_deferred_cents);
  const idempotencyKey=String(body.idempotency_key||'').trim(),reason=String(body.reason||'').trim();
  if(!Number.isSafeInteger(rentalId)||rentalId<=0||!Number.isSafeInteger(fromVehicle)||!Number.isSafeInteger(toVehicle)||fromVehicle<=0||toVehicle<=0||fromVehicle===toVehicle||
    ![expectedDeferred,expectedReceivable,expectedTargetDeferred].every(value=>Number.isSafeInteger(value)&&value>=0)||!idempotencyKey||idempotencyKey.length>120||reason.length<8||reason.length>1000)
    return res.status(400).json({error:'Provide distinct vehicles, exact expected whole-cent balances, an idempotency key, and a correction reason.'});
  const requestHash=createHash('sha256').update(JSON.stringify({rentalId,fromVehicle,toVehicle,expectedDeferred,expectedReceivable,expectedTargetDeferred,reason})).digest('hex');
  try {
    const result=db.transaction(()=>{
      requireRole('manager');
      const replay:any=db.prepare('SELECT request_hash,new_payload FROM rental_assignment_balance_reconciliation_actions WHERE idempotency_key=?').get(idempotencyKey);
      if(replay) {
        if(replay.request_hash!==requestHash) { const error:any=new Error('This assignment balance key was already used for different correction details.');error.statusCode=409;throw error; }
        return {...JSON.parse(replay.new_payload),replayed:true};
      }
      const rental:any=db.prepare('SELECT * FROM rentals WHERE identification=? AND deleted_at IS NULL').get(rentalId);
      if(!rental||rental.accounting_review_status!=='confirmed'||!rental.entity_identification) throw new Error('A confirmed rental entity and assignment are required before reclassifying receivables or deferred revenue.');
      const vehicleExists=(id:number)=>!!db.prepare('SELECT 1 FROM cars WHERE identification=? AND deleted_at IS NULL').get(id);
      if(!vehicleExists(fromVehicle)||!vehicleExists(toVehicle)) throw new Error('Both assigned vehicles must exist and be active.');
      const assignmentValidation=validateVehicleAssignments(rental,rental.vehicle_assignments_json||'[]',new Set((db.prepare('SELECT identification FROM cars WHERE deleted_at IS NULL').all() as any[]).map(row=>Number(row.identification))));
      if(!assignmentValidation.valid||!assignmentValidation.assignments.some((item:any)=>Number(item.vehicle_identification)===fromVehicle)||!assignmentValidation.assignments.some((item:any)=>Number(item.vehicle_identification)===toVehicle)) throw new Error('The source and replacement vehicles must both appear in the validated rental assignment timeline.');
      const vehicleBalance=(code:string,vehicleId:number)=>Number((db.prepare(`SELECT COALESCE(SUM(jl.debit_cents-jl.credit_cents),0) AS balance FROM journal_lines jl JOIN journal_entries je ON je.identification=jl.journal_entry_identification JOIN accounts a ON a.identification=jl.account_identification WHERE a.code=? AND je.entity_identification=? AND jl.rental_identification=? AND jl.vehicle_identification=?`).get(code,Number(rental.entity_identification),rentalId,vehicleId) as any).balance);
      const fromDeferred=Math.max(0,-vehicleBalance('2100',fromVehicle)),toReceivable=Math.max(0,vehicleBalance('1100',toVehicle)),toDeferred=Math.max(0,-vehicleBalance('2100',toVehicle));
      if(fromDeferred!==expectedDeferred||toReceivable!==expectedReceivable||toDeferred!==expectedTargetDeferred) { const error:any=new Error('Vehicle-level receivable or deferred balances changed after review. Refresh the reconciliation and retry.');error.statusCode=409;throw error; }
      if(fromDeferred===0&&toReceivable===0) throw new Error('There is no source deferred revenue or replacement-vehicle receivable to reclassify.');
      if(fromDeferred<toReceivable) throw new Error('Source deferred revenue is lower than the replacement receivable. A different balanced correction is required.');
      const deferredToMove=fromDeferred-toReceivable;
      const throughDate=businessToday();
      const lines=[
        {accountCode:'2100',debitCents:fromDeferred,creditCents:0,vehicleId:fromVehicle,rentalId,memo:'Release deferred rent from original vehicle assignment'},
        ...(deferredToMove?[{accountCode:'2100',debitCents:0,creditCents:deferredToMove,vehicleId:toVehicle,rentalId,memo:'Carry remaining deferred rent on replacement vehicle'}]:[]),
        ...(toReceivable?[{accountCode:'1100',debitCents:0,creditCents:toReceivable,vehicleId:toVehicle,rentalId,memo:'Clear receivable covered by confirmed rental receipt'}]:[]),
      ];
      const previous={rental_identification:rentalId,entity_identification:rental.entity_identification,from_vehicle_identification:fromVehicle,to_vehicle_identification:toVehicle,from_deferred_cents:fromDeferred,to_receivable_cents:toReceivable,to_deferred_cents:toDeferred};
      const next={...previous,from_deferred_cents:0,to_receivable_cents:0,to_deferred_cents:toDeferred+deferredToMove,amount_reclassified_cents:fromDeferred,receivable_cleared_cents:toReceivable,deferred_carried_cents:deferredToMove,effective_date:throughDate};
      const journalId=postJournal(db,{entityId:Number(rental.entity_identification),date:throughDate,memo:`Reconcile paid rental balances across vehicle switch for rental #${rentalId}`,sourceType:'rental_assignment_balance_reconciliation',sourceId:rentalId,idempotencyKey:`rental-assignment-balance:${idempotencyKey}`,lines});
      const action=db.prepare(`INSERT INTO rental_assignment_balance_reconciliation_actions(rental_identification,idempotency_key,request_hash,previous_payload,new_payload,reason,actor_name,actor_role) VALUES (?,?,?,?,?,?,?,?)`).run(rentalId,idempotencyKey,requestHash,JSON.stringify(previous),JSON.stringify({...next,journal_identification:journalId}),reason,actorName,actorRole);
      const payload={...next,journal_identification:journalId,reconciliation_identification:Number(action.lastInsertRowid),replayed:false};
      db.prepare('INSERT INTO rental_authorization_audit(actor_name,actor_role,action,rental_identification,previous_payload,new_payload,reason) VALUES (?,?,\'assignment_balance_reconciled\',?,?,?,?)').run(actorName,actorRole,rentalId,JSON.stringify(previous),JSON.stringify(payload),reason);
      db.prepare('INSERT INTO source_record_audit(source_type,source_identification,action,previous_payload,new_payload,reason) VALUES (\'rental_assignment_balance_reconciliation\',?,\'created\',?,?,?)').run(Number(action.lastInsertRowid),JSON.stringify(previous),JSON.stringify(payload),reason);
      return payload;
    })();
    res.json(result);
  } catch(e:any) { res.status(Number(e?.statusCode)||400).json({error:e.message}); }
});
const expensePaymentSummary = (expenseId:number) => {
  const expense=db.prepare('SELECT amount,treatment,category FROM expenses WHERE identification=?').get(expenseId) as any;
  const result=db.prepare(`SELECT COALESCE(SUM(CASE WHEN status='posted' THEN amount_cents ELSE 0 END),0) AS paid_cents,
    COALESCE(SUM(CASE WHEN status='pending' THEN amount_cents ELSE 0 END),0) AS pending_cents
    FROM expense_payments WHERE expense_identification=?`).get(expenseId) as any;
  const amountCents=Math.round(Math.abs(Number(expense?.amount||0))*100);
  const paid=Number(result.paid_cents);
  return {amount_cents:amountCents,paid_cents:paid,pending_cents:Number(result.pending_cents),remaining_cents:Math.max(0,amountCents-paid),status:paid===0?'unpaid':paid<amountCents?'partially_paid':paid===amountCents?'paid':'overpaid'};
};
app.get('/api/expenses/:identification/payments', (req,res) => {
  const expenseId=Number(req.params.identification);
  const payments=db.prepare('SELECT * FROM expense_payments WHERE expense_identification=? ORDER BY transaction_date DESC,identification DESC').all(expenseId);
  res.json({payments,summary:expensePaymentSummary(expenseId)});
});
app.post('/api/expenses/:identification/payments', (req,res) => {
  const expenseId=Number(req.params.identification);
  try {
    requireRole('manager');
    const result=db.transaction(()=>recordExpensePayment(db,{...req.body,expense_identification:expenseId}))();
    res.json({payment:result,summary:expensePaymentSummary(expenseId)});
  } catch(e:any) { res.status(400).json({error:e.message}); }
});
app.post('/api/expenses/:expenseId/payments/:paymentId/void', (req,res) => {
  const expenseId=Number(req.params.expenseId),paymentId=Number(req.params.paymentId);
  const payment=db.prepare('SELECT * FROM expense_payments WHERE identification=? AND expense_identification=?').get(paymentId,expenseId) as any;
  if(!payment) return res.status(404).json({error:'Expense payment not found'});
  const reason=String(req.body?.reason||'').trim();
  if(!reason) return res.status(400).json({error:'Enter a reason for voiding this payment'});
  try {
    requireRole('manager');
    db.transaction(()=>{
      reverseActiveSourceJournals(db,'expense_payment',paymentId,businessToday(),reason);
      db.prepare("UPDATE expense_payments SET status='void',void_reason=? WHERE identification=?").run(reason,paymentId);
    })();
    res.json({ok:true,summary:expensePaymentSummary(expenseId)});
  } catch(e:any) { res.status(400).json({error:e.message}); }
});
app.get('/api/insurance-records', (_req,res) => {
  const rows=db.prepare(`SELECT i.*,
    CASE WHEN i.responsibility='renter' THEN 'direct' WHEN i.expense_identification IS NULL THEN 'not_applicable'
      WHEN COALESCE((SELECT SUM(ep.amount_cents) FROM expense_payments ep WHERE ep.expense_identification=i.expense_identification AND ep.status='posted'),0)=0 THEN 'unpaid'
      WHEN COALESCE((SELECT SUM(ep.amount_cents) FROM expense_payments ep WHERE ep.expense_identification=i.expense_identification AND ep.status='posted'),0)>=ABS(e.amount)*100 THEN 'paid' ELSE 'partial' END AS derived_payment_status,
    COALESCE((SELECT SUM(ep.amount_cents) FROM expense_payments ep WHERE ep.expense_identification=i.expense_identification AND ep.status='posted'),0) AS insurance_paid_cents,
    CASE WHEN i.expense_identification IS NULL THEN 0 ELSE MAX(0,ABS(e.amount)*100-COALESCE((SELECT SUM(ep.amount_cents) FROM expense_payments ep WHERE ep.expense_identification=i.expense_identification AND ep.status='posted'),0)) END AS insurance_outstanding_cents,
    COALESCE((SELECT SUM(ir.amount_cents) FROM insurance_reimbursements ir WHERE ir.insurance_identification=i.identification AND ir.status='posted'),0)+
    COALESCE((SELECT SUM(a.amount_cents) FROM customer_reimbursement_allocations a JOIN customer_reimbursement_receipts rr ON rr.identification=a.receipt_identification WHERE a.insurance_identification=i.identification AND rr.status='posted'),0)+
    COALESCE((SELECT SUM(ABS(e.amount)*100) FROM expenses e WHERE e.identification=i.reimbursement_expense_identification AND e.deleted_at IS NULL),0) AS reimbursement_recorded_cents,
    COALESCE((SELECT SUM(ABS(e.amount)*100) FROM expenses e WHERE e.identification=i.reimbursement_expense_identification AND e.deleted_at IS NULL),0) AS legacy_reimbursement_cents,
    (SELECT COUNT(*) FROM insurance_reimbursements ir WHERE ir.insurance_identification=i.identification)+
    (SELECT COUNT(*) FROM customer_reimbursement_allocations a JOIN customer_reimbursement_receipts rr ON rr.identification=a.receipt_identification WHERE a.insurance_identification=i.identification AND rr.status='posted') AS reimbursement_count
    FROM insurance_records i LEFT JOIN expenses e ON e.identification=i.expense_identification ORDER BY i.period_start DESC,i.identification DESC`).all();
  res.json(rows);
});
app.get('/api/vehicle-insurance-premiums', (_req,res) => {
  res.json(db.prepare('SELECT * FROM vehicle_insurance_premiums ORDER BY vehicle_identification,effective_start DESC,identification DESC').all());
});
app.post('/api/vehicle-insurance-premiums', (req,res) => {
  const b=req.body||{};
  try {
    requireRole('manager');
    const vehicle=Number(b.vehicle_identification), premium=Number(b.actual_monthly_premium_cents), start=String(b.effective_start||''), end=b.effective_end?String(b.effective_end):null;
    if(!Number.isInteger(vehicle)||!db.prepare('SELECT 1 FROM cars WHERE identification=?').get(vehicle)) throw new Error('Choose a valid vehicle');
    if(!/^\d{4}-\d{2}-\d{2}$/.test(start)||(end&&!/^\d{4}-\d{2}-\d{2}$/.test(end))||(end&&end<start)) throw new Error('Enter valid insurance effective dates');
    if(!Number.isSafeInteger(premium)||premium<0) throw new Error('Monthly premium must be a non-negative amount in cents');
    const frequency=String(b.payment_frequency||''); if(!['monthly','quarterly','semiannual','annual','other'].includes(frequency)) throw new Error('Choose a valid payment frequency');
    const coverageType=String(b.coverage_type||'regular'); if(!['regular','pd_protect'].includes(coverageType)) throw new Error('Choose a valid insurance coverage type');
    const optionalCents=['base_premium_cents','referral_fee_cents','policy_fee_cents','total_policy_cost_cents','financed_principal_cents','financed_fees_cents','total_cost_of_credit_cents','total_scheduled_payments_cents','monthly_installment_cents'] as const;
    const optionalValues=Object.fromEntries(optionalCents.map((key)=>{const value=b[key];if(value==null||value==='')return [key,null];const cents=Number(value);if(!Number.isSafeInteger(cents)||cents<0)throw new Error(`${key} must be a non-negative amount in cents`);return [key,cents];})) as Record<(typeof optionalCents)[number],number|null>;
    const positiveInteger=(key:'financing_term_months'|'annual_interest_rate_bps'|'apr_bps')=>{if(b[key]==null||b[key]==='')return null;const value=Number(b[key]);if(!Number.isSafeInteger(value)||value<0)throw new Error(`${key} must be a non-negative integer`);return value;};
    const term=positiveInteger('financing_term_months'), annualRate=positiveInteger('annual_interest_rate_bps'), apr=positiveInteger('apr_bps');
    const policyNumber=String(b.policy_reference||'').trim();
    const provider=String(b.provider||'').trim(), underwriter=String(b.underwriter||'').trim(), financingProvider=String(b.financing_provider||'').trim();
    const policyExpiry=b.policy_expiry?String(b.policy_expiry):null, financingDate=b.financing_effective_date?String(b.financing_effective_date):null;
    for(const [label,value] of [['policy expiry',policyExpiry],['financing effective date',financingDate]] as const)if(value&&!/^\d{4}-\d{2}-\d{2}$/.test(value))throw new Error(`Enter a valid ${label} date`);
    const rideshare=String(b.rideshare_delivery_endorsement||'unknown'); if(!['yes','no','unknown'].includes(rideshare))throw new Error('Choose a valid rideshare or delivery endorsement status');
    if(optionalValues.total_policy_cost_cents!=null&&optionalValues.base_premium_cents!=null&&optionalValues.referral_fee_cents!=null&&optionalValues.policy_fee_cents!=null&&optionalValues.total_policy_cost_cents!==optionalValues.base_premium_cents+optionalValues.referral_fee_cents+optionalValues.policy_fee_cents)throw new Error('Total policy cost must equal base premium plus referral and policy fees');
    if(coverageType==='pd_protect'&&optionalValues.monthly_installment_cents!=null&&optionalValues.monthly_installment_cents!==premium)throw new Error('PD Protect monthly forecast amount must match its disclosed monthly installment');
    const policyOdometer=b.policy_purchase_odometer_km==null||b.policy_purchase_odometer_km===''?null:Number(b.policy_purchase_odometer_km);if(policyOdometer!=null&&(!Number.isFinite(policyOdometer)||policyOdometer<0))throw new Error('Policy purchase odometer must be a non-negative number');
    const idempotentFields={effective_end:end,actual_monthly_premium_cents:premium,payment_frequency:frequency,notes:String(b.notes||'').trim(),coverage_type:coverageType,provider,underwriter,financing_provider:financingProvider,policy_expiry:policyExpiry,policy_purchase_odometer_km:policyOdometer,base_premium_cents:optionalValues.base_premium_cents,referral_fee_cents:optionalValues.referral_fee_cents,policy_fee_cents:optionalValues.policy_fee_cents,total_policy_cost_cents:optionalValues.total_policy_cost_cents,financed_principal_cents:optionalValues.financed_principal_cents,financed_fees_cents:optionalValues.financed_fees_cents,financing_term_months:term,annual_interest_rate_bps:annualRate,apr_bps:apr,total_cost_of_credit_cents:optionalValues.total_cost_of_credit_cents,total_scheduled_payments_cents:optionalValues.total_scheduled_payments_cents,financing_effective_date:financingDate,monthly_installment_cents:optionalValues.monthly_installment_cents,rideshare_delivery_endorsement:rideshare};
    const result=db.transaction(()=>{
      const duplicate=db.prepare('SELECT * FROM vehicle_insurance_premiums WHERE vehicle_identification=? AND coverage_type=? AND policy_reference=? AND effective_start=?').get(vehicle,coverageType,policyNumber,start) as any;
      if(duplicate){
        const same=Object.entries(idempotentFields).every(([key,value])=>String(duplicate[key]??'')===String(value??''));
        if(!same){const conflict:any=new Error('A policy with this vehicle, type, number, and effective date already exists with different terms. Review it before changing the record.');conflict.status=409;throw conflict;}
        return duplicate;
      }
      const inserted=db.prepare(`INSERT INTO vehicle_insurance_premiums(vehicle_identification,policy_reference,effective_start,effective_end,actual_monthly_premium_cents,payment_frequency,notes,actor_name,coverage_type,provider,underwriter,financing_provider,policy_expiry,policy_purchase_odometer_km,base_premium_cents,referral_fee_cents,policy_fee_cents,total_policy_cost_cents,financed_principal_cents,financed_fees_cents,financing_term_months,annual_interest_rate_bps,apr_bps,total_cost_of_credit_cents,total_scheduled_payments_cents,financing_effective_date,monthly_installment_cents,rideshare_delivery_endorsement) VALUES (@vehicle_identification,@policy_reference,@effective_start,@effective_end,@actual_monthly_premium_cents,@payment_frequency,@notes,@actor_name,@coverage_type,@provider,@underwriter,@financing_provider,@policy_expiry,@policy_purchase_odometer_km,@base_premium_cents,@referral_fee_cents,@policy_fee_cents,@total_policy_cost_cents,@financed_principal_cents,@financed_fees_cents,@financing_term_months,@annual_interest_rate_bps,@apr_bps,@total_cost_of_credit_cents,@total_scheduled_payments_cents,@financing_effective_date,@monthly_installment_cents,@rideshare_delivery_endorsement)`).run({vehicle_identification:vehicle,policy_reference:policyNumber,effective_start:start,actor_name:actorName,...idempotentFields});
      const premiumId=Number(inserted.lastInsertRowid);
      const contracts=coverageType==='regular'?db.prepare("SELECT * FROM rentals WHERE vehicle_identification=? AND rental_type='monthly' AND insurance_arrangement='actual_cost_pass_through' AND insurance_actual_cost_passthrough=1 AND deleted_at IS NULL").all(vehicle) as any[]:[];
      for(const rental of contracts){
        const nextPremium=db.prepare('SELECT MIN(effective_start) AS date FROM vehicle_insurance_premiums WHERE vehicle_identification=? AND policy_reference=? AND effective_start>?').get(vehicle,String(b.policy_reference||'').trim(),start) as any;
        const chargeEnd=end&&nextPremium?.date?([end,String(nextPremium.date)].sort()[0]):end||nextPremium?.date||null;
        const installments=db.prepare("SELECT * FROM rental_installments WHERE rental_identification=? AND status_override!='cancelled'").all(rental.identification) as any[];
        for(const installment of installments){
          if(String(installment.service_start)<businessToday()) continue;
          const amount=calculateInsurancePassThroughCents(premium,String(installment.service_start),String(installment.service_end),start,chargeEnd);
          if(amount<=0) continue;
          const adjustment=db.prepare('INSERT INTO rental_installment_adjustments(installment_identification,effective_date,amount_cents,reason) VALUES (?,?,?,?)').run(installment.identification,start,amount,`Insurance premium pass-through from policy record #${premiumId}`);
          const charge=db.prepare("INSERT INTO rental_insurance_charges(rental_identification,installment_identification,premium_identification,charge_type,service_start,service_end,amount_cents,status,adjustment_identification) VALUES (?,?,?,'actual_premium_passthrough',?,?,?,'scheduled',?)").run(rental.identification,installment.identification,premiumId,installment.service_start,installment.service_end,amount,adjustment.lastInsertRowid);
          if(rental.accounting_review_status==='confirmed'&&rental.entity_identification&&rental.contract_amount_cents!=null){
            const reason=`Actual insurance premium pass-through #${Number(charge.lastInsertRowid)} for ${installment.service_start} to ${installment.service_end}`;
            db.prepare('INSERT INTO contract_adjustments(rental_identification,effective_date,delta_cents,reason) VALUES (?,?,?,?)').run(Number(rental.identification),String(installment.service_start),amount,reason);
            db.prepare('INSERT INTO rental_contract_terms(rental_identification,effective_date,service_start_date,service_end_date,amount_cents,adjustment_reason) VALUES (?,?,?,?,?,?)').run(Number(rental.identification),String(installment.service_start),String(installment.service_start),String(installment.service_end),amount,reason);
            db.prepare('UPDATE rentals SET contract_amount_cents=contract_amount_cents+?,contract_version=contract_version+1 WHERE identification=?').run(amount,Number(rental.identification));
            db.prepare('INSERT INTO rental_adjustments(rental_identification,effective_date,adjustment_type,amount_cents,details,actor_name,actor_role) VALUES (?,?,?,?,?,?,?)').run(Number(rental.identification),String(installment.service_start),'insurance_pass_through',amount,JSON.stringify({charge_identification:Number(charge.lastInsertRowid),premium_identification:premiumId}),actorName,actorRole);
            db.prepare('INSERT INTO rental_authorization_audit(actor_name,actor_role,action,rental_identification,previous_payload,new_payload,reason) VALUES (?,?,\'insurance_pass_through\',?,?,?,?)').run(actorName,actorRole,Number(rental.identification),JSON.stringify({contract_amount_cents:rental.contract_amount_cents}),JSON.stringify({delta_cents:amount,service_start:installment.service_start,service_end:installment.service_end}),reason);
            rental.contract_amount_cents=Number(rental.contract_amount_cents)+amount;
          }
        }
      }
      return db.prepare('SELECT * FROM vehicle_insurance_premiums WHERE identification=?').get(premiumId);
    })();
    res.status(201).json(result);
  } catch(e:any) { res.status(e.status||400).json({error:e.message}); }
});
app.get('/api/insurance-records/:identification/reimbursements', (req,res) => {
  const id=Number(req.params.identification);
  const record=db.prepare('SELECT * FROM insurance_records WHERE identification=?').get(id);
  if(!record) return res.status(404).json({error:'Insurance record not found'});
  res.json(db.prepare(`SELECT ir.identification,ir.insurance_identification,ir.amount_cents,ir.transaction_date,ir.payment_method,ir.transaction_reference,ir.status,ir.notes,'insurance_reimbursement' AS receipt_type,NULL AS parent_receipt_identification FROM insurance_reimbursements ir WHERE ir.insurance_identification=?
    UNION ALL SELECT a.identification,a.insurance_identification,a.amount_cents,rr.transaction_date,rr.payment_method,rr.transaction_reference,rr.status,a.description,'customer_reimbursement' AS receipt_type,rr.identification AS parent_receipt_identification FROM customer_reimbursement_allocations a JOIN customer_reimbursement_receipts rr ON rr.identification=a.receipt_identification WHERE a.insurance_identification=?
    ORDER BY transaction_date DESC,identification DESC`).all(id,id));
});
app.get('/api/insurance-records/:identification/reimbursement-obligation', (req,res) => {
  try { requireRole('manager'); } catch(error:any) { return res.status(403).json({error:error.message}); }
  const insuranceId=Number(req.params.identification);
  if(!Number.isSafeInteger(insuranceId)||insuranceId<=0) return res.status(400).json({error:'Insurance record is invalid.'});
  if(!db.prepare('SELECT 1 FROM insurance_records WHERE identification=?').get(insuranceId)) return res.status(404).json({error:'Insurance record was not found.'});
  const obligation=db.prepare("SELECT identification FROM insurance_reimbursement_obligations WHERE insurance_identification=? AND status='active'").get(insuranceId) as any;
  return res.json({obligation:obligation?getInsuranceReimbursementCollection(db,Number(obligation.identification)):null});
});
app.get('/api/insurance-reimbursement-obligations/:identification', (req,res) => {
  try { requireRole('manager'); } catch(error:any) { return res.status(403).json({error:error.message}); }
  const id=Number(req.params.identification);
  if(!Number.isSafeInteger(id)||id<=0) return res.status(400).json({error:'Reimbursement obligation is invalid.'});
  const obligation=getInsuranceReimbursementCollection(db,id);
  return obligation?res.json({obligation}):res.status(404).json({error:'Reimbursement obligation was not found.'});
});
app.post('/api/insurance-records/:identification/reimbursement-obligation/confirm', (req,res) => {
  const insuranceId=Number(req.params.identification);
  try { requireRole('manager'); } catch(error:any) { return res.status(403).json({error:error.message}); }
  try {
    const result=db.transaction(()=>confirmOwnerInsuranceReimbursementObligation(db,{...req.body,insurance_identification:insuranceId,actor_name:actorName}))();
    return res.status(result.replayed?200:201).json(result);
  } catch(error:any) { return res.status(400).json({error:error.message}); }
});
app.post('/api/insurance-reimbursement-obligations/:identification/receipts', (req,res) => {
  const id=Number(req.params.identification);
  try { requireRole('manager'); } catch(error:any) { return res.status(403).json({error:error.message}); }
  try {
    const result=db.transaction(()=>confirmInsuranceReimbursementReceipt(db,{...req.body,obligation_identification:id}))();
    return res.status(result.replayed?200:201).json(result);
  } catch(error:any) { return res.status(400).json({error:error.message}); }
});
app.post('/api/insurance-reimbursement-obligations/:identification/plans', (req,res) => {
  const id=Number(req.params.identification);
  try { requireRole('manager'); } catch(error:any) { return res.status(403).json({error:error.message}); }
  try {
    const result=db.transaction(()=>saveInsuranceReimbursementCollectionPlan(db,{...req.body,obligation_identification:id}))();
    return res.status(result.replayed?200:201).json(result);
  } catch(error:any) { return res.status(400).json({error:error.message}); }
});
app.post('/api/insurance-reimbursement-obligations/:identification/receipt-confirmations/:confirmationId/match', (req,res) => {
  const id=Number(req.params.identification),confirmationId=Number(req.params.confirmationId);
  try { requireRole('manager'); } catch(error:any) { return res.status(403).json({error:error.message}); }
  try {
    const result=db.transaction(()=>matchInsuranceReimbursementReceipt(db,{obligation_identification:id,confirmation_identification:confirmationId,reimbursement_identification:req.body?.reimbursement_identification}))();
    return res.json(result);
  } catch(error:any) { return res.status(400).json({error:error.message}); }
});
app.post('/api/insurance-reimbursement-obligations/:identification/receipt-confirmations/:confirmationId/void', (req,res) => {
  const id=Number(req.params.identification),confirmationId=Number(req.params.confirmationId);
  try { requireRole('manager'); } catch(error:any) { return res.status(403).json({error:error.message}); }
  try {
    const result=db.transaction(()=>voidInsuranceReimbursementReceiptConfirmation(db,{obligation_identification:id,confirmation_identification:confirmationId,idempotency_key:req.body?.idempotency_key,reason:req.body?.reason,actor_name:actorName}))();
    return res.json(result);
  } catch(error:any) { return res.status(400).json({error:error.message}); }
});
app.get('/api/insurance-reimbursement-transactions', (_req,res) => res.json(db.prepare(`SELECT ir.*,i.vehicle_identification,i.rental_identification,i.period_start,i.period_end FROM insurance_reimbursements ir JOIN insurance_records i ON i.identification=ir.insurance_identification ORDER BY ir.transaction_date,ir.identification`).all()));
app.get('/api/rentals/:identification/reimbursement-receipts', (req,res) => {
  const rentalId=Number(req.params.identification);
  res.json(db.prepare(`SELECT r.*,a.identification AS allocation_identification,a.allocation_type,a.amount_cents AS allocation_amount_cents,a.insurance_identification,a.description AS allocation_description FROM customer_reimbursement_receipts r JOIN customer_reimbursement_allocations a ON a.receipt_identification=r.identification WHERE r.rental_identification=? ORDER BY r.transaction_date DESC,r.identification DESC,a.identification`).all(rentalId));
});
app.post('/api/rentals/:identification/reimbursement-receipts', (req,res) => {
  try { requireRole('manager'); const result=db.transaction(()=>{const saved=recordCustomerReimbursementReceipt(db,{...req.body,rental_identification:Number(req.params.identification)}); syncCollectionReminderState(db,currentCustomerCollectionObligations(),businessToday()); return saved;})(); res.json(result); }
  catch(e:any) { res.status(400).json({error:e.message}); }
});
app.post('/api/rentals/:identification/reimbursement-receipts/:receiptId/void', (req,res) => {
  const rentalId=Number(req.params.identification),receiptId=Number(req.params.receiptId),reason=String(req.body?.reason||'').trim();
  try { requireRole('manager'); const receipt=db.prepare('SELECT identification FROM customer_reimbursement_receipts WHERE identification=? AND rental_identification=?').get(receiptId,rentalId); if(!receipt) return res.status(404).json({error:'Customer reimbursement receipt not found'}); const result=db.transaction(()=>{const saved=voidCustomerReimbursementReceipt(db,receiptId,reason,businessToday()); syncCollectionReminderState(db,currentCustomerCollectionObligations(),businessToday()); return saved;})(); res.json(result); }
  catch(e:any) { res.status(400).json({error:e.message}); }
});
app.get('/api/insurance-cash-payments', (_req,res) => res.json(db.prepare(`SELECT ep.*,i.identification AS insurance_identification,i.vehicle_identification,i.rental_identification,i.period_start FROM expense_payments ep JOIN insurance_records i ON i.expense_identification=ep.expense_identification WHERE ep.status='posted' AND ep.funding_source='business_account' ORDER BY ep.transaction_date,ep.identification`).all()));
app.post('/api/insurance-records/:identification/reimbursements', (req,res) => {
  try { requireRole('manager'); const result=db.transaction(()=>recordInsuranceReimbursement(db,{...req.body,insurance_identification:Number(req.params.identification)}))(); res.json(result); }
  catch(e:any) { res.status(400).json({error:e.message}); }
});
app.post('/api/insurance-records/:identification/reimbursements/:reimbursementId/void', (req,res) => {
  const recordId=Number(req.params.identification),id=Number(req.params.reimbursementId);
  const payment=db.prepare('SELECT * FROM insurance_reimbursements WHERE identification=? AND insurance_identification=?').get(id,recordId) as any;
  if(!payment) return res.status(404).json({error:'Reimbursement not found'});
  const reason=String(req.body?.reason||'').trim(); if(!reason) return res.status(400).json({error:'Enter a reason for voiding this reimbursement'});
  try { requireRole('manager'); db.transaction(()=>voidInsuranceReimbursement(db,id,reason,businessToday()))(); res.json({ok:true}); }
  catch(e:any) { res.status(400).json({error:e.message}); }
});
app.post('/api/insurance-records', (req,res) => saveInsuranceRecord(req,res));
app.put('/api/insurance-records/:identification', (req,res) => saveInsuranceRecord(req,res,Number(req.params.identification)));
function saveInsuranceRecord(req:any,res:any,id?:number) {
  const b=req.body||{};
  try {
    requireRole('manager');
    const vehicle=Number(b.vehicle_identification), rentalId=b.rental_identification?Number(b.rental_identification):null;
    const start=String(b.period_start||''), end=String(b.period_end||'');
    if(!Number.isInteger(vehicle)||!db.prepare('SELECT 1 FROM cars WHERE identification=?').get(vehicle)) throw new Error('Choose a valid vehicle');
    if(rentalId) {
      const rental:any=db.prepare('SELECT identification,vehicle_identification,start_date,end_date,vehicle_assignments_json FROM rentals WHERE identification=?').get(rentalId);
      if(!rental) throw new Error('Rental was not found');
      const vehicleIds=new Set((db.prepare('SELECT identification FROM cars').all() as {identification:number}[]).map(row=>Number(row.identification)));
      const validation=validateVehicleAssignments(rental,rental.vehicle_assignments_json||'[]',vehicleIds);
      if(!validation.valid) throw new Error(validation.error);
      const exclusiveEnd=new Date(Date.parse(`${end}T00:00:00Z`)+86_400_000).toISOString().slice(0,10);
      const assigned=validation.assignments.filter(segment=>Number(segment.vehicle_identification)===vehicle && segment.start_date<exclusiveEnd && segment.end_date>start);
      if(!assigned.length) throw new Error('Rental was not assigned to this vehicle during the insurance period');
    }
    const responsibility=String(b.responsibility||''); if(!['company','renter','shareholder'].includes(responsibility)) throw new Error('Choose who is responsible for the insurance');
    const covStart=String(b.coverage_start||start), covEnd=String(b.coverage_end||end);
    const isDate=(value:string)=>isValidIsoDate(value);
    if(!isDate(start)||!isDate(end)||!isDate(covStart)||!isDate(covEnd)||end<start||covEnd<covStart) throw new Error('Enter valid coverage and rental period dates');
    const amount=Math.round(Number(b.amount_cents ?? Number(b.amount||0)*100));
    const reimbursement=Math.round(Number(b.reimbursement_expected_cents||0));
    if(!Number.isSafeInteger(amount)||amount<0||!Number.isSafeInteger(reimbursement)||reimbursement<0||reimbursement>amount) throw new Error('Insurance and reimbursement amounts must be valid; reimbursement cannot exceed the insurance amount');
    const existingInsuranceRecord=id?db.prepare('SELECT responsibility,reimbursement_expected_cents,expense_identification FROM insurance_records WHERE identification=?').get(id) as any:null;
    const unchangedLegacyRenterExpected=existingInsuranceRecord?.responsibility==='renter'&&Number(existingInsuranceRecord.reimbursement_expected_cents)===reimbursement;
    if(responsibility==='renter'&&reimbursement>0&&!unchangedLegacyRenterExpected) throw new Error('Renter-direct insurance cannot create a business reimbursement receivable. Link a company-paid insurance expense or record the renter obligation as a separate customer balance.');
    const status=responsibility==='renter'?'direct':b.expense_identification?'unpaid':'not_applicable';
    const existingScheduleOnlyCoverage=Boolean(id&&existingInsuranceRecord&&existingInsuranceRecord.expense_identification==null&&Number(existingInsuranceRecord.reimbursement_expected_cents||0)===0);
    if(responsibility==='shareholder'&&!b.expense_identification) throw new Error('Shareholder-responsible insurance must link to its original expense');
    if(responsibility==='company'&&!b.expense_identification&&!existingScheduleOnlyCoverage) throw new Error('New company-responsible insurance must link to its original expense or be entered as a policy schedule');
    if(responsibility==='renter'&&(b.expense_identification||b.reimbursement_expense_identification)) throw new Error('Renter-direct insurance cannot link company expenses or reimbursements');
    if(b.expense_identification) { const exp:any=db.prepare('SELECT vehicle_identification,rental_identification,treatment,category,amount FROM expenses WHERE identification=? AND deleted_at IS NULL').get(Number(b.expense_identification)); if(!exp||Number(exp.vehicle_identification)!==vehicle) throw new Error('Linked expense must belong to this vehicle'); if(!String(exp.category).toLowerCase().includes('insurance')||String(exp.category).toLowerCase().includes('reimbursement')) throw new Error('Link an original insurance expense, not a reimbursement or unrelated expense'); if(Math.round(Math.abs(Number(exp.amount))*100)!==amount) throw new Error('Insurance record amount must match its original expense amount'); const duplicate=db.prepare('SELECT identification FROM insurance_records WHERE expense_identification=? AND identification!=COALESCE(?,0)').get(Number(b.expense_identification),id||0); if(duplicate) throw new Error('An insurance expense can only be linked to one insurance period'); }
    if(b.reimbursement_expense_identification) { const exp:any=db.prepare('SELECT vehicle_identification,treatment,category FROM expenses WHERE identification=? AND deleted_at IS NULL').get(Number(b.reimbursement_expense_identification)); if(!exp||Number(exp.vehicle_identification)!==vehicle||!(String(exp.treatment)==='insurance_reimbursement'||String(exp.category).toLowerCase().includes('insurance reimbursement'))) throw new Error('Link a matching insurance reimbursement entry'); }
    const data={vehicle_identification:vehicle,rental_identification:rentalId,period_start:start,period_end:end,coverage_start:covStart,coverage_end:covEnd,provider:String(b.provider||'').slice(0,200),policy_reference:String(b.policy_reference||'').slice(0,120),amount_cents:amount,currency:String(b.currency||'CAD').slice(0,3),responsibility,actual_payer:String(b.actual_payer||(responsibility==='company'?'Corporation':responsibility==='renter'?'Renter':'Shareholder')).slice(0,120),recipient:String(b.recipient||'').slice(0,200),payment_date:b.payment_date||null,payment_status:status,payment_method:String(b.payment_method||'').slice(0,80),reimbursement_expected_cents:reimbursement,expense_identification:b.expense_identification?Number(b.expense_identification):null,reimbursement_expense_identification:b.reimbursement_expense_identification?Number(b.reimbursement_expense_identification):null,receipt_path:String(b.receipt_path||'').slice(0,500),notes:String(b.notes||'').slice(0,2000)};
    const saved=db.transaction(()=>{ const before=id?db.prepare('SELECT * FROM insurance_records WHERE identification=?').get(id) as any:null; if(id&&!before) throw new Error('Insurance record not found');
      if(before) { const hasReimbursements=Number((db.prepare("SELECT COUNT(*) AS n FROM insurance_reimbursements WHERE insurance_identification=?").get(id) as any).n)>0; const hasPostedExpense=before.expense_identification&&db.prepare("SELECT 1 FROM journal_entries WHERE source_type='expense' AND source_identification=? LIMIT 1").get(before.expense_identification); const immutable=['vehicle_identification','rental_identification','period_start','period_end','coverage_start','coverage_end','amount_cents','responsibility','expense_identification','reimbursement_expense_identification','reimbursement_expected_cents']; if((hasReimbursements||hasPostedExpense)&&immutable.some(key=>String((data as any)[key]??'')!==String(before[key]??''))) throw new Error('This insurance period has posted accounting activity. Use a dated adjustment; historical accounting fields cannot be rewritten.'); }
      if(id&&before.expense_identification&&Number(before.expense_identification)!==Number(data.expense_identification)) throw new Error('Do not unlink a posted expense from a historical insurance period');
      if(id) db.prepare(`UPDATE insurance_records SET vehicle_identification=@vehicle_identification,rental_identification=@rental_identification,period_start=@period_start,period_end=@period_end,coverage_start=@coverage_start,coverage_end=@coverage_end,provider=@provider,policy_reference=@policy_reference,amount_cents=@amount_cents,currency=@currency,responsibility=@responsibility,actual_payer=@actual_payer,recipient=@recipient,payment_date=@payment_date,payment_status=@payment_status,payment_method=@payment_method,reimbursement_expected_cents=@reimbursement_expected_cents,expense_identification=@expense_identification,reimbursement_expense_identification=@reimbursement_expense_identification,receipt_path=@receipt_path,notes=@notes,updated_at=CURRENT_TIMESTAMP WHERE identification=@id`).run({...data,id});
      else id=Number(db.prepare(`INSERT INTO insurance_records(vehicle_identification,rental_identification,period_start,period_end,coverage_start,coverage_end,provider,policy_reference,amount_cents,currency,responsibility,actual_payer,recipient,payment_date,payment_status,payment_method,reimbursement_expected_cents,expense_identification,reimbursement_expense_identification,receipt_path,notes) VALUES (@vehicle_identification,@rental_identification,@period_start,@period_end,@coverage_start,@coverage_end,@provider,@policy_reference,@amount_cents,@currency,@responsibility,@actual_payer,@recipient,@payment_date,@payment_status,@payment_method,@reimbursement_expected_cents,@expense_identification,@reimbursement_expense_identification,@receipt_path,@notes)`).run(data).lastInsertRowid);
      const row=db.prepare('SELECT * FROM insurance_records WHERE identification=?').get(id) as any;
      db.prepare('INSERT INTO insurance_record_audit(insurance_identification,action,previous_payload,new_payload) VALUES (?,?,?,?)').run(id,before?'updated':'created',before?JSON.stringify(before):null,JSON.stringify(row)); return row; })(); res.json(saved);
  } catch(e:any) {res.status(400).json({error:e.message});}
}
app.get('/api/availability-blocks', (req,res) => {
  const includeCancelled=req.query.include_cancelled==='1';
  const rows=db.prepare(`SELECT * FROM fleet_availability_blocks ${includeCancelled?'':'WHERE status=\'active\' '}ORDER BY start_date,identification`).all();
  return res.json(rows);
});
app.post('/api/availability-blocks', (req,res) => {
  try {
    requireRole('staff');
    const saved=db.transaction(()=>{
      const block=validateFleetAvailabilityBlockForSave(req.body);
      const result=db.prepare('INSERT INTO fleet_availability_blocks(vehicle_identification,block_type,start_date,end_date,title,notes,status) VALUES (?,?,?,?,?,?,?)').run(block.vehicle_identification,block.block_type,block.start_date,block.end_date,block.title,block.notes,block.status);
      return db.prepare('SELECT * FROM fleet_availability_blocks WHERE identification=?').get(result.lastInsertRowid);
    })();
    return res.status(201).json(saved);
  } catch(e:any) { return res.status(400).json({error:e.message}); }
});
app.put('/api/availability-blocks/:identification', (req,res) => {
  const id=Number(req.params.identification);
  if(!Number.isSafeInteger(id)||id<=0) return res.status(400).json({error:'Availability block ID is invalid.'});
  try {
    requireRole('staff');
    const saved=db.transaction(()=>{
      const existing:any=db.prepare('SELECT * FROM fleet_availability_blocks WHERE identification=?').get(id);
      if(!existing) throw new Error('Availability block not found.');
      const block=validateFleetAvailabilityBlockForSave({...existing,...req.body},id);
      db.prepare('UPDATE fleet_availability_blocks SET vehicle_identification=?,block_type=?,start_date=?,end_date=?,title=?,notes=?,status=?,updated_at=CURRENT_TIMESTAMP WHERE identification=?').run(block.vehicle_identification,block.block_type,block.start_date,block.end_date,block.title,block.notes,block.status,id);
      return db.prepare('SELECT * FROM fleet_availability_blocks WHERE identification=?').get(id);
    })();
    return res.json(saved);
  } catch(e:any) { return res.status(400).json({error:e.message}); }
});
const financingBackupTables=['vehicle_loan_transactions','vehicle_loan_reconciliations','vehicle_financing_documents','vehicle_financing_revisions'];
const backupTables=['accounting_entities','accounts','financial_accounts','cars',...financingBackupTables,'fleet_availability_blocks','valuations','rentals','rental_assignment_reconciliation_actions','rental_assignment_balance_reconciliation_actions','rental_revenue_allocation_actions','rental_schedule_reconciliations','rental_receipt_split_actions','rental_switch_price_terms','expenses',...insuranceBackupTables,...customerReimbursementBackupTables,'rental_contract_terms','contract_adjustments','monthly_contract_terms','rental_billing_schedule','rental_mileage_ledger','rental_adjustments','rental_payments','rental_payment_reconciliations','rental_installments','rental_installment_adjustments','rental_payment_allocations','rental_insurance_charges','rental_contract_events','rental_authorization_audit','expense_payments','journal_entries','journal_lines','accounting_review_flags','source_record_audit','confirmed_receipt_clearings','customer_collection_reminder_settings','customer_collection_reminders','customer_collection_reminder_events'];
app.get('/api/backup', (_req,res) => {
  try { requireRole('manager'); } catch(e:any) { return res.status(403).json({error:e.message}); }
  try {
    const out:any={exportedAt:new Date().toISOString(),version:2,tables:{}};
    for(const table of backupTables) out.tables[table]=db.prepare(`SELECT * FROM ${table}`).all();
    out.receipts=fs.readdirSync(receiptDir).filter((name)=>/^[a-zA-Z0-9._-]+$/.test(name)).map((name)=>({name,data:fs.readFileSync(path.join(receiptDir,name)).toString('base64')}));
    const serialized=JSON.stringify(out);
    if(Buffer.byteLength(serialized)>MAX_BACKUP_BYTES) return res.status(413).type('application/json').json({error:'This backup exceeds the 128 MB supported export size. Export receipts separately or reduce attachment size before retrying.'});
    const validation=parseBackupJson(serialized);
    if(!validation.valid||validation.input?.version!==2||!validation.input?.tables||backupTables.some((table)=>!Array.isArray(validation.input.tables[table])))
      return res.status(500).type('application/json').json({error:'Backup export validation failed. No backup file was generated.'});
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Content-Disposition','attachment; filename="rental-ledger-backup.json"');
    return res.status(200).type('application/json').send(serialized);
  } catch(error:any) {
    console.error('[backup] Export failed:',String(error?.message||'unknown database or filesystem error'));
    return res.status(500).type('application/json').json({error:'Backup export failed. No backup file was generated. Check the server log for details.'});
  }
});
app.get('/api/cars/recently-deleted', (req,res) => {
  try { requireRole('manager'); }
  catch(error:any) { return res.status(403).json({error:error.message}); }
  const rows=db.prepare('SELECT identification,name,make_model,year,deleted_at FROM cars WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC,identification DESC').all();
  return res.json(rows);
});
app.post('/api/cars/:identification/restore', (req,res) => {
  const id=Number(req.params.identification);
  if(!Number.isSafeInteger(id)||id<=0) return res.status(400).json({error:'Vehicle ID is invalid.'});
  try { requireRole('manager'); }
  catch(error:any) { return res.status(403).json({error:error.message}); }
  try {
    const restored=db.transaction(()=>{
      const before:any=db.prepare('SELECT * FROM cars WHERE identification=? AND deleted_at IS NOT NULL').get(id);
      if(!before) { const error:any=new Error('Archived vehicle not found.'); error.statusCode=404; throw error; }
      const deletion:any=db.prepare("SELECT previous_payload FROM source_record_audit WHERE source_type='cars' AND source_identification=? AND action='deleted' ORDER BY recorded_at DESC,identification DESC LIMIT 1").get(id);
      let accountingStatus='unassigned';
      if(deletion?.previous_payload) {
        try {
          const prior=JSON.parse(String(deletion.previous_payload));
          if(typeof prior?.accounting_review_status==='string'&&prior.accounting_review_status!=='archived') accountingStatus=prior.accounting_review_status;
        } catch { /* A malformed legacy audit row does not block restoring the vehicle itself. */ }
      }
      db.prepare('UPDATE cars SET deleted_at=NULL,accounting_review_status=? WHERE identification=? AND deleted_at IS NOT NULL').run(accountingStatus,id);
      const after:any=db.prepare('SELECT * FROM cars WHERE identification=?').get(id);
      db.prepare("INSERT INTO source_record_audit(source_type,source_identification,action,previous_payload,new_payload,reason) VALUES ('cars',?, 'updated',?,?,?)")
        .run(id,JSON.stringify(before),JSON.stringify(after),'Archived vehicle restored; related rental, expense, and accounting records were not changed');
      return after;
    })();
    return res.json(restored);
  } catch(error:any) { return res.status(Number(error?.statusCode)||400).json({error:error.message}); }
});
app.get('/api/rentals/recently-deleted', (_req,res) => {
  try { requireRole('manager'); }
  catch(error:any) { return res.status(403).json({error:error.message}); }
  const rows=db.prepare('SELECT identification,renter,vehicle_identification,start_date,end_date,deleted_at FROM rentals WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC,identification DESC').all();
  return res.json(rows);
});
app.post('/api/rentals/:identification/restore', (req,res) => {
  const id=Number(req.params.identification);
  if(!Number.isSafeInteger(id)||id<=0) return res.status(400).json({error:'Rental ID is invalid.'});
  try { requireRole('manager'); }
  catch(error:any) { return res.status(403).json({error:error.message}); }
  try {
    const restored=db.transaction(()=>{
      const before:any=db.prepare('SELECT * FROM rentals WHERE identification=? AND deleted_at IS NOT NULL').get(id);
      if(!before) { const error:any=new Error('Archived rental not found.'); error.statusCode=404; throw error; }
      try {
        validateRentalAssignmentsForSave(before,before.vehicle_assignments_json||'[]',id,false);
      } catch(error:any) {
        const conflict:any=new Error(`Rental cannot be restored until its vehicle availability conflict is resolved: ${error.message}`);
        conflict.statusCode=409;
        throw conflict;
      }
      db.prepare("UPDATE rentals SET deleted_at=NULL,accounting_review_status='unassigned' WHERE identification=? AND deleted_at IS NOT NULL").run(id);
      const after:any=db.prepare('SELECT * FROM rentals WHERE identification=?').get(id);
      const voidedPayments=Number((db.prepare("SELECT COUNT(*) AS count FROM rental_payments WHERE rental_identification=? AND status='void'").get(id) as any).count);
      db.prepare("UPDATE accounting_review_flags SET status='open',resolved_at=NULL WHERE source_type='rental' AND source_identification=?").run(id);
      db.prepare("INSERT OR IGNORE INTO accounting_review_flags(source_type,source_identification,reason) VALUES ('rental',?,'Rental restored and requires accounting review')").run(id);
      db.prepare('INSERT INTO rental_authorization_audit(actor_name,actor_role,action,rental_identification,previous_payload,new_payload,reason) VALUES (?,?,\'rental_restored\',?,?,?,?)')
        .run(actorName,actorRole,id,JSON.stringify(before),JSON.stringify(after),'Archived rental restored; prior payments remain void and accounting requires review');
      db.prepare("INSERT INTO source_record_audit(source_type,source_identification,action,previous_payload,new_payload,reason) VALUES ('rentals',?, 'updated',?,?,?)")
        .run(id,JSON.stringify(before),JSON.stringify(after),'Archived rental restored; prior payments remain void and journal history was not changed');
      return {rental:after,voided_payment_count: voidedPayments, accounting_review_required:true, journal_history_changed:false};
    })();
    return res.json(restored);
  } catch(error:any) { return res.status(Number(error?.statusCode)||400).json({error:error.message}); }
});
app.get('/api/expenses/recently-deleted', (_req,res) => {
  try { requireRole('manager'); }
  catch(error:any) { return res.status(403).json({error:error.message}); }
  const rows=db.prepare('SELECT identification,vehicle_identification,rental_identification,date,category,description,amount,deleted_at FROM expenses WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC,identification DESC').all();
  return res.json(rows);
});
app.post('/api/expenses/:identification/restore', (req,res) => {
  const id=Number(req.params.identification);
  if(!Number.isSafeInteger(id)||id<=0) return res.status(400).json({error:'Expense ID is invalid.'});
  try { requireRole('manager'); }
  catch(error:any) { return res.status(403).json({error:error.message}); }
  try {
    const restored=db.transaction(()=>{
      const before:any=db.prepare('SELECT * FROM expenses WHERE identification=? AND deleted_at IS NOT NULL').get(id);
      if(!before) { const error:any=new Error('Archived expense not found.'); error.statusCode=404; throw error; }
      db.prepare("UPDATE expenses SET deleted_at=NULL,accounting_review_status='unassigned' WHERE identification=? AND deleted_at IS NOT NULL").run(id);
      const after:any=db.prepare('SELECT * FROM expenses WHERE identification=?').get(id);
      const voidedPayments=Number((db.prepare("SELECT COUNT(*) AS count FROM expense_payments WHERE expense_identification=? AND status='void'").get(id) as any).count);
      db.prepare("UPDATE accounting_review_flags SET status='open',resolved_at=NULL WHERE source_type='expense' AND source_identification=?").run(id);
      db.prepare("INSERT OR IGNORE INTO accounting_review_flags(source_type,source_identification,reason) VALUES ('expense',?,'Expense restored and requires accounting review')").run(id);
      db.prepare('INSERT INTO source_record_audit(source_type,source_identification,action,previous_payload,new_payload,reason) VALUES (?,?,?,?,?,?)')
        .run('expenses',id,'updated',JSON.stringify(before),JSON.stringify(after),'Archived expense restored; prior payments remain void and journal history was not changed');
      return {expense:after,voided_payment_count:voidedPayments,accounting_review_required:true,journal_history_changed:false};
    })();
    return res.json(restored);
  } catch(error:any) { return res.status(Number(error?.statusCode)||400).json({error:error.message}); }
});
app.get('/api/valuations/recently-deleted', (_req,res) => {
  try { requireRole('manager'); }
  catch(error:any) { return res.status(403).json({error:error.message}); }
  const rows=db.prepare('SELECT v.identification,v.vehicle_identification,v.date,v.market_value,v.deleted_at,c.name AS vehicle_name FROM valuations v LEFT JOIN cars c ON c.identification=v.vehicle_identification WHERE v.deleted_at IS NOT NULL ORDER BY v.deleted_at DESC,v.identification DESC').all();
  return res.json(rows);
});
app.post('/api/valuations/:identification/restore', (req,res) => {
  const id=Number(req.params.identification);
  if(!Number.isSafeInteger(id)||id<=0) return res.status(400).json({error:'Valuation ID is invalid.'});
  try { requireRole('manager'); }
  catch(error:any) { return res.status(403).json({error:error.message}); }
  try {
    const restored=db.transaction(()=>{
      const before:any=db.prepare('SELECT * FROM valuations WHERE identification=? AND deleted_at IS NOT NULL').get(id);
      if(!before) { const error:any=new Error('Archived valuation not found.'); error.statusCode=404; throw error; }
      db.prepare('UPDATE valuations SET deleted_at=NULL WHERE identification=? AND deleted_at IS NOT NULL').run(id);
      const after:any=db.prepare('SELECT * FROM valuations WHERE identification=?').get(id);
      db.prepare('INSERT INTO source_record_audit(source_type,source_identification,action,previous_payload,new_payload,reason) VALUES (?,?,?,?,?,?)')
        .run('valuations',id,'updated',JSON.stringify(before),JSON.stringify(after),'Archived valuation restored; vehicle and accounting records were not changed');
      return {valuation:after,linked_records_changed:false};
    })();
    return res.json(restored);
  } catch(error:any) { return res.status(Number(error?.statusCode)||400).json({error:error.message}); }
});
// Development lifecycle probes must not read customer or accounting records.
app.get('/api/health', (_req,res)=>res.json({ok:true,service:'rental-ledger-api'}));
app.get('/api/:table', (req,res) => { const t=req.params.table; if(!allowed.has(t)) return res.status(404).json({error:'Not found'}); const where=['cars','rentals','expenses','valuations'].includes(t)?'WHERE deleted_at IS NULL':''; const rows=db.prepare(`SELECT * FROM ${t} ${where} ORDER BY identification DESC`).all() as any[]; if(t==='rentals'){const methods=db.prepare(`SELECT rental_identification,MIN(revenue_allocation_method) AS method FROM rental_contract_terms GROUP BY rental_identification HAVING COUNT(DISTINCT revenue_allocation_method)=1`).all() as any[];const byRental=new Map(methods.map((row:any)=>[Number(row.rental_identification),String(row.method)]));for(const row of rows){const method=byRental.get(Number(row.identification));if(method==='calendar_month'||method==='service_days')row.revenue_allocation_method=method;}}res.json(rows); });
app.get('/api/rentals/:identification/monthly-ledger', (req,res) => {
  const id=Number(req.params.identification);
  if(!db.prepare("SELECT 1 FROM rentals WHERE identification=? AND rental_type='monthly'").get(id)) return res.status(404).json({error:'Monthly contract not found'});
  res.json({schedule:db.prepare('SELECT * FROM rental_billing_schedule WHERE rental_identification=? ORDER BY due_date,identification').all(id), mileage:db.prepare('SELECT * FROM rental_mileage_ledger WHERE rental_identification=? ORDER BY period_start,identification').all(id), history:db.prepare('SELECT * FROM monthly_contract_terms WHERE rental_identification=? ORDER BY effective_date,identification').all(id), adjustments:db.prepare('SELECT * FROM rental_adjustments WHERE rental_identification=? ORDER BY effective_date,identification').all(id)});
});
app.post('/api/rentals/:identification/monthly-ledger/odometer', (req,res) => {
  try {
    const id=Number(req.params.identification), b=req.body||{};
    const saved=db.transaction(()=>{
      const rental:any=db.prepare("SELECT * FROM rentals WHERE identification=? AND rental_type='monthly' AND deleted_at IS NULL").get(id);
      if(!rental) throw new Error('Monthly contract not found');
      const periodStart=String(b.period_start||''), periodEnd=String(b.period_end||''), readingDate=String(b.reading_date||'');
      const odometer=Number(b.odometer_km), reason=String(b.adjustment_reason||'').trim();
      if(!/^\d{4}-\d{2}-\d{2}$/.test(periodStart)||!/^\d{4}-\d{2}-\d{2}$/.test(periodEnd)||!/^\d{4}-\d{2}-\d{2}$/.test(readingDate)||periodStart>periodEnd||readingDate<periodStart||readingDate>periodEnd||!Number.isFinite(odometer)||odometer<0) throw new Error('Enter a valid dated period and odometer reading');
      const prior:any=db.prepare('SELECT * FROM rental_mileage_ledger WHERE rental_identification=? ORDER BY reading_date DESC,identification DESC LIMIT 1').get(id);
      const existing:any=db.prepare('SELECT * FROM rental_mileage_ledger WHERE rental_identification=? AND period_start=? AND period_end=?').get(id,periodStart,periodEnd);
      if((existing||(prior&&readingDate<=String(prior.reading_date)))&&!reason) throw new Error('Enter an adjustment reason to correct an existing or prior odometer reading');
      if(existing||prior) requireRole('manager');
      if(prior&&odometer<Number(prior.odometer_km)&&!reason) throw new Error('Odometer reading cannot move backwards without an audited adjustment reason');
      const amount={rental_identification:id,period_start:periodStart,period_end:periodEnd,reading_date:readingDate,odometer_km:odometer,actual_km:0,available_km:0,excess_km:0,carry_forward_km:0,excess_charge_cents:0,adjustment_reason:reason,previous_payload:existing?JSON.stringify(existing):null};
      if(existing) db.prepare('UPDATE rental_mileage_ledger SET reading_date=@reading_date,odometer_km=@odometer_km,adjustment_reason=@adjustment_reason,previous_payload=@previous_payload WHERE identification=@identification').run({...amount,identification:existing.identification});
      else db.prepare('INSERT INTO rental_mileage_ledger(rental_identification,period_start,period_end,reading_date,odometer_km,actual_km,available_km,excess_km,carry_forward_km,excess_charge_cents,adjustment_reason,previous_payload) VALUES (@rental_identification,@period_start,@period_end,@reading_date,@odometer_km,0,0,0,0,0,@adjustment_reason,@previous_payload)').run(amount);
      const ledger=db.prepare('SELECT * FROM rental_mileage_ledger WHERE rental_identification=? ORDER BY period_start,period_end,identification').all(id) as any[];
      const calculations=calculateMileageLedger(ledger,{startingOdometerKm:Number(rental.start_km||0),allowanceKm:Number(rental.included_km_per_month||0),policy:rental.carry_forward_policy||'none',capKm:Number(rental.carry_forward_cap_km||0),excessRate:Number(rental.excess_km_rate||0)});
      const update=db.prepare('UPDATE rental_mileage_ledger SET actual_km=?,available_km=?,excess_km=?,carry_forward_km=?,excess_charge_cents=?,adjustment_reason=?,previous_payload=CASE WHEN ? THEN ? ELSE previous_payload END WHERE identification=?');
      for(let index=0;index<ledger.length;index++) {
        const old=ledger[index],calc=calculations[index];
        const isTarget=old.period_start===periodStart&&old.period_end===periodEnd;
        const changed=isTarget||['actual_km','available_km','excess_km','carry_forward_km','excess_charge_cents'].some((key)=>Number(old[key])!==Number((calc as any)[key]));
        const correctionReason=isTarget?reason:`Recalculated after an earlier odometer correction: ${reason}`;
        const previous=isTarget&&existing?existing:old;
        update.run(calc.actual_km,calc.available_km,calc.excess_km,calc.carry_forward_km,calc.excess_charge_cents,changed?correctionReason:old.adjustment_reason,changed?1:0,changed?JSON.stringify(previous):null,old.identification);
        if(changed) {
          const next={...old,...calc,adjustment_reason:correctionReason};
          db.prepare("INSERT INTO rental_adjustments(rental_identification,effective_date,adjustment_type,details) VALUES (?,?,'odometer_correction',?)").run(id,old.reading_date,JSON.stringify({previous,new:next,reason:correctionReason}));
          db.prepare('INSERT INTO rental_authorization_audit(actor_name,actor_role,action,rental_identification,previous_payload,new_payload,reason) VALUES (?,?,\'odometer_correction\',?,?,?,?)').run(actorName,actorRole,id,JSON.stringify(previous),JSON.stringify(next),correctionReason);
        }
      }
      return db.prepare('SELECT * FROM rental_mileage_ledger WHERE rental_identification=? AND period_start=? AND period_end=?').get(id,periodStart,periodEnd);
    })(); res.json(saved);
  } catch(e:any) {res.status(400).json({error:e.message});}
});
app.post('/api/receipt', (req,res) => {
  try { requireRole('staff'); }
  catch(e:any) { return res.status(403).json({error:e.message}); }
  const {name,data}=req.body ?? {};
  if(typeof data!=='string'||!data.startsWith('data:')) return res.status(400).json({error:'Invalid receipt'});
  const match=data.match(/^data:([^;]+);base64,(.+)$/);
  if(!match||!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(match[2])) return res.status(400).json({error:'Invalid file data'});
  const ext=({ 'application/pdf':'pdf','image/jpeg':'jpg','image/png':'png','image/webp':'webp' } as Record<string,string>)[match[1]];
  if(!ext) return res.status(400).json({error:'Use PDF, JPG, PNG, or WEBP receipts'});
  const bytes=Buffer.from(match[2],'base64');
  if(bytes.length>MAX_RECEIPT_BYTES) return res.status(413).json({error:'Receipts must be 12 MB or smaller'});
  const safe=String(name||'receipt').replace(/[^a-zA-Z0-9._-]/g,'_').replace(/\.\./g,'_').slice(0,80);
  const filename=`${randomUUID()}-${safe}.${ext}`;
  try { fs.writeFileSync(path.join(receiptDir,filename),bytes,{flag:'wx'}); }
  catch { return res.status(500).json({error:'Receipt could not be saved'}); }
  return res.json({path:`data/receipts/${filename}`});
});
app.post('/api/:table', (req,res,next) => {
  const t=req.params.table;
  if(t==='restore') return next();
  if(!allowed.has(t)) return res.status(404).json({error:'Not found'});
  let body:any;
  try { body=normalizeSqlitePayload(t,req.body??{},db.prepare(`PRAGMA table_info(${t})`).all() as any[],`POST /api/${t}`); if(t==='expenses') body=normalizeExpensePayload(body); }
  catch(e:any) { return res.status(400).json({error:e.message}); }
  const cols=Object.keys(body);
  if(!cols.length) return res.status(400).json({error:'No fields'});
  try {
    if(t==='expenses') requireRole('manager'); else requireRole('staff');
    const stmt=db.prepare(`INSERT INTO ${t} (${cols.join(',')}) VALUES (${cols.map(c=>`@${c}`).join(',')})`);
    const result=db.transaction(() => {
      if(t==='rentals') {
        const type=body.rental_type||'short_term';
        if(!['monthly','short_term'].includes(type)) throw new Error('Choose a valid rental type');
        body.rental_type=type;
        if(body.availability_override_reason) { if(!String(body.availability_override_reason).trim()) throw new Error('Availability override requires a reason'); requireRole('administrator'); }
        body.vehicle_assignments_json=validateRentalAssignmentsForSave({identification:0,vehicle_identification:Number(body.vehicle_identification),start_date:String(body.start_date),end_date:String(body.end_date)},body.vehicle_assignments_json,null,Boolean(body.availability_override_reason));
      }
      const inserted=stmt.run(body);
      const row:any=db.prepare(`SELECT * FROM ${t} WHERE identification=?`).get(inserted.lastInsertRowid);
      if(t==='rentals'&&body.availability_override_reason) db.prepare('INSERT INTO rental_authorization_audit(actor_name,actor_role,action,rental_identification,new_payload,reason) VALUES (?,?,\'availability_override\',?,?,?)').run(actorName,actorRole,row.identification,JSON.stringify(row),String(body.availability_override_reason));
      if(t==='rentals') db.prepare('INSERT INTO rental_authorization_audit(actor_name,actor_role,action,rental_identification,new_payload,reason) VALUES (?,?,\'rental_created\',?,?,?)').run(actorName,actorRole,row.identification,JSON.stringify(row),'Rental record created');
      if(t==='rentals'&&row.rental_type==='monthly') {
        db.prepare(`INSERT INTO monthly_contract_terms(rental_identification,effective_date,contract_start,contract_end,monthly_rate_cents,included_km_per_month,carry_forward_policy,carry_forward_cap_km,excess_km_rate_cents,billing_frequency,insurance_responsibility,reason,insurance_arrangement,insurance_included_in_rent,insurance_fixed_monthly_contribution_cents,insurance_actual_cost_passthrough,insurance_terms,fsd_monthly_charge_cents,premium_connectivity_monthly_charge_cents,other_recurring_monthly_charge_cents) VALUES (?,?,?,?,?,?,?,?,?,?,?,'Initial contract',?,?,?,?,?,?,?,?)`).run(row.identification,row.start_date,row.start_date,row.end_date,Math.round(Number(row.monthly_rate||0)*100),Number(row.included_km_per_month||0),row.carry_forward_policy||'none',Number(row.carry_forward_cap_km||0),Math.round(Number(row.excess_km_rate||0)*100),row.billing_frequency||'monthly',row.insurance_responsibility||'owner',row.insurance_arrangement||'included',Number(row.insurance_included_in_rent||1),Number(row.insurance_fixed_monthly_contribution_cents||0),Number(row.insurance_actual_cost_passthrough||0),String(row.insurance_terms||''),Number(row.fsd_monthly_charge_cents||0),Number(row.premium_connectivity_monthly_charge_cents||0),Number(row.other_recurring_monthly_charge_cents||0));
        const insertBilling=db.prepare('INSERT OR IGNORE INTO rental_billing_schedule(rental_identification,service_start,service_end,due_date,amount_cents) VALUES (?,?,?,?,?)');
        if(row.billing_frequency==='one_time') insertBilling.run(row.identification,row.start_date,row.end_date,row.start_date,Number(row.contract_amount_cents??Math.round(Number(row.monthly_rate||0)*100)));
        else {
          let cursor=new Date(`${row.start_date}T12:00:00`), end=new Date(`${row.end_date}T12:00:00`);
          while(cursor<end) {
            const serviceStart=cursor.toISOString().slice(0,10), next=new Date(cursor.getFullYear(),cursor.getMonth()+1,1,12); const serviceEnd=next<end?next:end;
            const dueDay=Math.min(28,Math.max(1,Number(row.billing_due_day||1))); const due=new Date(cursor.getFullYear(),cursor.getMonth(),dueDay,12); const dueDate=due<cursor?serviceStart:due.toISOString().slice(0,10);
            const daysInMonth=new Date(cursor.getFullYear(),cursor.getMonth()+1,0).getDate(); const serviceDays=Math.floor((serviceEnd.getTime()-cursor.getTime())/86400000);
            const monthlyCents=Math.round(Number(row.monthly_rate||0)*100)+Number(row.fsd_monthly_charge_cents||0)+Number(row.premium_connectivity_monthly_charge_cents||0)+Number(row.other_recurring_monthly_charge_cents||0)+(row.insurance_arrangement==='fixed_contribution'?Number(row.insurance_fixed_monthly_contribution_cents||0):0);
            const amount=Math.round(monthlyCents*serviceDays/daysInMonth);
            const serviceEndDate=serviceEnd.toISOString().slice(0,10); insertBilling.run(row.identification,serviceStart,serviceEndDate,dueDate,amount); cursor=new Date(serviceEndDate+"T12:00:00");
          }
        }
        const scheduled=db.prepare('SELECT * FROM rental_billing_schedule WHERE rental_identification=? ORDER BY due_date,identification').all(row.identification) as any[];
        if(row.contract_amount_cents!=null&&scheduled.length) { const currentTotal=scheduled.reduce((sum:number,period:any)=>sum+Number(period.amount_cents),0); if(currentTotal!==Number(row.contract_amount_cents)) { const amounts=allocateCentsByWeights(scheduled.map((period:any)=>Number(period.amount_cents)),Number(row.contract_amount_cents)); scheduled.forEach((period:any,index:number)=>db.prepare('UPDATE rental_billing_schedule SET amount_cents=? WHERE identification=?').run(amounts[index],period.identification)); scheduled.forEach((period:any,index:number)=>period.amount_cents=amounts[index]); } }
        const insertInstallment=db.prepare('INSERT OR IGNORE INTO rental_installments(rental_identification,installment_number,service_start,service_end,issue_date,due_date,original_amount_cents) VALUES (?,?,?,?,?,?,?)');
        scheduled.forEach((period:any,index:number)=>insertInstallment.run(row.identification,index+1,period.service_start,period.service_end,period.service_start,period.due_date,period.amount_cents));
      }
      if(t==='expenses') postExpenseAccrual(db,row);
      if(t==='rentals'&&row.accounting_review_status==='confirmed'&&row.entity_identification&&row.contract_amount_cents!==null) { ensureRentalBaseContractTerm(db,row); postRentalRecognitionThrough(db,row,businessToday()); }
      db.prepare('INSERT INTO source_record_audit(source_type,source_identification,action,new_payload,reason) VALUES (?,?,?,?,?)').run(t,row.identification,'created',JSON.stringify(row),'Record created');
      if(row.accounting_review_status!=='confirmed') db.prepare('INSERT OR IGNORE INTO accounting_review_flags(source_type,source_identification,reason) VALUES (?,?,?)').run(t==='cars'?'car':t==='rentals'?'rental':'expense',row.identification,'Confirm entity ownership and accounting treatment');
      return row;
    })();
    res.json(result);
  } catch(e:any) { res.status(400).json({error:e.message}); }
});
app.patch('/api/expenses/:identification/notes', (req,res) => {
  try {
    requireRole('manager');
    const identification=Number(req.params.identification);
    if(!Number.isSafeInteger(identification)||identification<=0) return res.status(400).json({error:'Expense ID must be a positive safe integer'});
    if(!req.body||typeof req.body!=='object'||Array.isArray(req.body)) return res.status(400).json({error:'Request body must be an object'});
    if(typeof req.body.note!=='string') return res.status(400).json({error:'Note must be text'});
    const note=String(req.body.note).trim();
    if(!note||note.length>500) return res.status(400).json({error:'Enter a note between 1 and 500 characters'});
    const result=db.transaction(()=>{
      const before:any=db.prepare('SELECT * FROM expenses WHERE identification=? AND deleted_at IS NULL').get(identification);
      if(!before) throw Object.assign(new Error('Expense not found'),{status:404});
      const previousNotes=String(before.notes||'');
      const notes=previousNotes?`${previousNotes}\n${note}`:note;
      if(notes.length>10000) throw Object.assign(new Error('Existing notes are at the maximum length; shorten them before appending'),{status:400});
      db.prepare('UPDATE expenses SET notes=? WHERE identification=? AND deleted_at IS NULL').run(notes,identification);
      db.prepare('INSERT INTO source_record_audit(source_type,source_identification,action,previous_payload,new_payload,reason) VALUES (?,?,?,?,?,?)')
        .run('expenses',identification,'updated',JSON.stringify({notes:previousNotes}),JSON.stringify({notes}), 'Bulk expense note appended');
      return {identification,notes};
    })();
    res.json(result);
  } catch(e:any) {
    const status=Number(e.status)||(String(e.message||'').includes('requires manager')?403:400);
    res.status(status).json({error:e.message||'Could not append expense note'});
  }
});
app.patch('/api/cars/:identification/notes', (req,res) => {
  try {
    requireRole('manager');
    const identification=Number(req.params.identification);
    if(!Number.isSafeInteger(identification)||identification<=0) return res.status(400).json({error:'Vehicle ID must be a positive safe integer'});
    if(!req.body||typeof req.body!=='object'||Array.isArray(req.body)) return res.status(400).json({error:'Request body must be an object'});
    if(typeof req.body.notes!=='string') return res.status(400).json({error:'Vehicle notes must be text'});
    if(typeof req.body.expected_notes!=='string') return res.status(400).json({error:'Expected original vehicle notes are required'});
    const notes=String(req.body.notes).trim();
    if(notes.length>2000) return res.status(400).json({error:'Vehicle notes must be 2,000 characters or fewer'});
    const result=db.transaction(()=>{
      const before:any=db.prepare('SELECT notes FROM cars WHERE identification=? AND deleted_at IS NULL').get(identification);
      if(!before) throw Object.assign(new Error('Vehicle not found'),{status:404});
      const previousNotes=String(before.notes||'');
      if(previousNotes!==req.body.expected_notes) throw Object.assign(new Error('Vehicle notes changed elsewhere; reload before saving'),{status:409});
      db.prepare('UPDATE cars SET notes=? WHERE identification=? AND deleted_at IS NULL').run(notes,identification);
      db.prepare('INSERT INTO source_record_audit(source_type,source_identification,action,previous_payload,new_payload,reason) VALUES (?,?,?,?,?,?)')
        .run('cars',identification,'updated',JSON.stringify({notes:previousNotes}),JSON.stringify({notes}), 'Vehicle notes edited through quick edit');
      return {identification,notes};
    })();
    res.json(result);
  } catch(e:any) {
    const status=Number(e.status)||(String(e.message||'').includes('requires manager')?403:400);
    res.status(status).json({error:e.message||'Could not save vehicle notes'});
  }
});
const managerOnlyVehicleFields = new Set([
  'vin','trim','purchase_price','vehicle_sales_taxes','vehicle_registration_fees','vehicle_administration_fees',
  'gross_acquisition_outlay','cash_down_payment','manufacturer_rebate','net_acquisition_outlay',
  'loan_lender','loan_borrower','loan_co_borrower','loan_agreement_reference','loan_rate_type',
  'loan_original_amount','loan_annual_interest_rate','loan_term_months','loan_amortization_months','loan_start_date',
  'loan_monthly_payment','loan_payment_frequency','loan_payment_day','loan_first_payment_date','loan_maturity_date',
  'loan_balloon_payment','loan_total_interest','loan_contractual_total_interest','loan_contractual_total_repayments',
  'loan_payment_bank','loan_interest_method','loan_rental_authorization_status','loan_processing_delay_rule',
  'loan_bank_holidays_json','loan_current_balance','loan_balance_effective_date',
]);
app.put('/api/:table/:identification', (req,res) => {
  const t=req.params.table;
  if(!allowed.has(t)) return res.status(404).json({error:'Not found'});
  let identification:number;
  let body:any;
  try { const prepared=prepareSqliteUpdate(t,req.params.identification,req.body??{},db.prepare(`PRAGMA table_info(${t})`).all() as any[],`PUT /api/${t}/:identification`); identification=prepared.identification;body=prepared.body; }
  catch(e:any) { return res.status(400).json({error:e.message}); }
  if(t==='cars'&&Object.prototype.hasOwnProperty.call(body,'vin')) {
    try { body.vin=normalizeVehicleVin(body.vin); }
    catch(e:any) { return res.status(400).json({error:e.message}); }
  }
  if(t==='cars'&&Object.prototype.hasOwnProperty.call(body,'loan_processing_delay_rule')&&body.loan_processing_delay_rule!=='unresolved'&&body.loan_processing_delay_rule!=='next_business_day')
    return res.status(400).json({error:'Unsupported loan processing-delay rule'});
  if(t==='cars'&&Object.prototype.hasOwnProperty.call(body,'loan_bank_holidays_json')) {
    try { body.loan_bank_holidays_json=JSON.stringify(normalizeBankHolidayDates(body.loan_bank_holidays_json)); }
    catch(e:any) { return res.status(400).json({error:e.message}); }
  }
  const requestColumns=Object.keys(body);
  if(t==='cars'&&requestColumns.some((column)=>managerOnlyVehicleFields.has(column))) {
    try { requireRole('manager'); }
    catch(e:any) { return res.status(403).json({error:e.message}); }
  }
  try {
    if(t==='expenses') requireRole('manager'); else requireRole('staff');
    if(t==='cars'||t==='valuations') {
      const active:any=db.prepare(`SELECT identification FROM ${t} WHERE identification=? AND deleted_at IS NULL`).get(identification);
      if(!active) return res.status(404).json({error:t==='cars'?'Vehicle not found':'Valuation not found'});
    }
    if(t==='expenses') {
      const existing:any=db.prepare('SELECT * FROM expenses WHERE identification=? AND deleted_at IS NULL').get(identification);
      if(!existing) return res.status(404).json({error:'Expense not found'});
      body=normalizeExpensePayload(body,existing);
      const paidCents=Number((db.prepare("SELECT COALESCE(SUM(amount_cents),0) AS amount FROM expense_payments WHERE expense_identification=? AND status='posted'").get(identification) as any).amount);
      const editedAmountCents=Math.round(Math.abs(Number(body.amount||0))*100);
      if(paidCents>editedAmountCents) throw new Error('The revised expense cannot be lower than payments already recorded. Add a traceable refund or correction first.');
      const oldIsReimbursement=String(existing.treatment)==='insurance_reimbursement'||String(existing.category).toLowerCase().includes('insurance reimbursement');
      const newIsReimbursement=String(body.treatment)==='insurance_reimbursement'||String(body.category).toLowerCase().includes('insurance reimbursement');
      const linkedInsurance=db.prepare('SELECT * FROM insurance_records WHERE expense_identification=? OR reimbursement_expense_identification=?').get(identification,identification) as any;
      if(linkedInsurance) {
        const protectedFields=['amount','date','category','treatment','vehicle_identification','rental_identification','entity_identification'];
        if(protectedFields.some(key=>String(body[key]??existing[key]??'')!==String(existing[key]??''))) throw new Error('This expense is linked to a monthly insurance record. Preserve its posted history and use a dated adjustment for accounting corrections.');
      }
      if(paidCents>0&&Number(existing.entity_identification||0)!==Number(body.entity_identification||0)) throw new Error('The expense entity cannot change after payments have been posted.');
      if(paidCents>0&&(oldIsReimbursement!==newIsReimbursement||String(existing.treatment)!==String(body.treatment)||String(existing.category).toLowerCase().includes('finance payment')!==String(body.category).toLowerCase().includes('finance payment'))) throw new Error('The accounting type or entity cannot change after payments have been posted. Record a traceable correction instead.');
    }
    if(t==='rentals') {
      const existing:any=db.prepare('SELECT * FROM rentals WHERE identification=? AND deleted_at IS NULL').get(identification);
      if(!existing) return res.status(404).json({error:'Rental not found'});
      const proposedStart=String(body.start_date??existing.start_date), proposedEnd=String(body.end_date??existing.end_date), proposedVehicle=Number(body.vehicle_identification??existing.vehicle_identification);
      if(body.availability_override_reason) { requireRole('administrator'); if(!String(body.availability_override_reason).trim()) throw new Error('Availability override requires a reason'); }
      const proposedRental={...existing,identification,vehicle_identification:proposedVehicle,start_date:proposedStart,end_date:proposedEnd};
      body.vehicle_assignments_json=validateRentalAssignmentsForSave(proposedRental,body.vehicle_assignments_json??existing.vehicle_assignments_json,identification,Boolean(body.availability_override_reason));
      if(!requestColumns.includes('vehicle_assignments_json')) requestColumns.push('vehicle_assignments_json');
      const currentTimeline=validateVehicleAssignments(existing,existing.vehicle_assignments_json||'[]',new Set((db.prepare('SELECT identification FROM cars').all() as {identification:number}[]).map((row)=>Number(row.identification))));
      const nextTimeline=JSON.parse(String(body.vehicle_assignments_json));
      const assignmentChanged=!currentTimeline.valid||JSON.stringify(currentTimeline.assignments)!==JSON.stringify(nextTimeline);
      const termsChanged=['start_date','end_date','contract_amount_cents','entity_identification'].some((key)=>Object.prototype.hasOwnProperty.call(body,key)&&String(body[key]??'')!==String(existing[key]??''));
      const posted=db.prepare("SELECT 1 FROM journal_entries WHERE source_type='rental_recognition' AND source_identification=? LIMIT 1").get(identification);
      const hasPayments=db.prepare("SELECT 1 FROM rental_payments WHERE rental_identification=? AND status='posted' LIMIT 1").get(identification);
      const hasLinkedExpenses=db.prepare("SELECT 1 FROM expenses WHERE rental_identification=? AND deleted_at IS NULL LIMIT 1").get(identification);
      const entityChanged=Object.prototype.hasOwnProperty.call(body,'entity_identification')&&String(body.entity_identification??'')!==String(existing.entity_identification??'');
      if(entityChanged&&(posted||hasPayments)) throw new Error('The operating entity cannot change after rental accounting entries or payments exist.');
      if(assignmentChanged&&(posted||hasPayments||hasLinkedExpenses)) throw new Error('This rental has posted revenue, payments, or linked expenses. Vehicle assignment changes are blocked until an auditable reconciliation preview and approval workflow is completed.');
      if(termsChanged&&posted) throw new Error('This rental already has posted revenue. Use a dated contract adjustment to preserve the accounting audit trail.');
      if(termsChanged&&hasPayments) throw new Error('This rental already has payments. Use a dated contract adjustment to preserve the payment and accounting history.');
    }
  } catch(e:any) { return res.status(400).json({error:e.message}); }
  const cols=[...requestColumns];
  if(t==='expenses') for(const key of ['amount','treatment','recurring_monthly','accounting_review_status']) if(!cols.includes(key)) cols.push(key);
  try {
    const result=db.transaction(() => {
      const before:any=db.prepare(`SELECT * FROM ${t} WHERE identification=?`).get(identification);
      if(t==='expenses') {
        const existing:any=db.prepare('SELECT * FROM expenses WHERE identification=?').get(identification);
        const classificationFields=['category','treatment','entity_identification','vehicle_identification','rental_identification','amount','date','incurred_date','tax_amount_cents','tax_treatment','input_tax_credit_status','gst_amount_cents','pst_amount_cents'];
        const classificationChanged=classificationFields.some((key)=>Object.prototype.hasOwnProperty.call(body,key)&&String(body[key]??'')!==String(existing[key]??''));
        if(classificationChanged&&body.accounting_review_status!=='confirmed') body.accounting_review_status='unassigned';
        const version=Number(existing.accounting_version||1)+1;
        reverseActiveSourceJournals(db,'expense',identification,businessToday(),'Expense edited');
        body.accounting_version=version;
        if(!cols.includes('accounting_version')) cols.push('accounting_version');
      }
      db.prepare(`UPDATE ${t} SET ${cols.map(c=>`${c}=@${c}`).join(',')} WHERE identification=@identification`).run({...body,identification});
      const row:any=db.prepare(`SELECT * FROM ${t} WHERE identification=?`).get(identification);
      if(t==='cars') {
        const changed=[...managerOnlyVehicleFields].filter((field)=>Object.prototype.hasOwnProperty.call(body,field)&&String(before[field]??'')!==String(row[field]??''));
        if(changed.length) {
          const prior=Object.fromEntries(changed.map((field)=>[field,before[field]??null]));
          const next=Object.fromEntries(changed.map((field)=>[field,row[field]??null]));
          const revision=Number((db.prepare('SELECT COALESCE(MAX(revision_number),0)+1 AS next FROM vehicle_financing_revisions WHERE vehicle_identification=?').get(identification) as any).next);
          db.prepare("INSERT INTO vehicle_financing_revisions(vehicle_identification,revision_number,action,previous_payload,new_payload,actor_name,actor_role,reason) VALUES (?,?,'manual_edit',?,?,?,?,?)")
            .run(identification,revision,JSON.stringify(prior),JSON.stringify(next),actorName,actorRole,'Vehicle financing terms edited through vehicle details');
        }
      }
      if(t==='rentals'&&body.availability_override_reason) db.prepare('INSERT INTO rental_authorization_audit(actor_name,actor_role,action,rental_identification,previous_payload,new_payload,reason) VALUES (?,?,\'availability_override\',?,?,?,?)').run(actorName,actorRole,identification,JSON.stringify(before),JSON.stringify(row),String(body.availability_override_reason));
      if(t==='rentals') db.prepare('INSERT INTO rental_authorization_audit(actor_name,actor_role,action,rental_identification,previous_payload,new_payload,reason) VALUES (?,?,\'rental_updated\',?,?,?,?)').run(actorName,actorRole,identification,JSON.stringify(before),JSON.stringify(row),'Rental record updated');
      if(t==='expenses') postExpenseAccrual(db,row,businessToday());
      if(t==='rentals'&&row.accounting_review_status==='confirmed'&&row.entity_identification&&row.contract_amount_cents!==null) { ensureRentalBaseContractTerm(db,row); postRentalRecognitionThrough(db,row,businessToday()); }
      db.prepare('INSERT INTO source_record_audit(source_type,source_identification,action,previous_payload,new_payload,reason) VALUES (?,?,?,?,?,?)').run(t,identification,'updated',JSON.stringify(before),JSON.stringify(row),'Record updated through application');
      if(row.accounting_review_status==='confirmed') db.prepare("UPDATE accounting_review_flags SET status='resolved',resolved_at=CURRENT_TIMESTAMP WHERE source_type=? AND source_identification=? AND status='open' AND reason='Confirm entity ownership and accounting treatment'").run(t==='cars'?'car':t==='rentals'?'rental':'expense',identification);
      else if(t==='expenses') db.prepare("INSERT OR IGNORE INTO accounting_review_flags(source_type,source_identification,reason) VALUES ('expense',?,'Confirm entity ownership and accounting treatment')").run(identification);
      return row;
    })();
    res.json(result);
  } catch(e:any) {res.status(400).json({error:e.message});}
});
app.delete('/api/:table/:identification', (req,res) => {
  const t=req.params.table;
  if(!allowed.has(t)) return res.status(404).json({error:'Not found'});
  const id=Number(req.params.identification);
  const row:any=db.prepare(`SELECT * FROM ${t} WHERE identification=?`).get(id);
  if(!row) return res.status(404).json({error:'Record not found'});
  if(['cars','rentals','expenses','valuations'].includes(t)&&row.deleted_at) return res.status(404).json({error:'Active record not found'});
  try {
    requireRole('manager');
    db.transaction(() => {
      const date=businessToday();
      if(t==='expenses') {
        reverseActiveSourceJournals(db,'expense',id,date,'Expense deleted by user');
        const payments=db.prepare("SELECT identification FROM expense_payments WHERE expense_identification=? AND status='posted'").all(id) as {identification:number}[];
        for(const payment of payments) reverseActiveSourceJournals(db,'expense_payment',payment.identification,date,'Parent expense deleted by user');
      }
      if(t==='rentals') {
        reverseActiveSourceJournals(db,'rental_recognition',id,date,'Rental deleted by user');
        const payments=db.prepare("SELECT identification FROM rental_payments WHERE rental_identification=? AND status='posted'").all(id) as {identification:number}[];
        for(const payment of payments) reverseActiveSourceJournals(db,'rental_payment',payment.identification,date,'Parent rental deleted by user');
      }
      if(t==='valuations') db.prepare('UPDATE valuations SET deleted_at=? WHERE identification=?').run(date,id);
      else db.prepare(`UPDATE ${t} SET deleted_at=?,accounting_review_status='archived' WHERE identification=?`).run(date,id);
      if(t==='rentals') db.prepare('INSERT INTO rental_authorization_audit(actor_name,actor_role,action,rental_identification,previous_payload,new_payload,reason) VALUES (?,?,\'rental_archived\',?,?,?,?)').run(actorName,actorRole,id,JSON.stringify(row),JSON.stringify({deleted_at:date,accounting_review_status:'archived'}),'Rental archived');
      if(t==='rentals') db.prepare("UPDATE rental_payments SET status='void',void_reason='Parent rental deleted by user' WHERE rental_identification=? AND status='posted'").run(id);
      if(t==='expenses') db.prepare("UPDATE expense_payments SET status='void',void_reason='Parent expense deleted by user' WHERE expense_identification=? AND status='posted'").run(id);
      db.prepare('INSERT INTO source_record_audit(source_type,source_identification,action,previous_payload,reason) VALUES (?,?,?,?,?)').run(t,id,'deleted',JSON.stringify(row),'Record archived by user; related journals reversed');
    })();
    res.json({ok:true});
  } catch(e:any) { res.status(400).json({error:e.message}); }
});
app.get('/api/receipt/:filename', (req,res) => { const f=path.basename(req.params.filename); const full=path.join(receiptDir,f); if(!fs.existsSync(full)) return res.sendStatus(404); res.sendFile(full); });
app.post('/api/restore', (req,res) => {
  try { requireRole('manager'); } catch(e:any) { return res.status(403).json({error:e.message}); }
  const parsed=parseBackupJson(Buffer.isBuffer(req.body)?req.body:Buffer.from(JSON.stringify(req.body??{})));
  if(!parsed.valid) return res.status(400).json({error:parsed.error});
  const input=parsed.input;
  const required=['cars','rentals','expenses','valuations'];
  const inputTables=input?.version===2?input.tables:input;
  if(!input||!inputTables||required.some((table)=>!Array.isArray(inputTables[table]))) return res.status(400).json({error:'Invalid backup file'});
  const receiptValidation=validateBackupReceipts(input);
  if(!receiptValidation.valid) return res.status(400).json({error:receiptValidation.error});
  const hasAccounting=Number((db.prepare(`SELECT
    (SELECT COUNT(*) FROM journal_entries)+(SELECT COUNT(*) FROM rental_payments)+(SELECT COUNT(*) FROM rental_payment_reconciliations)+(SELECT COUNT(*) FROM confirmed_receipt_clearings)+(SELECT COUNT(*) FROM expense_payments)+
    (SELECT COUNT(*) FROM contract_adjustments)+(SELECT COUNT(*) FROM rental_contract_terms)+(SELECT COUNT(*) FROM source_record_audit)+
    (SELECT COUNT(*) FROM rental_assignment_reconciliation_actions)+(SELECT COUNT(*) FROM rental_switch_price_terms) AS count`).get() as any).count)>0;
  const hasAvailabilityBlocks=Number((db.prepare('SELECT COUNT(*) AS count FROM fleet_availability_blocks').get() as any).count)>0;
  if(input.version!==2&&hasAccounting) return res.status(409).json({error:'This legacy backup does not contain accounting journals or payment history. Export a version 2 backup before restoring.'});
  if(hasAvailabilityBlocks&&(input.version!==2||!Array.isArray(inputTables.fleet_availability_blocks))) return res.status(409).json({error:'This backup does not contain restorable fleet availability blocks. Export a current version 2 backup before restoring.'});
  const hasReconciliationActions=Number((db.prepare('SELECT COUNT(*) AS count FROM rental_assignment_reconciliation_actions').get() as any).count)>0;
  if(input.version===2&&hasReconciliationActions&&!Array.isArray(inputTables.rental_assignment_reconciliation_actions)) return res.status(409).json({error:'This version 2 backup predates rental assignment reconciliation history. Export a current backup before restoring.'});
  const hasRentalSwitchTerms=Number((db.prepare('SELECT COUNT(*) AS count FROM rental_switch_price_terms').get() as any).count)>0;
  if(input.version===2&&hasRentalSwitchTerms&&!Array.isArray(inputTables.rental_switch_price_terms)) return res.status(409).json({error:'This version 2 backup predates rental vehicle-switch price history. Export a current backup before restoring.'});
  const hasConfirmedReceiptClearings=Number((db.prepare('SELECT COUNT(*) AS count FROM confirmed_receipt_clearings').get() as any).count)>0;
  if(input.version===2&&hasConfirmedReceiptClearings&&!Array.isArray(inputTables.confirmed_receipt_clearings)) return res.status(409).json({error:'This backup does not preserve confirmed receipt clearing history. Export a current backup before restoring.'});
  const reimbursementRowCount=Number((db.prepare('SELECT (SELECT COUNT(*) FROM customer_reimbursement_receipts)+(SELECT COUNT(*) FROM customer_reimbursement_allocations)+(SELECT COUNT(*) FROM customer_reimbursement_receipt_audit) AS count').get() as any).count);
  if(input.version===2&&reimbursementRowCount>0&&customerReimbursementBackupTables.some(table=>!Array.isArray(inputTables[table]))) return res.status(409).json({error:'This backup predates customer reimbursement receipt history. Export a current version 2 backup before restoring.'});
  const hasFinancingLedger=Number((db.prepare('SELECT (SELECT COUNT(*) FROM vehicle_loan_transactions)+(SELECT COUNT(*) FROM vehicle_loan_reconciliations)+(SELECT COUNT(*) FROM vehicle_financing_documents)+(SELECT COUNT(*) FROM vehicle_financing_revisions) AS count').get() as any).count)>0;
  const financingCarFields=['vin','trim','purchase_price','vehicle_sales_taxes','vehicle_registration_fees','vehicle_administration_fees','gross_acquisition_outlay','cash_down_payment','manufacturer_rebate','net_acquisition_outlay','loan_lender','loan_borrower','loan_co_borrower','loan_agreement_reference','loan_rate_type','loan_original_amount','loan_annual_interest_rate','loan_term_months','loan_amortization_months','loan_start_date','loan_monthly_payment','loan_payment_frequency','loan_payment_day','loan_first_payment_date','loan_maturity_date','loan_balloon_payment','loan_total_interest','loan_contractual_total_interest','loan_contractual_total_repayments','loan_payment_bank','loan_interest_method','loan_rental_authorization_status','loan_processing_delay_rule','loan_bank_holidays_json','loan_current_balance','loan_balance_effective_date'];
  const existingCars=db.prepare('SELECT * FROM cars').all() as Record<string,unknown>[];
  const defaultFinancingValues=new Set(['','[]','unresolved','unverified']);
  const hasVehicleFinancingTerms=existingCars.some((car)=>financingCarFields.some((field)=>{
    const value=car[field];
    if(value==null) return false;
    if(typeof value==='number') return value!==0;
    return !defaultFinancingValues.has(String(value).trim().toLowerCase());
  }));
  if(hasVehicleFinancingTerms&&input.version!==2) return res.status(409).json({error:'This backup does not preserve current vehicle financing terms. Export a current version 2 backup before restoring.'});
  if(hasVehicleFinancingTerms&&(!Array.isArray(inputTables.cars)||inputTables.cars.length===0||inputTables.cars.some((row:any)=>financingCarFields.some((field)=>!Object.prototype.hasOwnProperty.call(row,field))))) return res.status(409).json({error:'This version 2 backup predates current vehicle financing fields or contains no vehicles. Export a current backup before restoring.'});
  if(input.version===2&&hasFinancingLedger&&financingBackupTables.some((table)=>!Array.isArray(inputTables[table]))) return res.status(409).json({error:'This backup predates vehicle financing payment or revision history. Export a current backup before restoring.'});
const optionalBackupTables=['fleet_availability_blocks','rental_assignment_reconciliation_actions','rental_assignment_balance_reconciliation_actions','rental_revenue_allocation_actions','rental_schedule_reconciliations','rental_receipt_split_actions','rental_switch_price_terms','insurance_records','insurance_record_audit','insurance_reimbursements','insurance_reimbursement_audit','vehicle_insurance_premiums',...customerReimbursementBackupTables,'insurance_reimbursement_obligations','insurance_reimbursement_receipt_confirmations','insurance_reimbursement_receipt_corrections','insurance_reimbursement_collection_events','insurance_reimbursement_collection_plans','insurance_reimbursement_collection_plan_versions','insurance_reimbursement_collection_plan_installments','insurance_reimbursement_collection_plan_allocations','rental_insurance_charges','monthly_contract_terms','rental_billing_schedule','rental_mileage_ledger','rental_adjustments','rental_payment_reconciliations','rental_installments','rental_installment_adjustments','rental_payment_allocations','rental_contract_events','rental_authorization_audit','confirmed_receipt_clearings','customer_collection_reminder_settings','customer_collection_reminders','customer_collection_reminder_events',...financingBackupTables];
  if(input.version===2&&backupTables.some((table)=>!Array.isArray(inputTables[table])&&!optionalBackupTables.includes(table))) return res.status(400).json({error:'Accounting backup is incomplete'});
  const backupDir=path.join(dataDir,'backups'); fs.mkdirSync(backupDir,{recursive:true});
  const before:any={exportedAt:new Date().toISOString(),version:2,tables:{}};
  for(const table of backupTables) before.tables[table]=db.prepare(`SELECT * FROM ${table}`).all();
  before.receipts=fs.readdirSync(receiptDir).filter((name)=>/^[a-zA-Z0-9._-]+$/.test(name)).map((name)=>({name,data:fs.readFileSync(path.join(receiptDir,name)).toString('base64')}));
  const safetyData=JSON.stringify(before);
  if(Buffer.byteLength(safetyData)>MAX_BACKUP_BYTES) return res.status(413).json({error:'Current data exceeds the 128 MB safety-backup limit; restore was not started.'});
  const safetyFile=path.join(backupDir,`pre-restore-${randomUUID()}.json`); fs.writeFileSync(safetyFile,safetyData,{flag:'wx'});
  const receiptStage=path.join(dataDir,`.restore-receipts-${randomUUID()}`);
  const previousReceiptStage=path.join(receiptStage,'previous');
  const stagedReceiptDir=path.join(receiptStage,'incoming');
  const replacedReceiptNames:string[]=[];
  const priorReceiptNames=new Set<string>();
  try {
    if(input.version===2) {
      fs.mkdirSync(stagedReceiptDir,{recursive:true});
      fs.mkdirSync(previousReceiptStage,{recursive:true});
      for(const receipt of receiptValidation.receipts) fs.writeFileSync(path.join(stagedReceiptDir,receipt.name),receipt.bytes,{flag:'wx'});
      for(const receipt of receiptValidation.receipts) {
        const destination=path.join(receiptDir,receipt.name);
        if(fs.existsSync(destination)) { fs.copyFileSync(destination,path.join(previousReceiptStage,receipt.name)); priorReceiptNames.add(receipt.name); fs.unlinkSync(destination); }
        replacedReceiptNames.push(receipt.name);
        fs.renameSync(path.join(stagedReceiptDir,receipt.name),destination);
      }
    }
    const restore=db.transaction(()=>{
    const tablesToClear=['customer_reimbursement_receipt_audit','customer_reimbursement_allocations','customer_reimbursement_receipts','customer_collection_reminder_events','customer_collection_reminders','customer_collection_reminder_settings','confirmed_receipt_clearings','insurance_reimbursement_receipt_corrections','insurance_reimbursement_collection_plan_allocations','insurance_reimbursement_collection_plan_installments','insurance_reimbursement_collection_plan_versions','insurance_reimbursement_collection_plans','insurance_reimbursement_collection_events','insurance_reimbursement_receipt_confirmations','insurance_reimbursement_obligations','vehicle_financing_revisions','vehicle_financing_documents','vehicle_loan_reconciliations','vehicle_loan_transactions','rental_assignment_reconciliation_actions','rental_assignment_balance_reconciliation_actions','rental_revenue_allocation_actions','rental_receipt_split_actions','rental_schedule_reconciliations','rental_switch_price_terms','journal_lines','journal_entries','rental_insurance_charges','rental_payment_allocations','rental_installment_adjustments','rental_installments','rental_contract_events','rental_authorization_audit','rental_payment_reconciliations','rental_payments','expense_payments','rental_adjustments','rental_mileage_ledger','rental_billing_schedule','monthly_contract_terms','insurance_reimbursement_audit','insurance_reimbursements','contract_adjustments','rental_contract_terms','insurance_record_audit','insurance_records','vehicle_insurance_premiums','fleet_availability_blocks','source_record_audit','accounting_review_flags','financial_accounts','expenses','rentals','valuations','cars'];
      if(input.version===2) tablesToClear.push('accounts','accounting_entities');
      for(const table of tablesToClear) db.prepare(`DELETE FROM ${table}`).run();
      if(input.version===2) {
        for(const table of ['accounting_entities','accounts','financial_accounts','cars','vehicle_loan_reconciliations','vehicle_financing_documents','vehicle_financing_revisions','fleet_availability_blocks','valuations','rentals','rental_assignment_reconciliation_actions','rental_assignment_balance_reconciliation_actions','rental_schedule_reconciliations','rental_switch_price_terms','expenses','vehicle_loan_transactions','insurance_records','insurance_record_audit','insurance_reimbursements','insurance_reimbursement_audit','vehicle_insurance_premiums','insurance_reimbursement_obligations','insurance_reimbursement_collection_events','insurance_reimbursement_collection_plans','insurance_reimbursement_collection_plan_versions','insurance_reimbursement_collection_plan_installments','insurance_reimbursement_receipt_confirmations','insurance_reimbursement_receipt_corrections','insurance_reimbursement_collection_plan_allocations','rental_contract_terms','rental_revenue_allocation_actions','contract_adjustments','monthly_contract_terms','rental_billing_schedule','rental_mileage_ledger','rental_adjustments','rental_payments','rental_payment_reconciliations','rental_receipt_split_actions','rental_installments','rental_installment_adjustments','rental_payment_allocations','rental_insurance_charges','rental_contract_events','rental_authorization_audit','expense_payments','journal_entries','journal_lines','accounting_review_flags','source_record_audit','confirmed_receipt_clearings','customer_collection_reminder_settings','customer_collection_reminders','customer_collection_reminder_events']) {
          const rows=(inputTables[table]||[]) as Record<string,unknown>[];
          for(const row of rows) {
            if(table==='expenses') { insertExpenseBackupRow(db,row); continue; }
            const safeRow=normalizeSqlitePayload(table,row,db.prepare(`PRAGMA table_info(${table})`).all() as any[],`POST /api/restore tables.${table}`,undefined,true);
            const columns=Object.keys(safeRow);
            if(!columns.length) continue;
            db.prepare(`INSERT INTO ${table} (${columns.join(',')}) VALUES (${columns.map((column)=>`@${column}`).join(',')})`).run(safeRow);
          }
        }
      } else {
        const inserts:any={
          cars:db.prepare('INSERT INTO cars (identification,name,make_model,year,purchase_date,purchase_price,current_value,odometer_km,depreciation_per_km,depreciation_model,annual_decline_rate,residual_value,personal_insurance_monthly,commercial_insurance_daily,loan_original_amount,loan_annual_interest_rate,loan_term_months,loan_start_date,loan_current_balance,loan_balance_effective_date,notes) VALUES (@identification,@name,@make_model,@year,@purchase_date,@purchase_price,@current_value,@odometer_km,@depreciation_per_km,@depreciation_model,@annual_decline_rate,@residual_value,@personal_insurance_monthly,@commercial_insurance_daily,@loan_original_amount,@loan_annual_interest_rate,@loan_term_months,@loan_start_date,@loan_current_balance,@loan_balance_effective_date,@notes)'),
          rentals:db.prepare('INSERT INTO rentals (identification,vehicle_identification,renter,start_date,end_date,start_km,end_km,daily_rate,extra_km_rate,included_km_per_day,extra_km_revenue,other_revenue,notes) VALUES (@identification,@vehicle_identification,@renter,@start_date,@end_date,@start_km,@end_km,@daily_rate,@extra_km_rate,@included_km_per_day,@extra_km_revenue,@other_revenue,@notes)'),
          valuations:db.prepare('INSERT INTO valuations (identification,vehicle_identification,date,odometer_km,market_value,notes) VALUES (@identification,@vehicle_identification,@date,@odometer_km,@market_value,@notes)')
        };
        for(const table of required) for(const row of inputTables[table]) {
          if(table==='expenses') { insertExpenseBackupRow(db,row); continue; }
          const safeRow=normalizeSqlitePayload(table,row,db.prepare(`PRAGMA table_info(${table})`).all() as any[],`POST /api/restore tables.${table}`,undefined,true);
          inserts[table].run(table==='cars'?{...safeRow,loan_current_balance:safeRow.loan_current_balance??0,loan_balance_effective_date:safeRow.loan_balance_effective_date??null}:safeRow);
        }
        for(const table of ['cars','rentals','expenses']) for(const row of db.prepare(`SELECT identification FROM ${table}`).all() as {identification:number}[]) db.prepare('INSERT OR IGNORE INTO accounting_review_flags(source_type,source_identification,reason) VALUES (?,?,?)').run(table==='cars'?'car':table==='rentals'?'rental':'expense',row.identification,'Restored legacy record requires accounting classification');
      }
    });
    restore();
    return res.json({ok:true,safety_backup:safetyFile});
  } catch(e:any) {
    for(const name of replacedReceiptNames) {
      const destination=path.join(receiptDir,name);
      try { if(priorReceiptNames.has(name)) fs.copyFileSync(path.join(previousReceiptStage,name),destination); else if(fs.existsSync(destination)) fs.unlinkSync(destination); } catch {}
    }
    return res.status(400).json({error:e.message,safety_backup:safetyFile});
  } finally {
    try { if(fs.existsSync(receiptStage)) fs.rmSync(receiptStage,{recursive:true,force:true}); } catch {}
  }
});
const dist=path.join(root,'dist'); if(fs.existsSync(dist)){app.use(express.static(dist)); app.get('*',(_req,res)=>res.sendFile(path.join(dist,'index.html')));}
const port=Number(process.env.PORT||8787);
const httpServer=app.listen(port,'127.0.0.1');
let serverIsListening=false;
let shutdownPromise:Promise<void>|null=null;
const closeDatabase=()=>{ if(db.open) db.close(); };
httpServer.once('listening',()=>{
  serverIsListening=true;
  console.log(`Rental Ledger API: http://127.0.0.1:${port}`);
});
httpServer.on('error',(error:any)=>{
  if(!serverIsListening){
    if(error?.code==='EADDRINUSE') console.error(`[server] Port 127.0.0.1:${port} is already in use. No process was terminated; inspect the listener before restarting.`);
    else console.error('[server] HTTP listener failed:',error);
    try { closeDatabase(); } catch(closeError) { console.error('[server] Could not close SQLite after listener failure:',closeError); }
    process.exitCode=1;
    return;
  }
  console.error('[server] HTTP listener error:',error);
  void shutdownServer('listener error',1);
});
function shutdownServer(reason:string,exitCode=0){
  if(shutdownPromise) return shutdownPromise;
  console.info(`[server] Shutting down (${reason}).`);
  shutdownPromise=new Promise<void>((resolve)=>{
    const forceClose=setTimeout(()=>{
      console.warn('[server] Closing remaining HTTP connections after shutdown timeout.');
      httpServer.closeAllConnections?.();
    },10000);
    forceClose.unref();
    if(!httpServer.listening){
      clearTimeout(forceClose);
      try { closeDatabase(); } catch(error) { console.error('[server] Could not close SQLite:',error); process.exitCode=1; }
      if(exitCode) process.exitCode=exitCode;
      resolve();
      return;
    }
    httpServer.close((error)=>{
      clearTimeout(forceClose);
      if(error && (error as NodeJS.ErrnoException).code!=='ERR_SERVER_NOT_RUNNING'){
        console.error('[server] Error while closing HTTP listener:',error);
        process.exitCode=1;
      }
      try { closeDatabase(); } catch(closeError) { console.error('[server] Could not close SQLite:',closeError); process.exitCode=1; }
      if(exitCode) process.exitCode=exitCode;
      console.info('[server] HTTP listener and SQLite connection closed.');
      resolve();
    });
    httpServer.closeIdleConnections?.();
  });
  return shutdownPromise;
}
process.once('SIGINT',()=>{ void shutdownServer('SIGINT',130); });
process.once('SIGTERM',()=>{ void shutdownServer('SIGTERM',143); });
process.once('SIGHUP',()=>{ void shutdownServer('SIGHUP',129); });
