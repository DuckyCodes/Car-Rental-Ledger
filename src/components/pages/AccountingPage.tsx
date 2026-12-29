import { useEffect, useMemo, useState } from "react";
import { ArrowDownToLine, Printer, RefreshCw } from "lucide-react";
import { api } from "../../api";
import { download } from "../../utils/download";
import { money, today } from "../../model";
import type { AccountingEntity } from "../../model";
import { calculateAccountingProfit } from "../../financialCalculations";

type AccountRow = { code: string; name: string; account_type: string; normal_balance: string; debits_cents: number; credits_cents: number; balance_cents: number };
type Summary = {
  accounts: AccountRow[];
  cash_balance_cents: number;
  accounts_receivable_cents: number;
  accounts_payable_cents: number;
  deferred_revenue_cents: number;
  security_deposits_held_cents: number;
  vehicle_loan_liabilities_cents: number;
  shareholder_loan_balance_cents: number;
  shareholder_payable_cents: number;
  shareholder_receivable_cents: number;
  rental_revenue_earned_cents: number;
  other_revenue_cents: number;
  operating_expenses_cents: number;
  interest_expense_cents: number;
  depreciation_expense_cents: number;
  open_review_count: number;
  expense_records_without_payment_count: number;
  cash_reconciliation_required: boolean;
};
type JournalLine = {
  identification: number;
  entry_date: string;
  memo: string;
  source_type: string;
  source_identification: number;
  account_code: string;
  account_name: string;
  debit_cents: number;
  credit_cents: number;
  vehicle_identification: number | null;
  rental_identification: number | null;
  expense_identification: number | null;
};

export function postedCashMovementForPeriod(journal: JournalLine[], from: string, to: string): number {
  return journal.reduce((sum, line) => line.account_code === "1000" && line.entry_date >= from && line.entry_date <= to
    ? sum + line.debit_cents - line.credit_cents
    : sum, 0);
}

const firstDay = (month: string) => `${month}-01`;
const lastDay = (month: string) => new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0, 12).toISOString().slice(0, 10);

export function AccountingPage({ entities }: { entities: AccountingEntity[] }) {
  const currentMonth = today().slice(0, 7);
  const [entityId, setEntityId] = useState(String(entities.find((entity) => entity.entity_type === "corporation")?.identification || 1));
  const [entityName, setEntityName] = useState(entities.find((entity) => String(entity.identification) === entityId)?.name || "");
  const [from, setFrom] = useState(firstDay(currentMonth));
  const [to, setTo] = useState(today());
  const [summary, setSummary] = useState<Summary | null>(null);
  const [balanceSheet, setBalanceSheet] = useState<Summary | null>(null);
  const [journal, setJournal] = useState<JournalLine[]>([]);
  const [receivables, setReceivables] = useState<any[]>([]);
  const [payables, setPayables] = useState<any[]>([]);
  const [payments, setPayments] = useState<any[]>([]);
  const [review, setReview] = useState<any[]>([]);
  const [vehicle, setVehicle] = useState("all");
  const [category, setCategory] = useState("all");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const load = async () => {
    setLoading(true); setError("");
    try {
      const query = `entity_identification=${entityId}&from=${from}&to=${to}`;
      const sinceStart = `entity_identification=${entityId}&from=0001-01-01&to=${to}`;
      const [pnl, bs, ledger, ar, ap, history, flags] = await Promise.all([
        api<Summary>(`/accounting/summary?${query}`),
        api<Summary>(`/accounting/summary?${sinceStart}`),
        api<JournalLine[]>(`/accounting/journal?entity_identification=${entityId}`),
        api<any[]>(`/accounting/receivables?entity_identification=${entityId}`),
        api<any[]>(`/accounting/payables?entity_identification=${entityId}`),
        api<any[]>(`/accounting/payment-history?entity_identification=${entityId}&from=${from}&to=${to}`),
        api<any[]>("/accounting/review"),
      ]);
      setSummary(pnl); setBalanceSheet(bs); setJournal(ledger); setReceivables(ar); setPayables(ap); setPayments(history); setReview(flags);
    } catch (e: any) { setError(e.message); }
    finally { setLoading(false); }
  };
  useEffect(() => { void load(); }, [entityId, from, to]);
  useEffect(() => { setEntityName(entities.find((entity) => String(entity.identification) === entityId)?.name || ""); }, [entityId, entities]);

  const filteredJournal = useMemo(() => journal.filter((line) =>
    line.entry_date >= from && line.entry_date <= to &&
    (vehicle === "all" || String(line.vehicle_identification || "") === vehicle) &&
    (category === "all" || line.account_code === category),
  ), [journal, from, to, vehicle, category]);
  const pnlRevenue = (summary?.rental_revenue_earned_cents || 0) + (summary?.other_revenue_cents || 0);
  const profitMetrics = calculateAccountingProfit({
    revenueCents: pnlRevenue,
    operatingExpensesCents: summary?.operating_expenses_cents || 0,
    interestExpenseCents: summary?.interest_expense_cents || 0,
    depreciationExpenseCents: summary?.depreciation_expense_cents || 0,
  });
  const operatingProfit = profitMetrics.operatingProfitCents;
  const netProfit = profitMetrics.netProfitCents;
  const cashMovement = useMemo(() => postedCashMovementForPeriod(journal, from, to), [journal, from, to]);
  const vehicleResults = useMemo(() => {
    const grouped = new Map<number, Record<string, number>>();
    for (const line of journal) {
      if (!line.vehicle_identification || line.entry_date < from || line.entry_date > to) continue;
      const row = grouped.get(line.vehicle_identification) || {};
      row[line.account_code] = (row[line.account_code] || 0) + Number(line.debit_cents) - Number(line.credit_cents);
      grouped.set(line.vehicle_identification, row);
    }
    return [...grouped].map(([id, balances]) => ({
      id,
      revenue: -(balances["4000"] || 0) - (balances["4100"] || 0),
      operatingCosts: (balances["5000"] || 0) + (balances["6100"] || 0),
      depreciation: balances["6200"] || 0,
      interest: balances["6100"] || 0,
      principalPaid: balances["2300"] || 0,
      cashFlow: balances["1000"] || 0,
    })).sort((a,b)=>a.id-b.id);
  }, [journal,from,to]);
  const csvExport = (filename: string, rows: (string | number)[][]) => {
    const csv = rows.map((row) => row.map((value) => `"${String(value ?? "").replace(/"/g, '""')}"`).join(",")).join("\r\n");
    download(filename, csv, "text/csv");
  };
  const resolveReviewFlag = async (flag: any) => {
    const reason = window.prompt("What records did you check to resolve this review flag?");
    if (!reason?.trim()) return;
    try {
      await api(`/accounting/review/${flag.identification}/resolve`, { method: "POST", body: JSON.stringify({ reason }) });
      await load();
    } catch (e: any) { setError(e.message); }
  };
  const saveEntityName = async () => {
    try {
      const updated = await api<AccountingEntity>(`/accounting/entities/${entityId}`, { method: "PUT", body: JSON.stringify({ name: entityName }) });
      setEntityName(updated.name);
    } catch (e: any) { setError(e.message); }
  };
  const allLines = balanceSheet?.accounts || [];
  const accountBalance = (code: string) => allLines.find((account) => account.code === code)?.balance_cents || 0;
  const totalAssets = ["1000", "1100", "1150", "1500", "2420"].reduce((sum, code) => sum + accountBalance(code), 0) - accountBalance("1590");
  const totalLiabilities = ["2000", "2100", "2200", "2210", "2300", "2400", "2410", "2500"].reduce((sum, code) => sum + accountBalance(code), 0);
  const netIncomeToDate = allLines.filter((account) => account.account_type === "revenue").reduce((sum, account) => sum + account.balance_cents, 0) - allLines.filter((account) => account.account_type === "expense").reduce((sum, account) => sum + account.balance_cents, 0);
  const equityToDate = accountBalance("3000") + accountBalance("3100") + netIncomeToDate;

  return <>
    <div className="toolbar accounting-toolbar">
      <div><h2>Corporate books</h2><p>Posted-book accrual results and dated cash activity from posted journal entries. Legacy expense records remain outside these totals until reviewed and posted.</p></div>
      <div className="row-actions"><button className="secondary" onClick={() => void load()} disabled={loading}><RefreshCw size={15} /> Refresh</button><button className="secondary" onClick={() => window.print()}><Printer size={15} /> Print / PDF</button></div>
    </div>
    <div className="filterbar accounting-filters">
      <select aria-label="Accounting entity" value={entityId} onChange={(e) => setEntityId(e.target.value)}>{entities.map((entity) => <option key={entity.identification} value={entity.identification}>{String(entity.identification)===entityId?entityName:entity.name}</option>)}</select>
      <label>Entity name <input aria-label="Accounting entity name" value={entityName} onChange={(e)=>setEntityName(e.target.value)} /></label><button className="text-button" onClick={()=>void saveEntityName()}>Save name</button>
      <label>From <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
      <label>To <input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
      <button className="text-button" onClick={() => { setFrom(firstDay(currentMonth)); setTo(today()); }}>This month</button>
      {loading && <span className="cell-sub">Updating…</span>}
    </div>
    {error && <div className="error-banner">{error}</div>}
    {summary?.cash_reconciliation_required && <div className="hint-box accounting-warning">Cash balance is a ledger balance, not yet reconciled to a confirmed bank statement. Set a verified opening balance and bank accounts before treating it as available cash.</div>}
    {(summary?.open_review_count || 0) > 0 && <div className="hint-box accounting-warning">{summary?.open_review_count} legacy or ambiguous records need classification. They are excluded from posted accounting totals.</div>}
    <div className="metrics accounting-metrics">
      <MetricCard label="Revenue earned" value={money(pnlRevenue / 100)} hint="Service delivered in selected period" />
      <MetricCard label="Cash received" value={money(payments.filter((p) => ["rental_receipt", "deposit_receipt"].includes(p.type) && p.status === "posted").reduce((s, p) => s + Number(p.amount_cents), 0) / 100)} hint="Completed rental and deposit receipts" />
      <MetricCard label="Customer reimbursements received" value={money(payments.filter((p) => p.type === "customer_reimbursement" && p.status === "posted").reduce((s, p) => s + Number(p.amount_cents), 0) / 100)} hint="Recorded separately from rental revenue; source costs may remain in reimbursement clearing" />
      <MetricCard label="Accounts receivable" value={money((balanceSheet?.accounts_receivable_cents || 0) / 100)} hint="Earned revenue not collected" />
      <MetricCard label="Posted expenses incurred" value={money(((summary?.operating_expenses_cents || 0) + (summary?.interest_expense_cents || 0)) / 100)} hint="Posted operating and interest expense journals" />
      <MetricCard label="Posted accounts payable" value={money((balanceSheet?.accounts_payable_cents || 0) / 100)} hint="Posted AP journal balance; unposted expenses are excluded" />
      <MetricCard label="Posted-book net profit" value={money(netProfit / 100)} hint="Posted revenue less posted expense journals, including posted depreciation" />
      <MetricCard label="Posted ledger cash movement" value={money(cashMovement / 100)} hint="Cash-account journal movement in period, not bank-reconciled" />
      <MetricCard label="Cash balance" value={money((balanceSheet?.cash_balance_cents || 0) / 100)} hint="Unreconciled until bank opening balance is confirmed" />
      <MetricCard label="Deferred revenue" value={money((balanceSheet?.deferred_revenue_cents || 0) / 100)} hint="Advance rental receipts not yet earned" />
      <MetricCard label="Security deposits held" value={money((balanceSheet?.security_deposits_held_cents || 0) / 100)} hint="Refundable deposit liability" />
      <MetricCard label="Vehicle loans" value={money((balanceSheet?.vehicle_loan_liabilities_cents || 0) / 100)} hint="Posted loan principal liability" />
      <MetricCard label="Shareholder balance" value={money(((balanceSheet?.shareholder_loan_balance_cents || 0) + (balanceSheet?.shareholder_payable_cents || 0) - (balanceSheet?.shareholder_receivable_cents || 0)) / 100)} hint="Loan payable and business costs due to shareholder, net of amounts due from shareholder" />
    </div>
    <div className="dashboard-grid accounting-reports">
      <section className="panel accounting-statement">
        <div className="panel-heading"><div><h3>Posted-book Profit and Loss</h3><span>{from} to {to} · accrual basis · posted journal entries only</span></div><button className="text-button" onClick={() => csvExport("profit-and-loss.csv", [["Account","Amount CAD"],...[...(summary?.accounts||[])].filter((a)=>["revenue","expense"].includes(a.account_type)).map((a)=>[`${a.code} ${a.name}`,a.balance_cents/100]),["Net profit",netProfit/100]])}><ArrowDownToLine size={14}/> CSV</button></div>
        <StatementRow label="Rental revenue earned" amount={summary?.rental_revenue_earned_cents || 0} /><StatementRow label="Other revenue" amount={summary?.other_revenue_cents || 0} /><StatementRow label="Total revenue" amount={pnlRevenue} bold />
        <StatementRow label="Operating expenses" amount={-(summary?.operating_expenses_cents || 0)} /><StatementRow label="Financing interest" amount={-(summary?.interest_expense_cents || 0)} /><StatementRow label="Operating profit" amount={operatingProfit} bold /><StatementRow label="Depreciation" amount={-(summary?.depreciation_expense_cents || 0)} /><StatementRow label="Net profit" amount={netProfit} bold />
        <p className="cell-sub">Gross profit is not calculated until expense categories identify cost of service separately. Tax amounts marked for review are not included in tax filings.</p>
      </section>
      <section className="panel accounting-statement">
        <div className="panel-heading"><div><h3>Balance Sheet</h3><span>As of {to}</span></div><button className="text-button" onClick={() => csvExport("balance-sheet.csv", [["Account","Balance CAD"],...allLines.map((a)=>[`${a.code} ${a.name}`,a.balance_cents/100])])}><ArrowDownToLine size={14}/> CSV</button></div>
        <h4>Assets</h4><StatementRow label="Cash and bank" amount={accountBalance("1000")} /><StatementRow label="Accounts receivable" amount={accountBalance("1100")} /><StatementRow label="Potential input tax credits" amount={accountBalance("1150")} /><StatementRow label="Vehicles / improvements" amount={accountBalance("1500")} /><StatementRow label="Accumulated depreciation" amount={-accountBalance("1590")} /><StatementRow label="Due from shareholder" amount={accountBalance("2420")} /><StatementRow label="Total assets" amount={totalAssets} bold />
        <h4>Liabilities</h4><StatementRow label="Posted accounts payable" amount={accountBalance("2000")} /><StatementRow label="Deferred revenue" amount={accountBalance("2100")} /><StatementRow label="Deposits held" amount={accountBalance("2200")} /><StatementRow label="Customer refunds payable" amount={accountBalance("2210")} /><StatementRow label="Customer reimbursements awaiting expense reconciliation" amount={accountBalance("2220")} /><StatementRow label="Vehicle loans" amount={accountBalance("2300")} /><StatementRow label="Shareholder loan / payable" amount={accountBalance("2400")+accountBalance("2410")} /><StatementRow label="GST/HST collected" amount={accountBalance("2500")} /><StatementRow label="Total liabilities" amount={totalLiabilities} bold />
        <h4>Equity</h4><StatementRow label="Contributions / opening balance" amount={accountBalance("3000")+accountBalance("3100")} /><StatementRow label="Retained earnings to date" amount={netIncomeToDate} /><StatementRow label="Total equity" amount={equityToDate} bold /><StatementRow label="Balance check (assets − liabilities − equity)" amount={totalAssets-totalLiabilities-equityToDate} bold />
      </section>
      <section className="panel accounting-statement">
        <div className="panel-heading"><div><h3>Cash Flow</h3><span>{from} to {to} · posted cash entries</span></div></div>
        <StatementRow label="Opening ledger cash (period movement only)" amount={(balanceSheet?.cash_balance_cents || 0)-cashMovement} />
        <StatementRow label="Net operating and financing movement" amount={cashMovement} bold />
        <StatementRow label="Closing ledger cash (unreconciled)" amount={balanceSheet?.cash_balance_cents || 0} bold />
        <p className="cell-sub">This is posted ledger movement, not a bank statement reconciliation. Only posted payment transactions affect cash. Across the active Expense Ledger, {summary?.expense_records_without_payment_count ?? 0} records have no linked payment row. Their payment status is unknown and those records are not evidence of zero expense or zero amounts owed.</p>
      </section>
      <section className="panel accounting-statement">
        <div className="panel-heading"><div><h3>Accounts Receivable</h3><span>Posted earned revenue, with confirmed but unreconciled rental receipts shown separately</span></div></div>
        <div className="table-panel" tabIndex={0} role="region" aria-label="Accounts receivable balances"><table><thead><tr><th>Customer / rental</th><th>Oldest</th><th>Posted-book AR</th><th>Confirmed rent receipt, unreconciled</th><th>Contract balance after confirmed receipts</th></tr></thead><tbody>{receivables.map((row)=><tr key={row.rental_identification}><td>{row.customer||"Rental"} · #{row.rental_identification}</td><td>{row.oldest_date}</td><td>{money(row.balance_cents/100)}</td><td>{money(Number(row.confirmed_rental_receipt_unreconciled_cents||0)/100)}</td><td>{row.renter_balance_after_confirmed_receipts_cents==null?"Needs review":money(row.renter_balance_after_confirmed_receipts_cents/100)}</td></tr>)}{!receivables.length&&<tr><td colSpan={5}>No posted receivables.</td></tr>}</tbody></table></div>
      </section>
      <section className="panel accounting-statement">
        <div className="panel-heading"><div><h3>Posted Accounts Payable</h3><span>Unpaid expense balances entered as posted journals</span></div></div>
        <div className="table-panel" tabIndex={0} role="region" aria-label="Accounts payable balances"><table><thead><tr><th>Vendor / expense</th><th>Oldest</th><th>Balance</th></tr></thead><tbody>{payables.map((row)=><tr key={row.expense_identification}><td>{row.vendor||row.description||row.category} · #{row.expense_identification}</td><td>{row.oldest_date}</td><td>{money(row.balance_cents/100)}</td></tr>)}{!payables.length&&<tr><td colSpan={3}>No posted payables.</td></tr>}</tbody></table></div>
      </section>
    </div>
    <section className="panel accounting-ledger">
      <div className="panel-heading"><div><h3>Vehicle accounting activity</h3><span>{from} to {to} · posted journals only</span></div></div>
      <div className="table-panel" tabIndex={0} role="region" aria-label="Vehicle accounting activity by vehicle"><table><thead><tr><th>Vehicle</th><th>Revenue earned</th><th>Operating costs including interest</th><th>Depreciation</th><th>Principal repaid</th><th>Net cash flow</th><th>Result after interest, before depreciation</th></tr></thead><tbody>{vehicleResults.map((row)=><tr key={row.id}><td>Vehicle #{row.id}</td><td>{money(row.revenue/100)}</td><td>{money(row.operatingCosts/100)}</td><td>{money(row.depreciation/100)}</td><td>{money(row.principalPaid/100)}</td><td>{money(row.cashFlow/100)}</td><td>{money((row.revenue-row.operatingCosts)/100)}</td></tr>)}{!vehicleResults.length&&<tr><td colSpan={7}>No vehicle-classified accounting entries in this period.</td></tr>}</tbody></table></div>
      <p className="cell-sub">Legacy records without confirmed vehicle/entity links are excluded. Vehicle equity requires a verified market valuation and current lender balance.</p>
    </section>
    <section className="panel accounting-ledger">
      <div className="panel-heading"><div><h3>Payment history</h3><span>Dated customer receipts, refunds, deposits, and expense payments</span></div><button className="text-button" onClick={() => csvExport("payment-history.csv", [["Date","Type","Counterparty","Method","Reference","Status","Amount CAD"],...payments.map((p)=>[p.transaction_date,p.type,p.counterparty,p.payment_method,p.transaction_reference,p.status,p.amount_cents/100])])}><ArrowDownToLine size={14}/> CSV</button></div>
      <div className="table-panel" tabIndex={0} role="region" aria-label="Dated payment history"><table><thead><tr><th>Date</th><th>Type</th><th>Counterparty</th><th>Method / reference</th><th>Status</th><th>Amount</th></tr></thead><tbody>{payments.map((p)=><tr key={`${p.source_type}-${p.identification}`}><td>{p.transaction_date}</td><td>{String(p.type).replace(/_/g," ")}</td><td>{p.counterparty||"—"}</td><td>{p.payment_method} · {p.transaction_reference||"—"}</td><td>{p.status}</td><td>{money(p.amount_cents/100)}</td></tr>)}{!payments.length&&<tr><td colSpan={6}>No payments in this period.</td></tr>}</tbody></table></div>
    </section>
    <section className="panel accounting-ledger">
      <div className="panel-heading"><div><h3>Trial Balance & General Ledger</h3><span>Every journal source remains traceable</span></div><button className="text-button" onClick={() => csvExport("general-ledger.csv", [["Date","Memo","Source","Source ID","Account","Debit CAD","Credit CAD","Vehicle","Rental","Expense"],...filteredJournal.map((line)=>[line.entry_date,line.memo,line.source_type,line.source_identification,`${line.account_code} ${line.account_name}`,line.debit_cents/100,line.credit_cents/100,line.vehicle_identification||"",line.rental_identification||"",line.expense_identification||""])])}><ArrowDownToLine size={14}/> Export CSV</button></div>
      <div className="accounting-filter-row"><label>Vehicle <select value={vehicle} onChange={(e)=>setVehicle(e.target.value)}><option value="all">All vehicles</option></select></label><label>Account <select value={category} onChange={(e)=>setCategory(e.target.value)}><option value="all">All accounts</option>{allLines.map((account)=><option key={account.code} value={account.code}>{account.code} · {account.name}</option>)}</select></label></div>
      <div className="table-panel" tabIndex={0} role="region" aria-label="Trial balance accounts"><table><thead><tr><th>Account</th><th>Debits</th><th>Credits</th><th>Balance</th></tr></thead><tbody>{allLines.map((account)=><tr key={account.code}><td>{account.code} · {account.name}</td><td>{money(account.debits_cents/100)}</td><td>{money(account.credits_cents/100)}</td><td>{money(account.balance_cents/100)}</td></tr>)}</tbody></table></div>
      <div className="table-panel" tabIndex={0} role="region" aria-label="General ledger journal details"><table><thead><tr><th>Date</th><th>Memo / source</th><th>Account</th><th>Debit</th><th>Credit</th></tr></thead><tbody>{filteredJournal.map((line,index)=><tr key={`${line.identification}-${index}`}><td>{line.entry_date}</td><td>{line.memo}<span className="cell-sub">{line.source_type} #{line.source_identification}</span></td><td>{line.account_code} · {line.account_name}</td><td>{line.debit_cents?money(line.debit_cents/100):"—"}</td><td>{line.credit_cents?money(line.credit_cents/100):"—"}</td></tr>)}</tbody></table></div>
    </section>
    <section className="panel accounting-ledger"><div className="panel-heading"><div><h3>Classification and reconciliation review</h3><span>Legacy records remain unposted until classified</span></div></div>
      {review.length ? <div className="table-panel" tabIndex={0} role="region" aria-label="Classification and reconciliation review flags"><table><thead><tr><th>Source</th><th>Record</th><th>Review reason</th><th /></tr></thead><tbody>{review.map((flag)=><tr key={flag.identification}><td>{flag.source_type}</td><td>#{flag.source_identification}</td><td>{flag.reason}</td><td><button className="text-button" onClick={()=>void resolveReviewFlag(flag)}>Mark reviewed</button></td></tr>)}</tbody></table></div> : <p className="cell-sub">No open review flags.</p>}
    </section>
  </>;
}

function MetricCard({ label, value, hint }: { label: string; value: string; hint: string }) {
  return <div className="metric-card"><div className="metric-top"><span>{label}</span></div><strong className="metric-value">{value}</strong><span className="metric-hint">{hint}</span></div>;
}

function StatementRow({ label, amount, bold = false }: { label: string; amount: number; bold?: boolean }) {
  return <div className={`accounting-statement-row ${bold ? "bold" : ""}`}><span>{label}</span><strong>{money(amount / 100)}</strong></div>;
}
