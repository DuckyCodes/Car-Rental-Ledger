import { useEffect, useMemo, useState } from "react";
import { api } from "../../api";
import { Metric, Empty } from "../Ui";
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
import { estimateCanadaVehicleCosts, canadaEstimatorSources } from "../../canadaVehicleEstimator";
import { VehicleEstimateChart } from "../VehicleEstimateChart";
import { archiveVehicleBatch, resetVehicleSelection, selectionAfterVehicleArchive, visibleVehicleSelection } from "../../vehicleBulkArchive";
import { canOpenVehicleNotesEditor, vehicleDisplayNameUpdatePayload, vehicleNotesDraftIsDirty, vehicleNotesUpdatePayload } from "../../vehicleQuickEdit";
import { registerNavigationCloseGuard, requestRegisteredNavigationClose } from "../../navigationCloseGuard";
import { useBeforeUnloadGuard } from "../../hooks/useBeforeUnloadGuard";
import { VehicleFinancingPanel } from "./VehicleFinancingPanel";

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

export function CarsPage({ context }: { context: PageContext }) {
  const [vehicleQuery, setVehicleQuery] = useState("");
  const [ownershipFilter, setOwnershipFilter] = useState<"all" | "financed" | "no-financing">("all");
  const [vehicleSort, setVehicleSort] = useState<"name" | "odometer" | "purchase-price" | "current-value">("name");
  const [archivedCars, setArchivedCars] = useState<{ identification: number; name: string; make_model: string; year: number; deleted_at: string }[]>([]);
  const [archivedCarsLoaded, setArchivedCarsLoaded] = useState(false);
  const [archivedCarsError, setArchivedCarsError] = useState("");
  const [restoringCarId, setRestoringCarId] = useState<number | null>(null);
  const [selectedVehicleIds, setSelectedVehicleIds] = useState<Set<number>>(() => new Set());
  const [archivingVehicles, setArchivingVehicles] = useState(false);
  const [archiveSummary, setArchiveSummary] = useState("");
  const [archiveError, setArchiveError] = useState("");
  const [archiveRefreshError, setArchiveRefreshError] = useState("");
  const [archivedCarsOpen, setArchivedCarsOpen] = useState(false);
  const [renamingVehicleId, setRenamingVehicleId] = useState<number | null>(null);
  const [vehicleNameDraft, setVehicleNameDraft] = useState("");
  const [savingVehicleNameId, setSavingVehicleNameId] = useState<number | null>(null);
  const [vehicleNameError, setVehicleNameError] = useState("");
  const [editingVehicleNotesId, setEditingVehicleNotesId] = useState<number | null>(null);
  const [vehicleNotesDraft, setVehicleNotesDraft] = useState("");
  const [vehicleNotesOriginal, setVehicleNotesOriginal] = useState("");
  const [savingVehicleNotesId, setSavingVehicleNotesId] = useState<number | null>(null);
  const [vehicleNotesError, setVehicleNotesError] = useState("");
  const vehicleNotesDirty = editingVehicleNotesId !== null && vehicleNotesDraftIsDirty(vehicleNotesOriginal, vehicleNotesDraft);
  useBeforeUnloadGuard(vehicleNotesDirty);
  useEffect(() => {
    if (!vehicleNotesDirty) return;
    return registerNavigationCloseGuard(() => window.confirm("Discard your unsaved vehicle note changes?"));
  }, [vehicleNotesDirty]);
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
    loanStateThroughMonth,
    expenseAppliesToMonth,
    expenseAmountForPeriod,
    isManualFinanceEntry,
    insuranceCostForMonth,
    insuranceConfigured,
    loanScheduleSummary,
    totalVehicleKilometres,
    depreciationDescription,
    vehicleCostSummary,
    publicEstimates,
  } = context;
  const loadArchivedCars = async () => {
    setArchivedCarsError("");
    setArchivedCarsLoaded(false);
    try {
      setArchivedCars(await api<typeof archivedCars>("/cars/recently-deleted"));
      setArchivedCarsLoaded(true);
    } catch (error: any) { setArchivedCarsError(error.message || "Could not load archived vehicles."); }
  };
  const restoreArchivedCar = async (identification: number) => {
    setRestoringCarId(identification);
    setArchivedCarsError("");
    try {
      await api(`/cars/${identification}/restore`, { method: "POST" });
      await refresh();
      await loadArchivedCars();
    } catch (error: any) { setArchivedCarsError(error.message || "Could not restore this vehicle."); }
    finally { setRestoringCarId(null); }
  };
  const visibleCars = useMemo(() => cars
    .filter((car) => {
      const query = vehicleQuery.trim().toLocaleLowerCase();
      const matchesQuery = !query || [car.name, car.make_model, car.trim, car.year, car.province]
        .some((value) => String(value ?? "").toLocaleLowerCase().includes(query));
      const hasFinancing = num(car.loan_original_amount) > 0;
      const matchesOwnership = ownershipFilter === "all"
        || (ownershipFilter === "financed" ? hasFinancing : !hasFinancing);
      return matchesQuery && matchesOwnership;
    })
    .slice()
    .sort((a, b) => {
      if (vehicleSort === "odometer") return num(b.odometer_km) - num(a.odometer_km) || a.name.localeCompare(b.name);
      if (vehicleSort === "purchase-price") return num(b.purchase_price) - num(a.purchase_price) || a.name.localeCompare(b.name);
      if (vehicleSort === "current-value") return num(b.current_value) - num(a.current_value) || a.name.localeCompare(b.name);
      return a.name.localeCompare(b.name) || a.identification - b.identification;
    }), [cars, vehicleQuery, ownershipFilter, vehicleSort, num]);
  const selectedVisibleVehicleIds = visibleVehicleSelection(visibleCars.map((car) => car.identification), selectedVehicleIds);
  const allVisibleVehiclesSelected = visibleCars.length > 0 && selectedVisibleVehicleIds.length === visibleCars.length;
  const saveVehicleDisplayName = async (car: Car) => {
    const payload = vehicleDisplayNameUpdatePayload(vehicleNameDraft);
    if (!payload) { setVehicleNameError("Enter a name up to 80 characters."); return; }
    if (payload.name === car.name) { setRenamingVehicleId(null); setVehicleNameError(""); return; }
    setSavingVehicleNameId(car.identification);
    setVehicleNameError("");
    try {
      await api(`/cars/${car.identification}`, { method: "PUT", body: JSON.stringify(payload) });
      await refresh();
      setRenamingVehicleId(null);
    } catch (error: any) {
      setVehicleNameError(error.message || "Could not rename this vehicle.");
    } finally {
      setSavingVehicleNameId(null);
    }
  };
  const saveVehicleNotes = async (car: Car) => {
    const payload = vehicleNotesUpdatePayload(vehicleNotesDraft);
    if (!payload) { setVehicleNotesError("Vehicle notes must be 2,000 characters or fewer."); return; }
    if (payload.notes === String(car.notes || "").trim()) { setEditingVehicleNotesId(null); setVehicleNotesError(""); return; }
    setSavingVehicleNotesId(car.identification);
    setVehicleNotesError("");
    try {
      await api(`/cars/${car.identification}/notes`, { method: "PATCH", body: JSON.stringify({ ...payload, expected_notes: vehicleNotesOriginal }) });
      await refresh();
      setEditingVehicleNotesId(null);
    } catch (error: any) {
      setVehicleNotesError(String(error.message || "").toLowerCase().includes("changed elsewhere") ? "Vehicle notes changed elsewhere. Cancel and reopen this edit before saving." : error.message || "Could not save vehicle notes.");
    } finally {
      setSavingVehicleNotesId(null);
    }
  };
  const runVehicleArchive = async (identifications: number[]) => {
    setArchivingVehicles(true);
    setArchiveSummary("");
    setArchiveError("");
    setArchiveRefreshError("");
    try {
      const result = await archiveVehicleBatch(identifications, (identification) =>
        api(`/cars/${identification}`, { method: "DELETE" }),
      );
      setSelectedVehicleIds((current) => selectionAfterVehicleArchive(current, result.archived));
      setArchiveSummary(`${result.archived.length} vehicle${result.archived.length === 1 ? "" : "s"} archived.${result.failed.length ? ` ${result.failed.length} could not be archived.` : ""}`);
      setArchiveError(result.failed.map((failure) => `Vehicle #${failure.identification}: ${failure.error}`).join(" "));
      if (result.archived.length > 0) {
        try {
          await refresh();
          if (archivedCarsOpen) await loadArchivedCars();
        } catch (error: any) {
          setArchiveRefreshError(error.message || "Archived vehicles, but the ledger could not refresh.");
        }
      }
    } finally {
      setArchivingVehicles(false);
    }
  };
  const archiveSelectedVehicles = async () => {
    if (selectedVisibleVehicleIds.length === 0) return;
    const identifiers = selectedVisibleVehicleIds.map((id) => `#${id}`).join(", ");
    if (!window.confirm(`Archive ${selectedVisibleVehicleIds.length} selected vehicle${selectedVisibleVehicleIds.length === 1 ? "" : "s"}: ${identifiers}? Linked rentals, expenses, payments, journals and audit history will be retained. You can restore archived vehicles later.`)) return;
    await runVehicleArchive(selectedVisibleVehicleIds);
  };
  const archiveSingleVehicle = async (identification: number) => {
    if (!window.confirm(`Archive vehicle #${identification}? Linked rentals, expenses, payments, journals and audit history will be retained. You can restore the vehicle later.`)) return;
    await runVehicleArchive([identification]);
  };
  return (
    <>
      <div className="toolbar">
        <div>
          <h2>Vehicle register</h2>
          <p>
            Keep purchase details, odometer and current market value for every
            car.
          </p>
        </div>
        <button className="secondary" onClick={() => openNew("car")}>
          <Plus size={16} /> Add vehicle
        </button>
      </div>
      {cars.length > 0 && <section className="toolbar" aria-label="Vehicle list controls">
        <label>Search vehicles<input type="search" value={vehicleQuery} onChange={(event) => { setVehicleQuery(event.target.value); setSelectedVehicleIds(resetVehicleSelection()); }} placeholder="Name, model, year, province" /></label>
        <label>Financing<select value={ownershipFilter} onChange={(event) => { setOwnershipFilter(event.target.value as typeof ownershipFilter); setSelectedVehicleIds(resetVehicleSelection()); }}>
          <option value="all">All vehicles</option><option value="financed">Financing configured</option><option value="no-financing">No financing details</option>
        </select></label>
        <label>Sort by<select value={vehicleSort} onChange={(event) => setVehicleSort(event.target.value as typeof vehicleSort)}>
          <option value="name">Name A–Z</option><option value="odometer">Highest odometer</option><option value="purchase-price">Highest purchase price</option><option value="current-value">Highest entered current value</option>
        </select></label>
        {(vehicleQuery || ownershipFilter !== "all") && <button type="button" className="secondary" onClick={() => { setVehicleQuery(""); setOwnershipFilter("all"); setSelectedVehicleIds(resetVehicleSelection()); }}>Clear filters</button>}
      </section>}
      <details className="panel secondary-workflows" onToggle={(event) => { const open = event.currentTarget.open; setArchivedCarsOpen(open); if (open) void loadArchivedCars(); }}>
        <summary>Recently deleted vehicles</summary>
        <div className="secondary-workflows-content">
          <p>Restore an archived vehicle record. Linked bookings, expenses, and accounting history are retained and are not rewritten.</p>
          {archivedCarsError && <p className="error-banner" role="alert">{archivedCarsError}</p>}
          {!archivedCarsLoaded && !archivedCarsError && <p className="cell-sub">Loading archived vehicles…</p>}
          {archivedCarsLoaded && archivedCars.length === 0 && <p className="empty-inline">No archived vehicles.</p>}
          {archivedCars.length > 0 && <div className="table-panel"><table><thead><tr><th>Vehicle</th><th>Archived</th><th /></tr></thead><tbody>
            {archivedCars.map((car) => <tr key={car.identification}><td>{car.name || `${car.make_model} ${car.year || ""}`.trim()}<span className="cell-sub">#{car.identification}</span></td><td>{car.deleted_at}</td><td><button type="button" className="secondary compact-button" disabled={restoringCarId !== null} onClick={() => void restoreArchivedCar(car.identification)}>{restoringCarId === car.identification ? "Restoring…" : "Restore vehicle"}</button></td></tr>)}
          </tbody></table></div>}
        </div>
      </details>
      {cars.length > 0 && <div className="expense-bulk-tools" role="group" aria-label="Bulk vehicle actions">
        <button type="button" className="secondary compact-button" disabled={visibleCars.length === 0 || archivingVehicles} onClick={() => setSelectedVehicleIds(allVisibleVehiclesSelected ? new Set() : new Set(visibleCars.map((car) => car.identification)))}>
          {allVisibleVehiclesSelected ? "Clear visible selection" : "Select all visible"}
        </button>
        <span aria-live="polite">{selectedVisibleVehicleIds.length} of {visibleCars.length} visible vehicles selected</span>
        <button type="button" className="secondary compact-button" disabled={selectedVisibleVehicleIds.length === 0 || archivingVehicles} onClick={() => void archiveSelectedVehicles()}>
          <Trash2 size={14} />{archivingVehicles ? "Archiving…" : `Archive selected (${selectedVisibleVehicleIds.length})`}
        </button>
      </div>}
      {archiveSummary && <p className="expense-bulk-status" role="status">{archiveSummary}</p>}
      {archiveError && <p className="error-banner expense-bulk-error" role="alert">{archiveError}</p>}
      {archiveRefreshError && <p className="error-banner expense-bulk-error" role="alert">{archiveRefreshError}</p>}
      {cars.length === 0 ? (
        <Empty
          text="No vehicles yet. Add your first rental car."
          action="Add vehicle"
          onClick={() => openNew("car")}
        />
      ) : (
        visibleCars.length === 0 ? <p className="empty-inline" role="status">No vehicles match these filters. <button type="button" className="text-button" onClick={() => { setVehicleQuery(""); setOwnershipFilter("all"); setSelectedVehicleIds(resetVehicleSelection()); }}>Clear filters</button></p> : <div className="data-grid">
          {visibleCars.map((c) => (
            <article className="vehicle-card" key={c.identification}>
              {(() => {
                const estimate = estimateCanadaVehicleCosts(c);
                const publicEstimate = publicEstimates[c.identification];
                const publicEstimateResultLoaded = Object.prototype.hasOwnProperty.call(publicEstimates, c.identification);
                const marketValue = publicEstimate?.marketValue ?? 0;
                const costs = publicEstimate ? vehicleCostSummary(c, marketValue) : null;
                const loanSchedule = loanScheduleSummary(c);
                const loanState = loanStateThroughMonth(c, today().slice(0, 7));
                const latestValuation = valuations
                  .filter((valuation) => valuation.vehicle_identification === c.identification)
                  .sort((a, b) => b.date.localeCompare(a.date))[0];
                return (
                  <>
              <div className="vehicle-card-top">
                <input type="checkbox" aria-label={`Select vehicle #${c.identification}`} checked={selectedVehicleIds.has(c.identification)} disabled={archivingVehicles} onChange={(event) => setSelectedVehicleIds((current) => { const next = new Set(current); if (event.target.checked) next.add(c.identification); else next.delete(c.identification); return next; })} />
                <div className="car-avatar large">
                  <CarFront size={23} />
                </div>
                <button
                  className="icon-button"
                  onClick={() => openEdit("car", c)}
                  title="Edit vehicle"
                >
                  <Settings2 size={17} />
                </button>
              </div>
              {renamingVehicleId === c.identification ? (
                <form className="vehicle-quick-name" onSubmit={(event) => { event.preventDefault(); void saveVehicleDisplayName(c); }}>
                  <label>
                    <span>Vehicle display name</span>
                    <input autoFocus maxLength={80} value={vehicleNameDraft} disabled={savingVehicleNameId === c.identification} onChange={(event) => { setVehicleNameDraft(event.target.value); setVehicleNameError(""); }} />
                  </label>
                  {vehicleNameError && <p className="error-banner" role="alert">{vehicleNameError}</p>}
                  <div className="row-actions">
                    <button type="submit" className="primary compact-button" disabled={savingVehicleNameId === c.identification}>{savingVehicleNameId === c.identification ? "Saving…" : "Save name"}</button>
                    <button type="button" className="secondary compact-button" disabled={savingVehicleNameId === c.identification} onClick={() => { setRenamingVehicleId(null); setVehicleNameError(""); }}>Cancel</button>
                  </div>
                </form>
              ) : <div className="vehicle-name-line"><h3>{c.name}</h3><button type="button" className="text-button" aria-label={`Rename ${c.name || `vehicle ${c.identification}`}`} onClick={() => { setVehicleNameDraft(c.name || ""); setVehicleNameError(""); setRenamingVehicleId(c.identification); }}>Rename</button></div>}
              {editingVehicleNotesId === c.identification ? (
                <form className="vehicle-quick-name" onSubmit={(event) => { event.preventDefault(); void saveVehicleNotes(c); }}>
                  <label>
                    <span>Vehicle notes</span>
                    <textarea autoFocus maxLength={2000} rows={3} value={vehicleNotesDraft} disabled={savingVehicleNotesId === c.identification} onChange={(event) => { setVehicleNotesDraft(event.target.value); setVehicleNotesError(""); }} />
                  </label>
                  <p className="cell-sub">{vehicleNotesDraft.length}/2,000 characters · Manager access required</p>
                  {vehicleNotesError && <p className="error-banner" role="alert">{vehicleNotesError}</p>}
                  <div className="row-actions">
                    <button type="submit" className="primary compact-button" disabled={savingVehicleNotesId === c.identification}>{savingVehicleNotesId === c.identification ? "Saving…" : "Save notes"}</button>
                    <button type="button" className="secondary compact-button" disabled={savingVehicleNotesId === c.identification} onClick={() => { setEditingVehicleNotesId(null); setVehicleNotesError(""); }}>Cancel</button>
                  </div>
                </form>
              ) : <div className="cell-sub vehicle-note-line"><span>{c.notes?.trim() ? c.notes : "No vehicle notes"}</span><button type="button" className="text-button" disabled={!canOpenVehicleNotesEditor(savingVehicleNotesId)} aria-label={`Edit notes for ${c.name || `vehicle ${c.identification}`}`} onClick={() => { if (!canOpenVehicleNotesEditor(savingVehicleNotesId) || !requestRegisteredNavigationClose()) return; const notes = c.notes || ""; setVehicleNotesDraft(notes); setVehicleNotesOriginal(notes); setVehicleNotesError(""); setEditingVehicleNotesId(c.identification); }}>Edit notes</button></div>}
              <p>
                {c.make_model} {c.year || ""}
              </p>
              <div className="vehicle-stats">
                <div>
                  <span>{publicEstimate ? "Public market estimate" : publicEstimateResultLoaded ? "Public estimate unavailable" : "Updating public estimate"}</span>
                  <strong>{publicEstimate ? money(marketValue) : "—"}</strong>
                </div>
                <div>
                  <span>Odometer</span>
                  <strong>{num(c.odometer_km).toLocaleString()} km</strong>
                </div>
                <div>
                  <span>Vehicle price (before financing)</span>
                  <strong>{money(num(c.purchase_price))}</strong>
                </div>
                <div>
                  <span>Depreciation estimate</span>
                  <strong>
                    {publicEstimate
                      ? `${(publicEstimate.annualDepreciationRate * 100).toFixed(1)}% annual public-market trend`
                      : "Public estimate unavailable"}
                  </strong>
                </div>
                <div>
                  <span>Canada baseline maintenance</span>
                  <strong>{money(estimate.annualMaintenance)}/yr</strong>
                </div>
                <div>
                  <span>Major repair probability</span>
                  <strong>{(estimate.majorRepairProbability * 100).toFixed(1)}%/yr</strong>
                </div>
              </div>
              <div className="vehicle-cost-summary">
                <div className="section-divider">Financing & true cost to date</div>
                <div className="cost-summary-grid">
                  <div><span>VIN</span><strong>{c.vin || "Not entered"}</strong></div>
                  <div><span>Acquisition price before financing</span><strong>{money(num(c.purchase_price))}</strong></div>
                  <div><span>Sales taxes and fees</span><strong>{money(num(c.vehicle_sales_taxes) + num(c.vehicle_registration_fees) + num(c.vehicle_administration_fees))}</strong></div>
                  <div><span>Gross acquisition outlay</span><strong>{money(num(c.gross_acquisition_outlay))}</strong></div>
                  <div><span>Cash down payment</span><strong>{money(num(c.cash_down_payment))}</strong></div>
                  <div><span>Manufacturer rebate</span><strong>{money(num(c.manufacturer_rebate))}</strong></div>
                  <div><span>Net acquisition outlay</span><strong>{money(num(c.net_acquisition_outlay))}</strong></div>
                  <div><span>Lender / agreement</span><strong>{[c.loan_lender, c.loan_agreement_reference].filter(Boolean).join(" · ") || "Not entered"}</strong></div>
                  <div><span>Borrower(s)</span><strong>{[c.loan_borrower, c.loan_co_borrower].filter(Boolean).join(" · ") || "Not entered"}</strong></div>
                  <div><span>First payment / maturity</span><strong>{[c.loan_first_payment_date, c.loan_maturity_date].filter(Boolean).join(" · ") || "Not entered"}</strong></div>
                  <div><span>Contractual repayments / interest</span><strong>{money(num(c.loan_contractual_total_repayments))} / {money(num(c.loan_contractual_total_interest))}</strong></div>
                  <div><span>Rental authorization</span><strong>{c.loan_rental_authorization_status || "unverified"}</strong></div>
                  <div>
                    <span>Current equity</span>
                    <strong className={(costs?.equity ?? 0) < 0 ? "negative" : "positive"}>
                      {costs ? money(costs.equity) : "—"}
                    </strong>
                  </div>
                  <div>
                    <span>Original financed principal</span>
                    <strong>{money(num(c.loan_original_amount))}</strong>
                  </div>
                  <div>
                    <span>Original contract rate / term</span>
                    <strong>{num(c.loan_annual_interest_rate).toFixed(2)}% · {num(c.loan_term_months)} months</strong>
                  </div>
                  <div>
                    <span>Original contractual payoff date estimate</span>
                    <strong>{loanSchedule.payoffDate || "Not configured"}</strong>
                  </div>
                  <div>
                    <span>Statement-reconciled balance{loanState.balanceEffectiveDate ? ` · ${loanState.balanceEffectiveDate}` : ""}</span>
                    <strong>{loanState.confirmedBalance === null ? "Not entered" : money(loanState.confirmedBalance)}</strong>
                  </div>
                  {c.loan_balance_effective_date && <div>
                    <span>Unverified legacy balance · {c.loan_balance_effective_date}</span>
                    <strong>{money(num(c.loan_current_balance))}</strong>
                  </div>}
                  <div>
                    <span>Current application-estimated balance</span>
                    <strong>{costs ? money(costs.loanBalance) : "—"}</strong>
                  </div>
                  <div>
                    <span>Cash paid toward vehicle</span>
                    <strong>{costs ? money(costs.cashPaidTowardVehicle) : "—"}</strong>
                  </div>
                  <div>
                    <span>Posted interest paid</span>
                    <strong>{costs ? money(costs.interestPaid) : "—"}</strong>
                  </div>
                  <div><span>Interest entered in legacy finance expenses</span><strong>{money(loanState.historicalActualInterest)}</strong></div>
                  <div><span>Historical schedule interest estimate</span><strong>{money(loanState.historicalScheduledInterest)}</strong></div>
                  <div>
                    <span>Insurance reimbursements received</span>
                    <strong>{costs ? money(costs.insuranceReimbursements) : "—"}</strong>
                  </div>
                  <div>
                    <span>Scheduled monthly payment</span>
                    <strong>{money(loanSchedule.monthlyPayment)}</strong>
                  </div>
                  <div>
                    <span>Original APR schedule total</span>
                    <strong>{money(loanSchedule.totalRepayment)}</strong>
                  </div>
                  <div>
                    <span>Original APR schedule interest</span>
                    <strong>{money(loanSchedule.totalInterest)}</strong>
                  </div>
                  {num(c.loan_contractual_total_repayments) > 0 && <div><span>Calculated minus contractual repayments</span><strong>{money(loanSchedule.totalRepayment - num(c.loan_contractual_total_repayments))}</strong></div>}
                  {num(c.loan_contractual_total_interest) > 0 && <div><span>Calculated minus contractual interest</span><strong>{money(loanSchedule.totalInterest - num(c.loan_contractual_total_interest))}</strong></div>}
                  <div><span>Original entered interest</span><strong>{money(loanSchedule.statedInterest)}</strong></div>
                  <div><span>Original APR / entered-interest difference</span><strong>{money(loanSchedule.totalInterest-loanSchedule.statedInterest)}</strong></div>
                  <div>
                    <span>Other vehicle expenses</span>
                    <strong>{costs ? money(costs.otherExpenses) : "—"}</strong>
                  </div>
                  <div>
                    <span>Net cost after current equity</span>
                    <strong>{costs ? money(costs.netCost) : "—"}</strong>
                  </div>
                </div>
                <p className="cost-summary-note">
                  Cash paid includes down payment and posted loan transactions. Net cost also
                  accounts for what the car is worth today after the estimated principal balance.
                  {" Schedule dates and projected installments are shown in the financing ledger separately from posted actual payments. Legacy finance expenses stay visible until reconciled and are not treated as paid automatically."}
                  {!publicEstimate && " Public market value is still being retrieved, so equity and net cost are temporarily hidden."}
                  {latestValuation ? ` Last valuation: ${latestValuation.date}.` : " Add a valuation to start a value history."}
                </p>
                {loanState.unmatchedManualPayments.length>0&&<div className="hint-box accounting-warning">{loanState.unmatchedManualPayments.length} finance-labeled historical transaction(s) dated before the first scheduled installment ({loanState.firstScheduledPaymentDate}) are not included in the amortization. Review their category and date; no transaction was changed.<ul>{loanState.unmatchedManualPayments.map((entry:Expense)=><li key={entry.identification}>{entry.date} · {entry.description||entry.category} · {money(Math.abs(num(entry.amount)))}</li>)}</ul></div>}
                <details className="loan-schedule-details"><summary>Loan transactions, statement reconciliation and agreement history</summary><VehicleFinancingPanel car={c} onChanged={context.refreshData} /></details>
              </div>
              {publicEstimate && (
                <div className="hint-box">
                  <strong>Public market estimate</strong><br />
                  {money(publicEstimate.marketValue)} from {publicEstimate.comparableCount} <a href={publicEstimate.sourceUrl} target="_blank" rel="noreferrer">AutoTrader Canada comparable{publicEstimate.comparableCount === 1 ? "" : "s"}</a> in {publicEstimate.province}, fetched {new Date(publicEstimate.asOf).toLocaleDateString("en-CA")}. {publicEstimate.comparableCount < 3 ? "This is a limited benchmark because there are fewer than three exact public matches." : "This uses multiple exact public matches."}
                  Future depreciation uses the annualized Canadian Black Book truck/SUV market trend ({(publicEstimate.annualDepreciationRate * 100).toFixed(1)}%/yr), not your purchase price or manual current value.
                  <a href={publicEstimate.trendSourceUrl} target="_blank" rel="noreferrer">View market trend source</a>
                  <span className="source-links"> Other references: {publicEstimate.referenceSources.filter((source: { name: string }) => source.name !== "AutoTrader Canada").map((source: { name: string; url: string }) => <a key={source.name} href={source.url} target="_blank" rel="noreferrer">{source.name}</a>)}</span>
                  <button className="text-button" onClick={() => setCalculationDetails({
                    title: "Public market estimate",
                    definition: "A market-based estimate from public AutoTrader Canada asking-price comparables matched to the vehicle's model year, trim, and province. Asking prices are not completed sale prices.",
                    formula: "Current value = median matching public asking prices; future value = current value × (1 − annualized public market trend)^years",
                    items: [
                      { label: "Market estimate", value: money(publicEstimate.marketValue) },
                      { label: "Comparable listings", value: String(publicEstimate.comparableCount) },
                      { label: "Annual public trend", value: `${(publicEstimate.annualDepreciationRate * 100).toFixed(1)}%` },
                    ],
                  })}>View source calculation</button>
                </div>
              )}
              <div className="hint-box">
                <strong>Automatic Canada estimate</strong><br />
                Depreciation: {money(estimate.annualDepreciation)}/yr · age {estimate.ageYears} years · baseline confidence.<br />
                Fuel ratings: <a href={canadaEstimatorSources.fuel} target="_blank" rel="noreferrer">NRCan public data</a> · recalls: <a href={canadaEstimatorSources.recalls} target="_blank" rel="noreferrer">Transport Canada</a>.
                <button className="text-button" onClick={() => setCalculationDetails({
                  title: "Canada vehicle estimate",
                  definition: "A transparent Canada-wide baseline using age, odometer, purchase/current value, and public federal data links. It is not a trim-level market quote.",
                  formula: "Depreciation = current value × age rate × mileage factor; maintenance = age/mileage adjusted baseline; repair risk = age + mileage risk model",
                  items: [
                    { label: "Annual depreciation", value: money(estimate.annualDepreciation) },
                    { label: "Annual maintenance", value: money(estimate.annualMaintenance) },
                    { label: "Major repair probability", value: `${(estimate.majorRepairProbability * 100).toFixed(1)}%` },
                  ],
                })}>View calculation</button>
              </div>
              {publicEstimate ? (
                <VehicleEstimateChart
                  car={c}
                  marketValue={marketValue}
                  annualDepreciationRate={publicEstimate.annualDepreciationRate}
                />
              ) : (
                <div className="hint-box">The outlook chart will appear after the public market estimate loads.</div>
              )}
              <div className="vehicle-actions">
                <button
                  className="secondary small"
                  onClick={() => {
                    setEditing({
                      vehicle_identification: c.identification,
                      date: today(),
                      odometer_km: c.odometer_km,
                      market_value: c.current_value,
                      notes: "",
                    });
                    setModal("valuation");
                  }}
                >
                  <Gauge size={15} /> Update valuation
                </button>
                <button
                  className="icon-button danger"
                  aria-label={`Archive vehicle #${c.identification}`}
                  disabled={archivingVehicles}
                  onClick={() => void archiveSingleVehicle(c.identification)}
                >
                  <Trash2 size={16} />
                </button>
              </div>
                  </>
                );
              })()}
            </article>
          ))}
        </div>
      )}
    </>
  );
}
