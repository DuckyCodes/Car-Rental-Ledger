import express from 'express';
import cors from 'cors';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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
app.get('/api/:table', (req,res) => { const t=req.params.table; if(!allowed.has(t)) return res.status(404).json({error:'Not found'}); const rows=db.prepare(`SELECT * FROM ${t} ORDER BY identification DESC`).all(); res.json(rows); });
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
    const result=stmt.run(body);
    res.json(db.prepare(`SELECT * FROM ${t} WHERE identification=?`).get(result.lastInsertRowid));
  } catch(e:any) { res.status(400).json({error:e.message}); }
});
app.put('/api/:table/:identification', (req,res) => {
  const t=req.params.table;
  if(!allowed.has(t)) return res.status(404).json({error:'Not found'});
  const identification=Number(req.params.identification);
  let body=req.body ?? {};
  try {
    if(t==='expenses') {
      const existing=db.prepare('SELECT * FROM expenses WHERE identification=?').get(identification);
      if(!existing) return res.status(404).json({error:'Expense not found'});
      body=normalizeExpensePayload(body,existing);
    }
  } catch(e:any) { return res.status(400).json({error:e.message}); }
  const cols=Object.keys(req.body ?? {}).filter(k=>/^[a-z_]+$/.test(k));
  if(t==='expenses') for(const key of ['amount','treatment','recurring_monthly']) if(!cols.includes(key)) cols.push(key);
  try {
    db.prepare(`UPDATE ${t} SET ${cols.map(c=>`${c}=@${c}`).join(',')} WHERE identification=@identification`).run({...body,identification});
    res.json(db.prepare(`SELECT * FROM ${t} WHERE identification=?`).get(identification));
  } catch(e:any) {res.status(400).json({error:e.message});}
});
app.delete('/api/:table/:identification', (req,res) => {
  const t=req.params.table;
  if(!allowed.has(t)) return res.status(404).json({error:'Not found'});
  const row:any=db.prepare(`SELECT * FROM ${t} WHERE identification=?`).get(Number(req.params.identification));
  if(row?.receipt_path) {
    const filename=path.basename(String(row.receipt_path));
    const receiptPath=path.resolve(receiptDir,filename);
    if(path.dirname(receiptPath)===receiptDir) { try { fs.unlinkSync(receiptPath); } catch {} }
  }
  db.prepare(`DELETE FROM ${t} WHERE identification=?`).run(Number(req.params.identification));
  res.json({ok:true});
});
app.post('/api/receipt', (req,res) => { const {name,data}=req.body ?? {}; if(typeof data!=='string'||!data.startsWith('data:')) return res.status(400).json({error:'Invalid receipt'}); const match=data.match(/^data:([^;]+);base64,(.+)$/); if(!match) return res.status(400).json({error:'Invalid file data'}); const ext=({ 'application/pdf':'pdf','image/jpeg':'jpg','image/png':'png','image/webp':'webp' } as Record<string,string>)[match[1]]; if(!ext) return res.status(400).json({error:'Use PDF, JPG, PNG, or WEBP receipts'}); const safe=String(name||'receipt').replace(/[^a-zA-Z0-9._-]/g,'_').slice(0,80); const filename=`${Date.now()}-${safe}.${ext}`; fs.writeFileSync(path.join(receiptDir,filename),Buffer.from(match[2],'base64')); res.json({path:`data/receipts/${filename}`}); });
app.get('/api/receipt/:filename', (req,res) => { const f=path.basename(req.params.filename); const full=path.join(receiptDir,f); if(!fs.existsSync(full)) return res.sendStatus(404); res.sendFile(full); });
app.get('/api/backup', (_req,res) => { const tables=['cars','rentals','expenses','valuations']; const out:any={exportedAt:new Date().toISOString(),version:1}; for(const t of tables) out[t]=db.prepare(`SELECT * FROM ${t}`).all(); res.setHeader('Content-Disposition','attachment; filename="rental-ledger-backup.json"'); res.json(out); });
app.post('/api/restore', (req,res) => { const input=req.body; if(!input || !Array.isArray(input.cars)||!Array.isArray(input.rentals)||!Array.isArray(input.expenses)||!Array.isArray(input.valuations)) return res.status(400).json({error:'Invalid backup file'}); const restore=db.transaction(()=>{ for(const t of ['expenses','rentals','valuations','cars']) db.prepare(`DELETE FROM ${t}`).run(); const inserts:any={cars:db.prepare('INSERT INTO cars (identification,name,make_model,year,purchase_date,purchase_price,current_value,odometer_km,depreciation_per_km,depreciation_model,annual_decline_rate,residual_value,personal_insurance_monthly,commercial_insurance_daily,loan_original_amount,loan_annual_interest_rate,loan_term_months,loan_start_date,loan_current_balance,loan_balance_effective_date,notes) VALUES (@identification,@name,@make_model,@year,@purchase_date,@purchase_price,@current_value,@odometer_km,@depreciation_per_km,@depreciation_model,@annual_decline_rate,@residual_value,@personal_insurance_monthly,@commercial_insurance_daily,@loan_original_amount,@loan_annual_interest_rate,@loan_term_months,@loan_start_date,@loan_current_balance,@loan_balance_effective_date,@notes)'),rentals:db.prepare('INSERT INTO rentals (identification,vehicle_identification,renter,start_date,end_date,start_km,end_km,daily_rate,extra_km_rate,included_km_per_day,extra_km_revenue,other_revenue,notes) VALUES (@identification,@vehicle_identification,@renter,@start_date,@end_date,@start_km,@end_km,@daily_rate,@extra_km_rate,@included_km_per_day,@extra_km_revenue,@other_revenue,@notes)'),expenses:db.prepare('INSERT INTO expenses (identification,vehicle_identification,rental_identification,date,category,description,amount,treatment,receipt_path,notes,recurring_monthly) VALUES (@identification,@vehicle_identification,@rental_identification,@date,@category,@description,@amount,@treatment,@receipt_path,@notes,COALESCE(@recurring_monthly,0))'),valuations:db.prepare('INSERT INTO valuations (identification,vehicle_identification,date,odometer_km,market_value,notes) VALUES (@identification,@vehicle_identification,@date,@odometer_km,@market_value,@notes)')}; for(const t of ['cars','rentals','expenses','valuations']) for(const row of input[t]) inserts[t].run(t==='cars'?{...row,loan_current_balance:row.loan_current_balance??0,loan_balance_effective_date:row.loan_balance_effective_date??null}:row); }); try { restore(); res.json({ok:true}); } catch(e:any) {res.status(400).json({error:e.message});} });
app.get('/api/health', (_req,res)=>res.json({ok:true}));
const dist=path.join(root,'dist'); if(fs.existsSync(dist)){app.use(express.static(dist)); app.get('*',(_req,res)=>res.sendFile(path.join(dist,'index.html')));}
const port=Number(process.env.PORT||8787); app.listen(port,'127.0.0.1',()=>console.log(`Rental Ledger API: http://127.0.0.1:${port}`));
