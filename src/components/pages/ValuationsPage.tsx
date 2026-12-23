import { Metric, Empty } from "../Ui";
import { useState } from "react";
import { api } from "../../api";
import {
  Activity,
  ArrowDownToLine,
  ArrowUpRight,
  CarFront,
  ChartNoAxesCombined,
  CircleDollarSign,
  FileText,
  Gauge,
  Plus,
  Receipt,
  Settings2,
  Trash2,
  Upload,
  Wallet,
  Wrench,
} from "lucide-react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { today, money, num, dateDiff, monthKey, API } from "../../model";
import type { Car, Rental, Expense, Valuation } from "../../model";

type PageContext = {
  cars: Car[];
  rentals: Rental[];
  expenses: Expense[];
  valuations: Valuation[];
  monthRentals: Rental[];
  visibleExpenses: Expense[];
  expensesFor: (identification: number) => Expense[];
  [key: string]: any;
};

export function ValuationsPage({ context }: { context: PageContext }) {
  const [archivedValuations, setArchivedValuations] = useState<{ identification: number; vehicle_identification: number; vehicle_name: string | null; date: string; market_value: number; deleted_at: string }[]>([]);
  const [archivedValuationsLoaded, setArchivedValuationsLoaded] = useState(false);
  const [archivedValuationsError, setArchivedValuationsError] = useState("");
  const [restoringValuationId, setRestoringValuationId] = useState<number | null>(null);
  const {
    month,
    monthRentals,
    chartData,
    setCalculationDetails,
    setMonth,
    cars,
    rentals,
    expenses,
    valuations,
    setTab,
    openNew,
    openEdit,
    remove,
    carName,
    depreciationCar,
    depreciationChartData,
    setDepreciationCarIdentification,
    money,
    num,
    today,
    rentalRevenue,
    rentalDistance,
    rentalDepreciation,
    expensesFor,
    rentalPlatformCosts,
    search,
    setSearch,
    carFilter,
    setCarFilter,
    visibleExpenses,
    exportCsv,
    backup,
    restore,
    editing,
    setEditing,
    setModal,
    save,
    refresh,
    API,
    revenue,
    completedRevenue,
    monthExpenses,
    cashExpenses,
    cashExpenseBreakdown,
    averageRentalRevenue,
    averageKilometres,
    averageDailyKilometres,
    operatingProfit,
    cashProfitBeforePrincipal,
    profit,
    cashFlow,
    principal,
    monthKm,
    estimatedDep,
    averageRevenuePerRentalDay,
    averageBookingLength,
    revenuePerKilometre,
    rentalDays,
    loanBreakdownForMonth,
    loanBreakdownThroughMonth,
    expenseAppliesToMonth,
    expenseAmountForPeriod,
    isManualFinanceEntry,
    insuranceCostForMonth,
    insuranceConfigured,
    totalVehicleKilometres,
    depreciationDescription,
    vehicleCostSummary,
    publicEstimates,
  } = context;
  const loadArchivedValuations = async () => {
    setArchivedValuationsError("");
    setArchivedValuationsLoaded(false);
    try {
      setArchivedValuations(await api<typeof archivedValuations>("/valuations/recently-deleted"));
      setArchivedValuationsLoaded(true);
    } catch (error: any) { setArchivedValuationsError(error.message || "Could not load archived valuations."); }
  };
  const restoreArchivedValuation = async (valuation: typeof archivedValuations[number]) => {
    if (!window.confirm(`Restore valuation #${valuation.identification} for ${valuation.vehicle_name || `vehicle #${valuation.vehicle_identification}`}?`)) return;
    setRestoringValuationId(valuation.identification);
    setArchivedValuationsError("");
    try {
      await api(`/valuations/${valuation.identification}/restore`, { method: "POST" });
      await refresh();
      await loadArchivedValuations();
    } catch (error: any) { setArchivedValuationsError(error.message || "Could not restore this valuation."); }
    finally { setRestoringValuationId(null); }
  };
  return (
    <>
      <div className="toolbar">
        <div>
          <h2>Depreciation & market valuations</h2>
          <p>
            Current value and future depreciation now use public market
            comparables matched to each vehicle's trim and province.
          </p>
        </div>
        <button className="secondary" onClick={() => openNew("valuation")}>
          <Plus size={16} /> Add valuation
        </button>
      </div>
      <div className="callout">
        <Gauge size={20} />
        <div>
          <strong>Two views of depreciation</strong>
          <p>
            Public market estimate = comparable Canadian asking prices matched
            to the vehicle's model year, trim, and province. Future depreciation
            uses the current Canadian market trend. These are market estimates,
            not CRA CCA calculations.
          </p>
        </div>
      </div>
      <details className="panel secondary-workflows" onToggle={(event) => { if (event.currentTarget.open) void loadArchivedValuations(); }}>
        <summary>Recently deleted valuations</summary>
        <div className="secondary-workflows-content">
          <p>Restore an archived valuation entry. This does not change the vehicle record or accounting journals.</p>
          {archivedValuationsError && <p className="error-banner" role="alert">{archivedValuationsError}</p>}
          {!archivedValuationsLoaded && !archivedValuationsError && <p className="cell-sub">Loading archived valuations…</p>}
          {archivedValuationsLoaded && archivedValuations.length === 0 && <p className="empty-inline">No archived valuations.</p>}
          {archivedValuationsLoaded && archivedValuations.length > 0 && <div className="table-panel"><table><thead><tr><th>Vehicle</th><th>Date</th><th>Market value</th><th>Archived</th><th>Action</th></tr></thead><tbody>
            {archivedValuations.map((valuation) => <tr key={valuation.identification}><td>{valuation.vehicle_name || `Vehicle #${valuation.vehicle_identification}`}<span className="cell-sub">#{valuation.identification}</span></td><td>{valuation.date}</td><td>{money(num(valuation.market_value))}</td><td>{valuation.deleted_at}</td><td><button type="button" className="secondary compact-button" disabled={restoringValuationId !== null} onClick={() => void restoreArchivedValuation(valuation)}>{restoringValuationId === valuation.identification ? "Restoring…" : "Restore valuation"}</button></td></tr>)}
          </tbody></table></div>}
        </div>
      </details>
      <div className="panel table-panel">
        <table>
          <thead>
            <tr>
              <th>Date</th>
              <th>Vehicle</th>
              <th>Odometer</th>
              <th>Market value</th>
              <th>Change since prior entry</th>
              <th>Notes</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {valuations.map((v) => {
              const prior = valuations
                .filter(
                  (x) =>
                    x.vehicle_identification === v.vehicle_identification &&
                    x.date < v.date,
                )
                .sort((a, b) => b.date.localeCompare(a.date))[0];
              const c = cars.find(
                (x) => x.identification === v.vehicle_identification,
              );
              const change = prior
                ? num(v.market_value) - num(prior.market_value)
                : num(v.market_value) - num(c?.purchase_price);
              return (
                <tr key={v.identification}>
                  <td>{v.date}</td>
                  <td>{carName(v.vehicle_identification)}</td>
                  <td>{num(v.odometer_km).toLocaleString()} km</td>
                  <td>{money(num(v.market_value))}</td>
                  <td className={change < 0 ? "negative" : "positive"}>
                    {change > 0 ? "+" : ""}
                    {money(change)}
                  </td>
                  <td>{v.notes || "—"}</td>
                  <td>
                    <div className="row-actions">
                      <button
                        className="icon-button"
                        onClick={() => openEdit("valuation", v)}
                      >
                        <Settings2 size={16} />
                      </button>
                      <button
                        className="icon-button danger"
                        onClick={() => remove("valuations", v.identification)}
                      >
                        <Trash2 size={16} />
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {valuations.length === 0 && (
          <div className="empty-inline">No valuation history yet.</div>
        )}
      </div>
      <div className="data-grid valuation-cards">
        {cars.map((c) => {
          const sorted = valuations
            .filter((v) => v.vehicle_identification === c.identification)
            .sort((a, b) => b.date.localeCompare(a.date));
          const first = sorted[sorted.length - 1];
          const last = sorted[0];
          const delta =
            first && last && first.identification !== last.identification
              ? num(last.market_value) - num(first.market_value)
              : num(c.current_value) - num(c.purchase_price);
          const publicEstimate = publicEstimates[c.identification];
          const marketValue = publicEstimate?.marketValue ?? 0;
          const displayCosts = publicEstimate ? vehicleCostSummary(c, marketValue) : null;
          return (
            <div className="panel valuation-card" key={c.identification}>
              <span>{c.name}</span>
              <strong>{publicEstimate ? money(marketValue) : "Public estimate unavailable"}</strong>
              <p>
                Public market estimate
                {last ? ` · updated ${last.date}` : " · no valuation history yet"}
              </p>
              <div className="valuation-bottom">
                <span>Change since purchase</span>
                <b className={delta < 0 ? "negative" : "positive"}>
                  {publicEstimate ? `${delta > 0 ? "+" : ""}${money(delta)}` : "—"}
                </b>
              </div>
              <div className="valuation-bottom">
                <span>Equity after loan</span>
                <b className={(displayCosts?.equity ?? 0) < 0 ? "negative" : "positive"}>
                  {displayCosts ? money(displayCosts.equity) : "—"}
                </b>
              </div>
            </div>
          );
        })}
      </div>
    </>
  );
}
