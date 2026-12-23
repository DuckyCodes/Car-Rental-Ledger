import { useEffect, useMemo, useState } from "react";
import { calculateCashReserveForecast, type CashReservePlannerInputs, type DatedCashFlow, type DatedCashOutflow } from "../../../cashReservePlanner";

type FlowDraft = { id: string; date: string; amount: string; kind: DatedCashFlow["kind"] };
type OutflowDraft = { id: string; date: string; amount: string; kind: DatedCashOutflow["kind"] };
type Draft = {
  startingCash: string; reserveTarget: string; deposits: string; horizon: string; forecastStartDate: string;
  recurring: string; loan: string; insurance: string; maintenance: string; repair: string;
  inflows: FlowDraft[]; outflows: OutflowDraft[];
};
const STORAGE_KEY = "rental-ledger:cash-reserve-planner:v1";
const today = () => new Date().toISOString().slice(0, 10);
const blank = (): Draft => ({ startingCash: "", reserveTarget: "0", deposits: "0", horizon: "6", forecastStartDate: today(), recurring: "0", loan: "0", insurance: "0", maintenance: "0", repair: "0", inflows: [], outflows: [] });
const loadDraft = (): Draft => {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return blank();
    const value = JSON.parse(raw) as Partial<Draft>;
    return { ...blank(), ...value, inflows: Array.isArray(value.inflows) ? value.inflows : [], outflows: Array.isArray(value.outflows) ? value.outflows : [] };
  } catch { return blank(); }
};
const cents = (value: string): number | null => value.trim() === "" || !Number.isFinite(Number(value)) ? null : Math.round(Number(value) * 100);
const safeCents = (value: string) => cents(value) ?? -1;
const addMonths = (date: string, count: number) => {
  const [year, month, day] = date.split("-").map(Number);
  const result = new Date(Date.UTC(year, month - 1 + count, Math.min(day, new Date(Date.UTC(year, month + count, 0)).getUTCDate())));
  return result.toISOString().slice(0, 10);
};
const formatDate = (date: string | null) => date ?? "None in forecast";

function MoneyField({ label, value, onChange, required = false }: { label: string; value: string; onChange: (value: string) => void; required?: boolean }) {
  return <label className="field"><span>{label}</span><input type="number" inputMode="decimal" min={required ? undefined : "0"} step="0.01" value={value} required={required} onChange={(event) => onChange(event.target.value)} /></label>;
}

export function CashReservePlanningPanel({ money }: { money: (amount: number) => string }) {
  const [draft, setDraft] = useState<Draft>(loadDraft);
  useEffect(() => {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(draft)); } catch { /* Storage can be disabled; forecast remains usable for this visit. */ }
  }, [draft]);
  const update = (key: keyof Omit<Draft, "inflows" | "outflows">, value: string) => setDraft((current) => ({ ...current, [key]: value }));
  const id = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const horizon = Math.max(1, Math.min(60, Math.floor(Number(draft.horizon) || 1)));
  const inputs = useMemo<CashReservePlannerInputs>(() => {
    const scheduledOutflows: DatedCashOutflow[] = draft.outflows.map((row) => ({ date: row.date, amountCents: safeCents(row.amount), kind: row.kind, sourceKey: row.id }));
    return {
      startingCashCents: cents(draft.startingCash), forecastStartDate: draft.forecastStartDate, horizonMonths: horizon,
      reserveTargetCents: safeCents(draft.reserveTarget), refundableDepositLiabilityCents: safeCents(draft.deposits),
      expectedInflows: draft.inflows.map((row) => ({ date: row.date, amountCents: safeCents(row.amount), kind: row.kind, sourceKey: row.id })),
      scheduledOutflows,
      recurringMonthlyExpenseCents: safeCents(draft.recurring) + safeCents(draft.loan) + safeCents(draft.insurance),
      monthlyMaintenanceReserveCents: safeCents(draft.maintenance), monthlyUnexpectedRepairAssumptionCents: safeCents(draft.repair),
    };
  }, [draft, horizon]);
  const forecast = useMemo(() => calculateCashReserveForecast(inputs), [inputs]);
  const removeFlow = (flowId: string) => setDraft((current) => ({ ...current, inflows: current.inflows.filter((row) => row.id !== flowId) }));
  const removeOutflow = (flowId: string) => setDraft((current) => ({ ...current, outflows: current.outflows.filter((row) => row.id !== flowId) }));
  const expected = forecast?.scenarios.expected;

  return <section className="panel cash-reserve-planner" aria-labelledby="cash-reserve-heading">
    <h3 id="cash-reserve-heading">Cash reserve forecast</h3>
    <p>Planning only. Enter total cash held at the forecast start, including refundable deposits. The forecast subtracts deposits as liabilities to show available cash. This tool does not read or change SQLite, posted accounting, or the business database.</p>
    <div className="form-grid">
      <MoneyField label="Total starting cash, including refundable deposits (CAD) · required" value={draft.startingCash} required onChange={(value) => update("startingCash", value)} />
      <MoneyField label="Minimum reserve target (CAD)" value={draft.reserveTarget} onChange={(value) => update("reserveTarget", value)} />
      <MoneyField label="Refundable deposits held (CAD)" value={draft.deposits} onChange={(value) => update("deposits", value)} />
      <label className="field"><span>Forecast starts</span><input type="date" value={draft.forecastStartDate} onChange={(event) => update("forecastStartDate", event.target.value)} /></label>
      <label className="field"><span>Horizon (months)</span><input type="number" min="1" max="60" step="1" value={draft.horizon} onChange={(event) => update("horizon", event.target.value)} /></label>
    </div>
    <h4>Monthly obligations and planning assumptions</h4>
    <p>Monthly amounts are reserved at the start of each forecast month. Dated outflow rows below are for additional one-off obligations only. Do not enter a payment there if it is already covered by these monthly assumptions.</p>
    <div className="form-grid">
      <MoneyField label="Other recurring obligations / month (CAD)" value={draft.recurring} onChange={(value) => update("recurring", value)} />
      <MoneyField label="Debt payments / month (CAD)" value={draft.loan} onChange={(value) => update("loan", value)} />
      <MoneyField label="Insurance / month (CAD)" value={draft.insurance} onChange={(value) => update("insurance", value)} />
      <MoneyField label="Maintenance reserve set aside / month (CAD)" value={draft.maintenance} onChange={(value) => update("maintenance", value)} />
      <MoneyField label="Unexpected repair estimate / month (CAD)" value={draft.repair} onChange={(value) => update("repair", value)} />
    </div>
    <div className="data-grid">
      <section className="panel" aria-labelledby="cash-inflows-heading"><h4 id="cash-inflows-heading">Dated rental receipts and receivables</h4>
        {draft.inflows.map((row) => <div className="form-grid" key={row.id}>
          <label className="field"><span>Date</span><input type="date" value={row.date} onChange={(event) => setDraft((current) => ({ ...current, inflows: current.inflows.map((item) => item.id === row.id ? { ...item, date: event.target.value } : item) }))} /></label>
          <label className="field"><span>Type</span><select value={row.kind} onChange={(event) => setDraft((current) => ({ ...current, inflows: current.inflows.map((item) => item.id === row.id ? { ...item, kind: event.target.value as FlowDraft["kind"] } : item) }))}><option value="rental">Rental receipt</option><option value="receivable">Expected receivable</option></select></label>
          <MoneyField label="Amount (CAD)" value={row.amount} onChange={(amount) => setDraft((current) => ({ ...current, inflows: current.inflows.map((item) => item.id === row.id ? { ...item, amount } : item) }))} />
          <button type="button" className="secondary-button" onClick={() => removeFlow(row.id)}>Remove</button>
        </div>)}
        <button type="button" className="secondary-button" onClick={() => setDraft((current) => ({ ...current, inflows: [...current.inflows, { id: id(), date: current.forecastStartDate, amount: "", kind: "rental" }] }))}>Add receipt or receivable</button>
      </section>
      <section className="panel" aria-labelledby="cash-outflows-heading"><h4 id="cash-outflows-heading">Dated additional one-off outflows</h4>
        {draft.outflows.map((row) => <div className="form-grid" key={row.id}>
          <label className="field"><span>Date</span><input type="date" value={row.date} onChange={(event) => setDraft((current) => ({ ...current, outflows: current.outflows.map((item) => item.id === row.id ? { ...item, date: event.target.value } : item) }))} /></label>
          <label className="field"><span>Type</span><select value={row.kind} onChange={(event) => setDraft((current) => ({ ...current, outflows: current.outflows.map((item) => item.id === row.id ? { ...item, kind: event.target.value as OutflowDraft["kind"] } : item) }))}><option value="loan">Loan payment</option><option value="insurance">Insurance</option><option value="recurring">Recurring obligation</option><option value="maintenance">Maintenance</option><option value="repair">Repair</option></select></label>
          <MoneyField label="Amount (CAD)" value={row.amount} onChange={(amount) => setDraft((current) => ({ ...current, outflows: current.outflows.map((item) => item.id === row.id ? { ...item, amount } : item) }))} />
          <button type="button" className="secondary-button" onClick={() => removeOutflow(row.id)}>Remove</button>
        </div>)}
        <button type="button" className="secondary-button" onClick={() => setDraft((current) => ({ ...current, outflows: [...current.outflows, { id: id(), date: current.forecastStartDate, amount: "", kind: "loan" }] }))}>Add scheduled outflow</button>
      </section>
    </div>
    {!expected ? <p role="status">Enter a starting cash balance and valid nonnegative assumptions to calculate the forecast.</p> : <>
      <div className="metrics" aria-label="Expected cash reserve outcomes">
        <div className="metric-card"><span className="metric-top">Starting available cash</span><strong className="metric-value">{money(forecast!.startingAvailableCashCents / 100)}</strong><small>After refundable deposits</small></div>
        <div className="metric-card"><span className="metric-top">Low-water balance</span><strong className="metric-value">{money(expected.minimumAvailableCashCents / 100)}</strong><small>{expected.minimumAvailableCashDate}</small></div>
        <div className="metric-card"><span className="metric-top">First reserve shortfall</span><strong className="metric-value">{formatDate(expected.firstReserveShortfallDate)}</strong><small>Amount below target at low water: {money(expected.reserveShortfallCents / 100)}</small></div>
        <div className="metric-card"><span className="metric-top">Cash runway</span><strong className="metric-value">{expected.cashRunwayMonths == null ? `Beyond ${horizon} months` : `${expected.cashRunwayMonths} month${expected.cashRunwayMonths === 1 ? "" : "s"}`}</strong><small>First negative balance: {formatDate(expected.firstNegativeCashDate)}</small></div>
      </div>
      <h4>Scenario comparison</h4><p>Conservative assumes 75% of entered receipts and 1.5× repair costs; expected uses entered values; optimistic assumes 110% of receipts and 0.75× repair costs. These are planning assumptions, not booked forecasts.</p><div className="data-grid">{(["conservative", "expected", "optimistic"] as const).map((name) => {
        const scenario = forecast!.scenarios[name];
        return <div className="metric-card" key={name}><strong>{name[0].toUpperCase() + name.slice(1)}</strong><span>Low-water available cash</span><b>{money(scenario.minimumAvailableCashCents / 100)}</b><span>First cash shortfall</span><b>{formatDate(scenario.firstNegativeCashDate)}</b><span>Reserve below target</span><b>{money(scenario.reserveShortfallCents / 100)}</b></div>;
      })}</div>
      <div className="table-wrap"><table><caption>Monthly projected available cash by scenario</caption><thead><tr><th scope="col">Month</th><th scope="col">Opening</th><th scope="col">Expected ending</th><th scope="col">Conservative ending</th><th scope="col">Optimistic ending</th></tr></thead><tbody>{expected.months.map((month, index) => <tr key={month.month}><th scope="row">{month.month}</th><td>{money(month.openingAvailableCashCents / 100)}</td><td>{money(month.closingAvailableCashCents / 100)}</td><td>{money(forecast!.scenarios.conservative.months[index].closingAvailableCashCents / 100)}</td><td>{money(forecast!.scenarios.optimistic.months[index].closingAvailableCashCents / 100)}</td></tr>)}</tbody></table></div>
    </>}
    <small>Assumptions are saved in this browser only; they are not actual cash records and are not included in SQLite backups.</small>
  </section>;
}
