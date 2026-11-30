import express from 'express';
import cors from 'cors';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { adjustRentalContract, ensureRentalBaseContractTerm, getLedgerAccountBalanceCents, installAccountingSchema, postExpenseAccrual, postJournal, postRentalRecognitionThrough, recordExpensePayment, recordRentalPayment, reverseActiveSourceJournals } from './accounting';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const dataDir = path.join(root, 'data');
const receiptDir = path.join(dataDir, 'receipts');
fs.mkdirSync(receiptDir, { recursive: true });
const db = new Database(path.join(dataDir, 'rental-ledger.sqlite'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.exec(`
CREATE TABLE IF NOT EXISTS cars (identification INTEGER PRIMARY KEY, name TEXT NOT NULL, make_model TEXT DEFAULT '', year INTEGER, purchase_date TEXT, purchase_price REAL DEFAULT 0, current_value REAL DEFAULT 0, odometer_km REAL DEFAULT 0, depreciation_per_km REAL DEFAULT 0.15, notes TEXT DEFAULT '', created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS rentals (identification INTEGER PRIMARY KEY, vehicle_identification INTEGER NOT NULL REFERENCES cars(identification) ON DELETE CASCADE, renter TEXT DEFAULT '', start_date TEXT NOT NULL, end_date TEXT NOT NULL, start_km REAL DEFAULT 0, end_km REAL DEFAULT 0, daily_rate REAL DEFAULT 0, extra_km_rate REAL DEFAULT 0, included_km_per_day REAL DEFAULT 0, extra_km_revenue REAL DEFAULT 0, other_revenue REAL DEFAULT 0, late_fee REAL NOT NULL DEFAULT 0, add_on_fee REAL NOT NULL DEFAULT 0, notes TEXT DEFAULT '', created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS expenses (identification INTEGER PRIMARY KEY, vehicle_identification INTEGER REFERENCES cars(identification) ON DELETE SET NULL, rental_identification INTEGER REFERENCES rentals(identification) ON DELETE SET NULL, date TEXT NOT NULL, category TEXT NOT NULL, description TEXT DEFAULT '', amount REAL NOT NULL DEFAULT 0, treatment TEXT NOT NULL DEFAULT 'operating', receipt_path TEXT DEFAULT '', notes TEXT DEFAULT '', created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS valuations (identification INTEGER PRIMARY KEY, vehicle_identification INTEGER NOT NULL REFERENCES cars(identification) ON DELETE CASCADE, date TEXT NOT NULL, odometer_km REAL DEFAULT 0, market_value REAL NOT NULL DEFAULT 0, notes TEXT DEFAULT '', created_at TEXT DEFAULT CURRENT_TIMESTAMP);
`);
const rentalColumns = db.prepare('PRAGMA table_info(rentals)').all() as {name:string}[];
if (!rentalColumns.some(column => column.name === 'manually_entered_total_kilometres')) db.exec('ALTER TABLE rentals ADD COLUMN manually_entered_total_kilometres REAL NOT NULL DEFAULT 0');
if (!rentalColumns.some(column => column.name === 'commercial_insurance_used')) db.exec('ALTER TABLE rentals ADD COLUMN commercial_insurance_used INTEGER NOT NULL DEFAULT 0');
 for (const [name, definition] of [['booking_source',"TEXT NOT NULL DEFAULT 'Direct'"],['direct_total_income','REAL NOT NULL DEFAULT 0'],['turo_gross_income','REAL NOT NULL DEFAULT 0'],['turo_discount','REAL NOT NULL DEFAULT 0'],['turo_fee','REAL NOT NULL DEFAULT 0'],['turo_provincial_sales_tax','REAL NOT NULL DEFAULT 0'],['turo_goods_services_tax','REAL NOT NULL DEFAULT 0'],['on_trip_charging_fee','REAL NOT NULL DEFAULT 0'],['post_trip_charging_fee','REAL NOT NULL DEFAULT 0'],['ticket_fee','REAL NOT NULL DEFAULT 0'],['late_fee','REAL NOT NULL DEFAULT 0'],['add_on_fee','REAL NOT NULL DEFAULT 0'],['other_platform_fee','REAL NOT NULL DEFAULT 0'],['damage_fee','REAL NOT NULL DEFAULT 0'],['admin_fee','REAL NOT NULL DEFAULT 0'],['cleaning_fee','REAL NOT NULL DEFAULT 0'],['deposit_collected','REAL NOT NULL DEFAULT 0'],['deposit_returned','REAL NOT NULL DEFAULT 0']] as const) {
  if (!rentalColumns.some(column => column.name === name)) db.exec(`ALTER TABLE rentals ADD COLUMN ${name} ${definition}`);
}
if (!(db.prepare('PRAGMA table_info(rentals)').all() as {name:string}[]).some(column => column.name === 'drop_off_fee')) db.exec('ALTER TABLE rentals ADD COLUMN drop_off_fee REAL NOT NULL DEFAULT 0');
const expenseColumns = db.prepare('PRAGMA table_info(expenses)').all() as {name:string}[];
if (!expenseColumns.some(column => column.name === 'recurring_monthly')) db.exec('ALTER TABLE expenses ADD COLUMN recurring_monthly INTEGER NOT NULL DEFAULT 0');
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
const legacyColumns:Record<string,string[]> = { cars: ['id'], rentals: ['id','car_id','vehicle_id'], expenses: ['id','car_id','vehicle_id','rental_id'], valuations: ['id','car_id','vehicle_id'] };
for (const [table, columnsToRename] of Object.entries(legacyColumns)) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as {name:string}[];
  for (const oldColumn of columnsToRename) {
    const newColumn = oldColumn === 'id' ? 'identification' : (oldColumn === 'car_id' || oldColumn === 'vehicle_id') ? 'vehicle_identification' : 'rental_identification';
    if (columns.some(column => column.name === oldColumn) && !columns.some(column => column.name === newColumn)) db.exec(`ALTER TABLE ${table} RENAME COLUMN ${oldColumn} TO ${newColumn}`);
  }
}
installAccountingSchema(db);
// Version 2 adds a period-level insurance register. Existing expenses and journals
// remain the accounting source of truth; links below prevent duplicate postings.
db.transaction(() => {
  db.exec(`CREATE TABLE IF NOT EXISTS insurance_records (
    identification INTEGER PRIMARY KEY,
    vehicle_identification INTEGER NOT NULL REFERENCES cars(identification),
    rental_identification INTEGER REFERENCES rentals(identification) ON DELETE SET NULL,
    period_start TEXT NOT NULL,
    period_end TEXT NOT NULL,
    coverage_start TEXT NOT NULL,
    coverage_end TEXT NOT NULL,
    provider TEXT NOT NULL DEFAULT '',
    policy_reference TEXT NOT NULL DEFAULT '',
    amount_cents INTEGER NOT NULL CHECK(amount_cents >= 0),
    currency TEXT NOT NULL DEFAULT 'CAD',
    responsibility TEXT NOT NULL CHECK(responsibility IN ('company','renter','shareholder')),
    actual_payer TEXT NOT NULL DEFAULT '',
    recipient TEXT NOT NULL DEFAULT '',
    payment_date TEXT,
    payment_status TEXT NOT NULL DEFAULT 'unpaid' CHECK(payment_status IN ('unpaid','partial','paid','direct','not_applicable')),
    payment_method TEXT NOT NULL DEFAULT '',
    reimbursement_expected_cents INTEGER NOT NULL DEFAULT 0 CHECK(reimbursement_expected_cents >= 0),
    expense_identification INTEGER REFERENCES expenses(identification) ON DELETE SET NULL,
    reimbursement_expense_identification INTEGER REFERENCES expenses(identification) ON DELETE SET NULL,
    receipt_path TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK(period_end >= period_start), CHECK(coverage_end >= coverage_start)
  );
  CREATE INDEX IF NOT EXISTS insurance_records_vehicle_period_idx ON insurance_records(vehicle_identification,period_start,period_end);
  CREATE INDEX IF NOT EXISTS insurance_records_rental_idx ON insurance_records(rental_identification);
  CREATE TABLE IF NOT EXISTS insurance_record_audit (
    identification INTEGER PRIMARY KEY,
    insurance_identification INTEGER NOT NULL REFERENCES insurance_records(identification),
    action TEXT NOT NULL CHECK(action IN ('created','updated')),
    previous_payload TEXT,
    new_payload TEXT NOT NULL,
    recorded_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  INSERT OR IGNORE INTO schema_migrations(version,name) VALUES (2,'monthly insurance records and audit');`);
})();
db.transaction(() => {
  const throughDate = new Date().toISOString().slice(0,10);
  const rentals = db.prepare("SELECT * FROM rentals WHERE deleted_at IS NULL AND entity_identification IS NOT NULL AND contract_amount_cents IS NOT NULL").all() as any[];
  for (const rental of rentals) postRentalRecognitionThrough(db,rental,throughDate);
})();
const app = express(); app.use(cors({ origin: 'http://127.0.0.1:5173' })); app.use(express.json({ limit: '15mb' }));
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
const normalizeExpensePayload = (input:any, existing:any = {}) => {
  const body = { ...existing, ...input };
  const category = String(body.category || '');
  const previousCategory = String(existing.category || '');
  const isReimbursement = category.toLowerCase().includes('reimbursement') && category.toLowerCase().includes('insurance');
  const expenseDate = String(body.date || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(expenseDate) ||
      Number.isNaN(Date.parse(`${expenseDate}T00:00:00Z`)) ||
      new Date(`${expenseDate}T00:00:00Z`).toISOString().slice(0, 10) !== expenseDate)
    throw new Error('Expense date must be a valid calendar date');
  if (body.rental_identification !== null && body.rental_identification !== undefined && body.rental_identification !== '') {
    const rentalId = Number(body.rental_identification);
    if (!Number.isInteger(rentalId) || rentalId <= 0) throw new Error('Choose a valid rental');
    const rental:any = db.prepare('SELECT vehicle_identification FROM rentals WHERE identification=?').get(rentalId);
    if (!rental) throw new Error('Linked rental was not found');
    if (body.vehicle_identification && Number(body.vehicle_identification) !== Number(rental.vehicle_identification))
      throw new Error('The expense vehicle must match the linked rental');
    body.rental_identification = rentalId;
    body.vehicle_identification = Number(rental.vehicle_identification);
  }
  const requiresVehicle = isReimbursement || category.toLowerCase().includes('finance payment');
  if (requiresVehicle && !(Number.isInteger(Number(body.vehicle_identification)) && Number(body.vehicle_identification) > 0))
    throw new Error('Choose a vehicle for insurance reimbursements and finance payments');
  const amount = Number(body.amount);
  if (!Number.isFinite(amount)) throw new Error('Expense amount must be a valid number');
  if (amount < 0 && !isReimbursement) throw new Error('Only insurance reimbursements can be entered as negative amounts');
  body.amount = Math.round(Math.abs(amount) * 100) / 100 * (isReimbursement ? -1 : 1);
  if (isReimbursement) {
    body.treatment = 'insurance_reimbursement';
    body.recurring_monthly = 0;
  } else if (
    String(body.treatment) === 'insurance_reimbursement' ||
    (String(body.treatment) === 'loan_principal' &&
      previousCategory.toLowerCase().includes('finance payment') &&
      previousCategory.toLowerCase().includes('principal') &&
      !(category.toLowerCase().includes('finance payment') && category.toLowerCase().includes('principal')))
  ) {
    body.treatment = category.toLowerCase().includes('finance payment') && category.toLowerCase().includes('principal')
      ? 'loan_principal'
      : 'operating';
  }
  if (category.toLowerCase().includes('finance payment') && category.toLowerCase().includes('principal'))
    body.treatment = 'loan_principal';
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
  const status = contract === null ? 'needs_review' : net <= 0 && refunded > 0 ? 'refunded' : refunded > 0 && net < contract ? 'partially_refunded' : net === 0 ? 'unpaid' : net < contract ? 'partially_paid' : net === contract ? 'paid' : 'overpaid';
  return {
    contract_amount_cents: contract,
    total_received_cents: received,
    total_refunded_cents: refunded,
    net_received_cents: net,
    remaining_balance_cents: contract === null ? null : Math.max(0, contract - net),
    overpaid_cents: contract === null ? null : Math.max(0, net - contract),
    payment_status: status,
    deposit_received_cents: Number(totals.deposit_received_cents),
    deposit_refunded_cents: Number(totals.deposit_refunded_cents),
    deposit_retained_cents: Number(totals.deposit_retained_cents),
    deposit_held_cents: Math.max(0, Number(totals.deposit_received_cents) - Number(totals.deposit_refunded_cents) - Number(totals.deposit_retained_cents)),
  };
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
  const cashAccounts = db.prepare("SELECT COUNT(*) AS count FROM financial_accounts WHERE entity_identification=? AND active=1 AND reconciliation_status!='reconciled'").get(entityId) as any;
  res.json({
    entity_identification:entityId,from,to,accounts:balances.map((row) => ({...row,balance_cents:row.normal_balance==='debit'?Number(row.debits_cents)-Number(row.credits_cents):Number(row.credits_cents)-Number(row.debits_cents)})),
    cash_balance_cents:amount('1000'),accounts_receivable_cents:amount('1100'),accounts_payable_cents:-amount('2000'),
    deferred_revenue_cents:-amount('2100'),security_deposits_held_cents:-amount('2200'),vehicle_loan_liabilities_cents:-amount('2300'),
    shareholder_loan_balance_cents:-amount('2400'),shareholder_payable_cents:-amount('2410'),shareholder_receivable_cents:amount('2420'),
    rental_revenue_earned_cents:-amount('4000'),other_revenue_cents:-amount('4100'),operating_expenses_cents:amount('5000'),
    interest_expense_cents:amount('6100'),depreciation_expense_cents:amount('6200'),open_review_count:reviewCount,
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
  res.json(rows);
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
    ORDER BY transaction_date DESC,identification DESC`).all(entityId,from,to,entityId,from,to);
  res.json(rows);
});
app.get('/api/rentals/:identification/payments', (req,res) => {
  const rentalId=Number(req.params.identification);
  const payments=db.prepare('SELECT * FROM rental_payments WHERE rental_identification=? ORDER BY transaction_date DESC,identification DESC').all(rentalId);
  const rental=db.prepare('SELECT identification,start_date,end_date,contract_amount_cents FROM rentals WHERE identification=?').get(rentalId);
  res.json({payments,summary:rentalPaymentSummary(rentalId),rental});
});
app.post('/api/rentals/:identification/contract-adjustments', (req,res) => {
  const rentalId=Number(req.params.identification);
  try {
    const result=db.transaction(()=>adjustRentalContract(db,{...req.body,rental_identification:rentalId}))();
    res.json({...result,summary:rentalPaymentSummary(rentalId)});
  } catch(e:any) { res.status(400).json({error:e.message}); }
});
app.post('/api/rentals/:identification/payments', (req,res) => {
  const rentalId=Number(req.params.identification);
  const body={...req.body,rental_identification:rentalId};
  try {
    const saved=db.transaction(() => recordRentalPayment(db,body))();
    res.json({payment:saved,summary:rentalPaymentSummary(rentalId)});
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
      reverseActiveSourceJournals(db,'rental_payment',paymentId,new Date().toISOString().slice(0,10),reason);
      db.prepare("UPDATE rental_payments SET status='void' WHERE identification=?").run(paymentId);
    })();
    res.json({ok:true,summary:rentalPaymentSummary(rentalId)});
  } catch(e:any) { res.status(400).json({error:e.message}); }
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
    db.transaction(()=>{
      reverseActiveSourceJournals(db,'expense_payment',paymentId,new Date().toISOString().slice(0,10),reason);
      db.prepare("UPDATE expense_payments SET status='void',void_reason=? WHERE identification=?").run(reason,paymentId);
    })();
    res.json({ok:true,summary:expensePaymentSummary(expenseId)});
  } catch(e:any) { res.status(400).json({error:e.message}); }
});
app.get('/api/insurance-records', (_req,res) => {
  const rows=db.prepare(`SELECT i.*, COALESCE((SELECT SUM(ABS(e.amount)*100) FROM expenses e WHERE e.identification=i.reimbursement_expense_identification AND e.deleted_at IS NULL),0) AS reimbursement_recorded_cents FROM insurance_records i ORDER BY i.period_start DESC,i.identification DESC`).all();
  res.json(rows);
});
app.post('/api/insurance-records', (req,res) => saveInsuranceRecord(req,res));
app.put('/api/insurance-records/:identification', (req,res) => saveInsuranceRecord(req,res,Number(req.params.identification)));
function saveInsuranceRecord(req:any,res:any,id?:number) {
  const b=req.body||{};
  try {
    const vehicle=Number(b.vehicle_identification), rentalId=b.rental_identification?Number(b.rental_identification):null;
    if(!Number.isInteger(vehicle)||!db.prepare('SELECT 1 FROM cars WHERE identification=?').get(vehicle)) throw new Error('Choose a valid vehicle');
    if(rentalId) { const rental:any=db.prepare('SELECT vehicle_identification FROM rentals WHERE identification=?').get(rentalId); if(!rental||Number(rental.vehicle_identification)!==vehicle) throw new Error('Rental must belong to the selected vehicle'); }
    const responsibility=String(b.responsibility||''); if(!['company','renter','shareholder'].includes(responsibility)) throw new Error('Choose who is responsible for the insurance');
    const start=String(b.period_start||''), end=String(b.period_end||''), covStart=String(b.coverage_start||start), covEnd=String(b.coverage_end||end);
    const isDate=(value:string)=>/^\d{4}-\d{2}-\d{2}$/.test(value)&&!Number.isNaN(Date.parse(`${value}T12:00:00`));
    if(!isDate(start)||!isDate(end)||!isDate(covStart)||!isDate(covEnd)||end<start||covEnd<covStart) throw new Error('Enter valid coverage and rental period dates');
    const amount=Math.round(Number(b.amount_cents ?? Number(b.amount||0)*100));
    const reimbursement=Math.round(Number(b.reimbursement_expected_cents||0));
    if(!Number.isSafeInteger(amount)||amount<0||!Number.isSafeInteger(reimbursement)||reimbursement<0||reimbursement>amount) throw new Error('Insurance and reimbursement amounts must be valid; reimbursement cannot exceed the insurance amount');
    const status=String(b.payment_status||(responsibility==='renter'?'direct':'unpaid'));
    if(!['unpaid','partial','paid','direct','not_applicable'].includes(status)) throw new Error('Choose a valid payment status');
    if(responsibility==='renter'&&status!=='direct') throw new Error('Renter-direct insurance does not create a company payment status');
    if(responsibility==='company'&&!b.expense_identification) throw new Error('Link company-responsible insurance to its expense so accounting is recorded only once');
    if(b.expense_identification) { const exp:any=db.prepare('SELECT vehicle_identification,rental_identification,treatment,category FROM expenses WHERE identification=? AND deleted_at IS NULL').get(Number(b.expense_identification)); if(!exp||Number(exp.vehicle_identification)!==vehicle) throw new Error('Linked expense must belong to this vehicle'); if(String(exp.category).toLowerCase().includes('reimbursement')) throw new Error('Link the original insurance expense here, not its reimbursement'); }
    if(b.reimbursement_expense_identification) { const exp:any=db.prepare('SELECT vehicle_identification,treatment,category FROM expenses WHERE identification=? AND deleted_at IS NULL').get(Number(b.reimbursement_expense_identification)); if(!exp||Number(exp.vehicle_identification)!==vehicle||!(String(exp.treatment)==='insurance_reimbursement'||String(exp.category).toLowerCase().includes('insurance reimbursement'))) throw new Error('Link a matching insurance reimbursement entry'); }
    const data={vehicle_identification:vehicle,rental_identification:rentalId,period_start:start,period_end:end,coverage_start:covStart,coverage_end:covEnd,provider:String(b.provider||'').slice(0,200),policy_reference:String(b.policy_reference||'').slice(0,120),amount_cents:amount,currency:String(b.currency||'CAD').slice(0,3),responsibility,actual_payer:String(b.actual_payer||(responsibility==='company'?'Corporation':responsibility==='renter'?'Renter':'Shareholder')).slice(0,120),recipient:String(b.recipient||'').slice(0,200),payment_date:b.payment_date||null,payment_status:status,payment_method:String(b.payment_method||'').slice(0,80),reimbursement_expected_cents:reimbursement,expense_identification:b.expense_identification?Number(b.expense_identification):null,reimbursement_expense_identification:b.reimbursement_expense_identification?Number(b.reimbursement_expense_identification):null,receipt_path:String(b.receipt_path||'').slice(0,500),notes:String(b.notes||'').slice(0,2000)};
    const saved=db.transaction(()=>{ const before=id?db.prepare('SELECT * FROM insurance_records WHERE identification=?').get(id) as any:null; if(id&&!before) throw new Error('Insurance record not found');
      if(id&&before.expense_identification&&Number(before.expense_identification)!==Number(data.expense_identification)) throw new Error('Do not unlink a posted expense from a historical insurance period');
      if(id) db.prepare(`UPDATE insurance_records SET vehicle_identification=@vehicle_identification,rental_identification=@rental_identification,period_start=@period_start,period_end=@period_end,coverage_start=@coverage_start,coverage_end=@coverage_end,provider=@provider,policy_reference=@policy_reference,amount_cents=@amount_cents,currency=@currency,responsibility=@responsibility,actual_payer=@actual_payer,recipient=@recipient,payment_date=@payment_date,payment_status=@payment_status,payment_method=@payment_method,reimbursement_expected_cents=@reimbursement_expected_cents,expense_identification=@expense_identification,reimbursement_expense_identification=@reimbursement_expense_identification,receipt_path=@receipt_path,notes=@notes,updated_at=CURRENT_TIMESTAMP WHERE identification=@id`).run({...data,id});
      else id=Number(db.prepare(`INSERT INTO insurance_records(vehicle_identification,rental_identification,period_start,period_end,coverage_start,coverage_end,provider,policy_reference,amount_cents,currency,responsibility,actual_payer,recipient,payment_date,payment_status,payment_method,reimbursement_expected_cents,expense_identification,reimbursement_expense_identification,receipt_path,notes) VALUES (@vehicle_identification,@rental_identification,@period_start,@period_end,@coverage_start,@coverage_end,@provider,@policy_reference,@amount_cents,@currency,@responsibility,@actual_payer,@recipient,@payment_date,@payment_status,@payment_method,@reimbursement_expected_cents,@expense_identification,@reimbursement_expense_identification,@receipt_path,@notes)`).run(data).lastInsertRowid);
      const row=db.prepare('SELECT * FROM insurance_records WHERE identification=?').get(id) as any;
      db.prepare('INSERT INTO insurance_record_audit(insurance_identification,action,previous_payload,new_payload) VALUES (?,?,?,?)').run(id,before?'updated':'created',before?JSON.stringify(before):null,JSON.stringify(row)); return row; })(); res.json(saved);
  } catch(e:any) {res.status(400).json({error:e.message});}
}
app.get('/api/:table', (req,res) => { const t=req.params.table; if(!allowed.has(t)) return res.status(404).json({error:'Not found'}); const where=['cars','rentals','expenses'].includes(t)?'WHERE deleted_at IS NULL':''; const rows=db.prepare(`SELECT * FROM ${t} ${where} ORDER BY identification DESC`).all(); res.json(rows); });
app.post('/api/:table', (req,res) => {
  const t=req.params.table;
  if(!allowed.has(t)) return res.status(404).json({error:'Not found'});
  let body=req.body ?? {};
  try { if(t==='expenses') body=normalizeExpensePayload(body); }
  catch(e:any) { return res.status(400).json({error:e.message}); }
  const cols=Object.keys(body).filter(k=>/^[a-z_]+$/.test(k));
  if(!cols.length) return res.status(400).json({error:'No fields'});
  try {
    const stmt=db.prepare(`INSERT INTO ${t} (${cols.join(',')}) VALUES (${cols.map(c=>`@${c}`).join(',')})`);
    const result=db.transaction(() => {
      const inserted=stmt.run(body);
      const row:any=db.prepare(`SELECT * FROM ${t} WHERE identification=?`).get(inserted.lastInsertRowid);
      if(t==='expenses') postExpenseAccrual(db,row);
      if(t==='rentals'&&row.accounting_review_status==='confirmed'&&row.entity_identification&&row.contract_amount_cents!==null) { ensureRentalBaseContractTerm(db,row); postRentalRecognitionThrough(db,row,new Date().toISOString().slice(0,10)); }
      db.prepare('INSERT INTO source_record_audit(source_type,source_identification,action,new_payload,reason) VALUES (?,?,?,?,?)').run(t,row.identification,'created',JSON.stringify(row),'Record created');
      if(row.accounting_review_status!=='confirmed') db.prepare('INSERT OR IGNORE INTO accounting_review_flags(source_type,source_identification,reason) VALUES (?,?,?)').run(t==='cars'?'car':t==='rentals'?'rental':'expense',row.identification,'Confirm entity ownership and accounting treatment');
      return row;
    })();
    res.json(result);
  } catch(e:any) { res.status(400).json({error:e.message}); }
});
app.put('/api/:table/:identification', (req,res) => {
  const t=req.params.table;
  if(!allowed.has(t)) return res.status(404).json({error:'Not found'});
  const identification=Number(req.params.identification);
  let body=req.body ?? {};
  try {
    if(t==='expenses') {
      const existing:any=db.prepare('SELECT * FROM expenses WHERE identification=?').get(identification);
      if(!existing) return res.status(404).json({error:'Expense not found'});
      body=normalizeExpensePayload(body,existing);
      const paidCents=Number((db.prepare("SELECT COALESCE(SUM(amount_cents),0) AS amount FROM expense_payments WHERE expense_identification=? AND status='posted'").get(identification) as any).amount);
      const editedAmountCents=Math.round(Math.abs(Number(body.amount||0))*100);
      if(paidCents>editedAmountCents) throw new Error('The revised expense cannot be lower than payments already recorded. Add a traceable refund or correction first.');
      const oldIsReimbursement=String(existing.treatment)==='insurance_reimbursement'||String(existing.category).toLowerCase().includes('insurance reimbursement');
      const newIsReimbursement=String(body.treatment)==='insurance_reimbursement'||String(body.category).toLowerCase().includes('insurance reimbursement');
      if(paidCents>0&&Number(existing.entity_identification||0)!==Number(body.entity_identification||0)) throw new Error('The expense entity cannot change after payments have been posted.');
      if(paidCents>0&&(oldIsReimbursement!==newIsReimbursement||String(existing.treatment)!==String(body.treatment)||String(existing.category).toLowerCase().includes('finance payment')!==String(body.category).toLowerCase().includes('finance payment'))) throw new Error('The accounting type or entity cannot change after payments have been posted. Record a traceable correction instead.');
    }
    if(t==='rentals') {
      const existing:any=db.prepare('SELECT * FROM rentals WHERE identification=? AND deleted_at IS NULL').get(identification);
      if(!existing) return res.status(404).json({error:'Rental not found'});
      const termsChanged=['start_date','end_date','contract_amount_cents','entity_identification'].some((key)=>Object.prototype.hasOwnProperty.call(body,key)&&String(body[key]??'')!==String(existing[key]??''));
      const posted=db.prepare("SELECT 1 FROM journal_entries WHERE source_type='rental_recognition' AND source_identification=? LIMIT 1").get(identification);
      const hasPayments=db.prepare("SELECT 1 FROM rental_payments WHERE rental_identification=? AND status='posted' LIMIT 1").get(identification);
      const entityChanged=Object.prototype.hasOwnProperty.call(body,'entity_identification')&&String(body.entity_identification??'')!==String(existing.entity_identification??'');
      if(entityChanged&&(posted||hasPayments)) throw new Error('The operating entity cannot change after rental accounting entries or payments exist.');
      if(termsChanged&&posted) throw new Error('This rental already has posted revenue. Use a dated contract adjustment to preserve the accounting audit trail.');
      if(termsChanged&&hasPayments) throw new Error('This rental already has payments. Use a dated contract adjustment to preserve the payment and accounting history.');
    }
  } catch(e:any) { return res.status(400).json({error:e.message}); }
  const cols=Object.keys(req.body ?? {}).filter(k=>/^[a-z_]+$/.test(k));
  if(t==='expenses') for(const key of ['amount','treatment','recurring_monthly']) if(!cols.includes(key)) cols.push(key);
  try {
    const result=db.transaction(() => {
      const before:any=db.prepare(`SELECT * FROM ${t} WHERE identification=?`).get(identification);
      if(t==='expenses') {
        const existing:any=db.prepare('SELECT * FROM expenses WHERE identification=?').get(identification);
        const version=Number(existing.accounting_version||1)+1;
        reverseActiveSourceJournals(db,'expense',identification,new Date().toISOString().slice(0,10),'Expense edited');
        body.accounting_version=version;
        if(!cols.includes('accounting_version')) cols.push('accounting_version');
      }
      db.prepare(`UPDATE ${t} SET ${cols.map(c=>`${c}=@${c}`).join(',')} WHERE identification=@identification`).run({...body,identification});
      const row:any=db.prepare(`SELECT * FROM ${t} WHERE identification=?`).get(identification);
      if(t==='expenses') postExpenseAccrual(db,row,new Date().toISOString().slice(0,10));
      if(t==='rentals'&&row.accounting_review_status==='confirmed'&&row.entity_identification&&row.contract_amount_cents!==null) { ensureRentalBaseContractTerm(db,row); postRentalRecognitionThrough(db,row,new Date().toISOString().slice(0,10)); }
      db.prepare('INSERT INTO source_record_audit(source_type,source_identification,action,previous_payload,new_payload,reason) VALUES (?,?,?,?,?,?)').run(t,identification,'updated',JSON.stringify(before),JSON.stringify(row),'Record updated through application');
      if(row.accounting_review_status==='confirmed') db.prepare("UPDATE accounting_review_flags SET status='resolved',resolved_at=CURRENT_TIMESTAMP WHERE source_type=? AND source_identification=? AND status='open' AND reason='Confirm entity ownership and accounting treatment'").run(t==='cars'?'car':t==='rentals'?'rental':'expense',identification);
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
  try {
    db.transaction(() => {
      const date=new Date().toISOString().slice(0,10);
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
      db.prepare(`UPDATE ${t} SET deleted_at=?,accounting_review_status='archived' WHERE identification=?`).run(date,id);
      if(t==='rentals') db.prepare("UPDATE rental_payments SET status='void',void_reason='Parent rental deleted by user' WHERE rental_identification=? AND status='posted'").run(id);
      if(t==='expenses') db.prepare("UPDATE expense_payments SET status='void',void_reason='Parent expense deleted by user' WHERE expense_identification=? AND status='posted'").run(id);
      db.prepare('INSERT INTO source_record_audit(source_type,source_identification,action,previous_payload,reason) VALUES (?,?,?,?,?)').run(t,id,'deleted',JSON.stringify(row),'Record archived by user; related journals reversed');
    })();
    res.json({ok:true});
  } catch(e:any) { res.status(400).json({error:e.message}); }
});
app.post('/api/receipt', (req,res) => { const {name,data}=req.body ?? {}; if(typeof data!=='string'||!data.startsWith('data:')) return res.status(400).json({error:'Invalid receipt'}); const match=data.match(/^data:([^;]+);base64,(.+)$/); if(!match) return res.status(400).json({error:'Invalid file data'}); const ext=({ 'application/pdf':'pdf','image/jpeg':'jpg','image/png':'png','image/webp':'webp' } as Record<string,string>)[match[1]]; if(!ext) return res.status(400).json({error:'Use PDF, JPG, PNG, or WEBP receipts'}); const safe=String(name||'receipt').replace(/[^a-zA-Z0-9._-]/g,'_').slice(0,80); const filename=`${Date.now()}-${safe}.${ext}`; fs.writeFileSync(path.join(receiptDir,filename),Buffer.from(match[2],'base64')); res.json({path:`data/receipts/${filename}`}); });
app.get('/api/receipt/:filename', (req,res) => { const f=path.basename(req.params.filename); const full=path.join(receiptDir,f); if(!fs.existsSync(full)) return res.sendStatus(404); res.sendFile(full); });
const backupTables=['accounting_entities','accounts','financial_accounts','cars','valuations','rentals','expenses','insurance_records','insurance_record_audit','rental_contract_terms','contract_adjustments','rental_payments','expense_payments','journal_entries','journal_lines','accounting_review_flags','source_record_audit'];
app.get('/api/backup', (_req,res) => {
  const out:any={exportedAt:new Date().toISOString(),version:2,tables:{}};
  for(const table of backupTables) out.tables[table]=db.prepare(`SELECT * FROM ${table}`).all();
  out.receipts=fs.readdirSync(receiptDir).filter((name)=>/^[a-zA-Z0-9._-]+$/.test(name)).map((name)=>({name,data:fs.readFileSync(path.join(receiptDir,name)).toString('base64')}));
  res.setHeader('Content-Disposition','attachment; filename="rental-ledger-backup.json"'); res.json(out);
});
app.post('/api/restore', (req,res) => {
  const input=req.body;
  const required=['cars','rentals','expenses','valuations'];
  if(!input||required.some((table)=>!Array.isArray(input[table]))) return res.status(400).json({error:'Invalid backup file'});
  const hasAccounting=Number((db.prepare(`SELECT
    (SELECT COUNT(*) FROM journal_entries)+(SELECT COUNT(*) FROM rental_payments)+(SELECT COUNT(*) FROM expense_payments)+
    (SELECT COUNT(*) FROM contract_adjustments)+(SELECT COUNT(*) FROM rental_contract_terms)+(SELECT COUNT(*) FROM source_record_audit) AS count`).get() as any).count)>0;
  if(input.version!==2&&hasAccounting) return res.status(409).json({error:'This legacy backup does not contain accounting journals or payment history. Export a version 2 backup before restoring.'});
  if(input.version===2&&(!input.tables||backupTables.some((table)=>!Array.isArray(input.tables[table])&&table!=='insurance_records'&&table!=='insurance_record_audit'))) return res.status(400).json({error:'Accounting backup is incomplete'});
  const backupDir=path.join(dataDir,'backups'); fs.mkdirSync(backupDir,{recursive:true});
  const before:any={exportedAt:new Date().toISOString(),version:2,tables:{}};
  for(const table of backupTables) before.tables[table]=db.prepare(`SELECT * FROM ${table}`).all();
  before.receipts=fs.readdirSync(receiptDir).filter((name)=>/^[a-zA-Z0-9._-]+$/.test(name)).map((name)=>({name,data:fs.readFileSync(path.join(receiptDir,name)).toString('base64')}));
  const safetyFile=path.join(backupDir,`pre-restore-${Date.now()}.json`); fs.writeFileSync(safetyFile,JSON.stringify(before));
  try {
    const restore=db.transaction(()=>{
      const tablesToClear=['journal_lines','journal_entries','rental_payments','expense_payments','contract_adjustments','rental_contract_terms','insurance_record_audit','insurance_records','source_record_audit','accounting_review_flags','financial_accounts','expenses','rentals','valuations','cars'];
      if(input.version===2) tablesToClear.push('accounts','accounting_entities');
      for(const table of tablesToClear) db.prepare(`DELETE FROM ${table}`).run();
      if(input.version===2) {
        for(const table of ['accounting_entities','accounts','financial_accounts','cars','valuations','rentals','expenses','rental_contract_terms','contract_adjustments','rental_payments','expense_payments','journal_entries','journal_lines','accounting_review_flags','source_record_audit']) {
          const rows=(input.tables[table]||[]) as Record<string,unknown>[];
          for(const row of rows) {
            const columns=Object.keys(row).filter((column)=>/^[a-z_]+$/.test(column));
            if(!columns.length) continue;
            db.prepare(`INSERT INTO ${table} (${columns.join(',')}) VALUES (${columns.map((column)=>`@${column}`).join(',')})`).run(row);
          }
        }
      } else {
        const inserts:any={
          cars:db.prepare('INSERT INTO cars (identification,name,make_model,year,purchase_date,purchase_price,current_value,odometer_km,depreciation_per_km,depreciation_model,annual_decline_rate,residual_value,personal_insurance_monthly,commercial_insurance_daily,loan_original_amount,loan_annual_interest_rate,loan_term_months,loan_start_date,loan_current_balance,loan_balance_effective_date,notes) VALUES (@identification,@name,@make_model,@year,@purchase_date,@purchase_price,@current_value,@odometer_km,@depreciation_per_km,@depreciation_model,@annual_decline_rate,@residual_value,@personal_insurance_monthly,@commercial_insurance_daily,@loan_original_amount,@loan_annual_interest_rate,@loan_term_months,@loan_start_date,@loan_current_balance,@loan_balance_effective_date,@notes)'),
          rentals:db.prepare('INSERT INTO rentals (identification,vehicle_identification,renter,start_date,end_date,start_km,end_km,daily_rate,extra_km_rate,included_km_per_day,extra_km_revenue,other_revenue,notes) VALUES (@identification,@vehicle_identification,@renter,@start_date,@end_date,@start_km,@end_km,@daily_rate,@extra_km_rate,@included_km_per_day,@extra_km_revenue,@other_revenue,@notes)'),
          expenses:db.prepare('INSERT INTO expenses (identification,vehicle_identification,rental_identification,date,category,description,amount,treatment,receipt_path,notes,recurring_monthly) VALUES (@identification,@vehicle_identification,@rental_identification,@date,@category,@description,@amount,@treatment,@receipt_path,@notes,COALESCE(@recurring_monthly,0))'),
          valuations:db.prepare('INSERT INTO valuations (identification,vehicle_identification,date,odometer_km,market_value,notes) VALUES (@identification,@vehicle_identification,@date,@odometer_km,@market_value,@notes)')
        };
        for(const table of required) for(const row of input[table]) inserts[table].run(table==='cars'?{...row,loan_current_balance:row.loan_current_balance??0,loan_balance_effective_date:row.loan_balance_effective_date??null}:row);
        for(const table of ['cars','rentals','expenses']) for(const row of db.prepare(`SELECT identification FROM ${table}`).all() as {identification:number}[]) db.prepare('INSERT OR IGNORE INTO accounting_review_flags(source_type,source_identification,reason) VALUES (?,?,?)').run(table==='cars'?'car':table==='rentals'?'rental':'expense',row.identification,'Restored legacy record requires accounting classification');
      }
    });
    restore();
    if(input.version===2&&Array.isArray(input.receipts)) for(const receipt of input.receipts) if(receipt&&/^[a-zA-Z0-9._-]+$/.test(receipt.name)&&typeof receipt.data==='string') fs.writeFileSync(path.join(receiptDir,receipt.name),Buffer.from(receipt.data,'base64'));
    res.json({ok:true,safety_backup:safetyFile});
  } catch(e:any) {res.status(400).json({error:e.message,safety_backup:safetyFile});}
});
app.get('/api/health', (_req,res)=>res.json({ok:true}));
const dist=path.join(root,'dist'); if(fs.existsSync(dist)){app.use(express.static(dist)); app.get('*',(_req,res)=>res.sendFile(path.join(dist,'index.html')));}
const port=Number(process.env.PORT||8787); app.listen(port,'127.0.0.1',()=>console.log(`Rental Ledger API: http://127.0.0.1:${port}`));
