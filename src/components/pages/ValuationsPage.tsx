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
import { archiveValuationBatch, selectionAfterValuationArchive, visibleValuationSelection } from "../../valuationBulkArchive";
import { listValuations, type ValuationSortMode } from "../../valuationOrdering";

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
  const [valuationFilters, setValuationFilters] = useState<{
    query: string;
    vehicleIdentification: number | "all";
    fromDate: string;
    toDate: string;
    sort: ValuationSortMode;
  }>({ query: "", vehicleIdentification: "all", fromDate: "", toDate: "", sort: "date-newest" });
  const [archivedValuations, setArchivedValuations] = useState<{ identification: number; vehicle_identification: number; vehicle_name: string | null; date: string; market_value: number; deleted_at: string }[]>([]);
  const [archivedValuationsLoaded, setArchivedValuationsLoaded] = useState(false);
  const [archivedValuationsError, setArchivedValuationsError] = useState("");
  const [restoringValuationId, setRestoringValuationId] = useState<number | null>(null);
  const [selectedValuationIds, setSelectedValuationIds] = useState<Set<number>>(() => new Set());
  const [archivingValuations, setArchivingValuations] = useState(false);
  const [archiveSummary, setArchiveSummary] = useState("");
  const [archiveError, setArchiveError] = useState("");
  const [archiveRefreshError, setArchiveRefreshError] = useState("");
  const [archivedValuationsOpen, setArchivedValuationsOpen] = useState(false);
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
  const visibleValuations = listValuations(valuations, carName, valuationFilters);
  const selectedVisibleValuationIds = visibleValuationSelection(visibleValuations.map((valuation) => valuation.identification), selectedValuationIds);
  const allVisibleValuationsSelected = visibleValuations.length > 0 && selectedVisibleValuationIds.length === visibleValuations.length;
  const updateValuationFilters = (next: Partial<typeof valuationFilters>) => {
    setValuationFilters((current) => ({ ...current, ...next }));
    setSelectedValuationIds(new Set());
  };
  const runValuationArchive = async (identifications: number[]) => {
    setArchivingValuations(true);
    setArchiveSummary("");
    setArchiveError("");
    setArchiveRefreshError("");
    try {
      const result = await archiveValuationBatch(identifications, (identification) =>
        api(`/valuations/${identification}`, { method: "DELETE" }),
      );
      setSelectedValuationIds((current) => selectionAfterValuationArchive(current, result.archived));
      setArchiveSummary(`${result.archived.length} valuation${result.archived.length === 1 ? "" : "s"} archived.${result.failed.length ? ` ${result.failed.length} could not be archived.` : ""}`);
      setArchiveError(result.failed.map((failure) => `Valuation #${failure.identification}: ${failure.error}`).join(" "));
      if (result.archived.length > 0) {
        try {
          await refresh();
          if (archivedValuationsOpen) await loadArchivedValuations();
        } catch (error: any) {
          setArchiveRefreshError(error.message || "Archived valuations, but the ledger could not refresh.");
        }
      }
    } finally {
      setArchivingValuations(false);
    }
  };
  const archiveSelectedValuations = async () => {
    if (selectedVisibleValuationIds.length === 0) return;
    const identifiers = selectedVisibleValuationIds.map((id) => `#${id}`).join(", ");
    if (!window.confirm(`Archive ${selectedVisibleValuationIds.length} selected valuation${selectedVisibleValuationIds.length === 1 ? "" : "s"}: ${identifiers}? This archives only valuation history. Vehicle records and accounting journals will not change, and you can restore valuations later.`)) return;
    await runValuationArchive(selectedVisibleValuationIds);
  };
  const archiveSingleValuation = async (identification: number) => {
    if (!window.confirm(`Archive valuation #${identification}? This archives only valuation history. Vehicle records and accounting journals will not change, and you can restore this valuation later.`)) return;
    await runValuationArchive([identification]);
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
      <section className="toolbar" aria-label="Valuation list controls">
        <label>Search valuations<input type="search" aria-label="Search valuations" value={valuationFilters.query} onChange={(event) => updateValuationFilters({ query: event.target.value })} placeholder="Vehicle, date, notes or record number" /></label>
        <label>Vehicle<select aria-label="Filter valuations by vehicle" value={valuationFilters.vehicleIdentification} onChange={(event) => updateValuationFilters({ vehicleIdentification: event.target.value === "all" ? "all" : Number(event.target.value) })}>
          <option value="all">All vehicles</option>
          {cars.map((car) => <option key={car.identification} value={car.identification}>{car.name}</option>)}
        </select></label>
        <label>From<input type="date" aria-label="Filter valuations from date" value={valuationFilters.fromDate} onChange={(event) => updateValuationFilters({ fromDate: event.target.value })} /></label>
        <label>To<input type="date" aria-label="Filter valuations through date" value={valuationFilters.toDate} onChange={(event) => updateValuationFilters({ toDate: event.target.value })} /></label>
        <label>Sort by<select aria-label="Sort valuations" value={valuationFilters.sort} onChange={(event) => updateValuationFilters({ sort: event.target.value as ValuationSortMode })}>
          <option value="date-newest">Newest first</option><option value="date-oldest">Oldest first</option><option value="value-high">Highest value</option><option value="value-low">Lowest value</option>
        </select></label>
        {(valuationFilters.query || valuationFilters.vehicleIdentification !== "all" || valuationFilters.fromDate || valuationFilters.toDate) && <button type="button" className="secondary" onClick={() => updateValuationFilters({ query: "", vehicleIdentification: "all", fromDate: "", toDate: "" })}>Clear filters</button>}
      </section>
      <details className="panel secondary-workflows" onToggle={(event) => { const open = event.currentTarget.open; setArchivedValuationsOpen(open); if (open) void loadArchivedValuations(); }}>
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
      {valuations.length > 0 && <div className="expense-bulk-tools" role="group" aria-label="Bulk valuation actions">
        <button type="button" className="secondary compact-button" disabled={visibleValuations.length === 0 || archivingValuations} onClick={() => setSelectedValuationIds(allVisibleValuationsSelected ? new Set() : new Set(visibleValuations.map((valuation) => valuation.identification)))}>
          {allVisibleValuationsSelected ? "Clear selection" : "Select all visible"}
        </button>
        <span aria-live="polite">{selectedVisibleValuationIds.length} of {visibleValuations.length} visible valuations selected</span>
        <button type="button" className="secondary compact-button" disabled={selectedVisibleValuationIds.length === 0 || archivingValuations} onClick={() => void archiveSelectedValuations()}>
          <Trash2 size={14} />{archivingValuations ? "Archiving…" : `Archive selected (${selectedVisibleValuationIds.length})`}
        </button>
      </div>}
      {archiveSummary && <p className="expense-bulk-status" role="status">{archiveSummary}</p>}
      {archiveError && <p className="error-banner expense-bulk-error" role="alert">{archiveError}</p>}
      {archiveRefreshError && <p className="error-banner expense-bulk-error" role="alert">{archiveRefreshError}</p>}
      <div className="panel table-panel" tabIndex={0} role="region" aria-label="Valuation records table">
        <table>
          <thead>
            <tr>
              <th scope="col">Select</th>
              <th>Date</th>
              <th>Vehicle</th>
              <th>Odometer</th>
              <th>Market value</th>
              <th>Change since prior entry</th>
              <th>Notes</th>
              <th scope="col">Actions</th>
            </tr>
          </thead>
          <tbody>
            {visibleValuations.map((v) => {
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
                  <td style={{ width: 42, textAlign: "center" }}><input type="checkbox" aria-label={`Select valuation #${v.identification}`} style={{ width: 16, height: 16, accentColor: "#159f79" }} checked={selectedValuationIds.has(v.identification)} disabled={archivingValuations} onChange={(event) => setSelectedValuationIds((current) => { const next = new Set(current); if (event.target.checked) next.add(v.identification); else next.delete(v.identification); return next; })} /></td>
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
                        aria-label={`Archive valuation #${v.identification}`}
                        disabled={archivingValuations}
                        onClick={() => void archiveSingleValuation(v.identification)}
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
        {visibleValuations.length === 0 && (
          <div className="empty-inline">{valuations.length === 0 ? "No valuation history yet." : "No valuations match these filters."}</div>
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
                  {displayCosts?.equity == null ? "Unavailable" : money(displayCosts.equity)}
                </b>
              </div>
            </div>
          );
        })}
      </div>
    </>
  );
}
