import { Metric, Empty, Modal, requestModalClose } from "../Ui";
import { NumericInput } from "../NumericInput";
import { useEffect, useRef, useState } from "react";
import {
  Activity,
  ArrowDownToLine,
  ArrowUpRight,
  CarFront,
  ChartNoAxesCombined,
  CircleDollarSign,
  Copy,
  FileText,
  Gauge,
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
import type { AccountingEntity } from "../../model";
import { RentalPaymentPanel } from "./RentalPaymentPanel";
import { api } from "../../api";
import { InsuranceReimbursementPanel } from "./InsuranceReimbursementPanel";
import { VehicleInsurancePremiumPanel } from "./VehicleInsurancePremiumPanel";
import { createRentalDuplicateDraft } from "../../rentalDuplicate";
import { AssignmentReconciliationPanel } from "./AssignmentReconciliationPanel";
import { normalizeArchivedRentals, type ArchivedRental } from "../../rentalArchive";
import { archiveRentalBatch, resetRentalSelection, selectionAfterRentalArchive, visibleRentalSelection } from "../../rentalBulkArchive";
import { rentalAssignmentDisplayRows, rentalMatchesVehicleFilter } from "../../rentalVehicleFilter";
import { addCalendarDays, findVehiclesAvailableDuring } from "../../fleetCalendar";
import "./RentalsPage.css";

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

export function RentalsPage({ context }: { context: PageContext }) {
  const [rentalTypeFilter, setRentalTypeFilter] = useState("all");
  const [rentalFrequencyFilter, setRentalFrequencyFilter] = useState("all");
  const [rentalVehicleFilter,setRentalVehicleFilter]=useState("all");
  const [rentalCustomerFilter,setRentalCustomerFilter]=useState("");
  const [rentalSourceFilter,setRentalSourceFilter]=useState("all");
  const [rentalFromFilter,setRentalFromFilter]=useState("");
  const [rentalToFilter,setRentalToFilter]=useState("");
  const [monthlyDashboardOpen,setMonthlyDashboardOpen]=useState(false);
  const [monthlyContracts,setMonthlyContracts]=useState<any[]>([]);
  const [archivedRentals, setArchivedRentals] = useState<ArchivedRental[]>([]);
  const [archivedRentalsOpen, setArchivedRentalsOpen] = useState(false);
  const [archivedRentalsLoaded, setArchivedRentalsLoaded] = useState(false);
  const [archivedRentalsError, setArchivedRentalsError] = useState("");
  const [restoringRentalId, setRestoringRentalId] = useState<number | null>(null);
  const [selectedRentalIds, setSelectedRentalIds] = useState<Set<number>>(() => new Set());
  const [archivingRentals, setArchivingRentals] = useState(false);
  const [archiveSummary, setArchiveSummary] = useState("");
  const [archiveError, setArchiveError] = useState("");
  const [archiveRefreshError, setArchiveRefreshError] = useState("");
  const [reconcileRental, setReconcileRental] = useState<Rental | null>(null);
  const [switchRental, setSwitchRental] = useState<Rental | null>(null);
  useEffect(()=>{api<any[]>("/monthly-contracts").then(setMonthlyContracts).catch(()=>setMonthlyContracts([]));},[context.rentals]);
  const monthlyContract=(id:number)=>monthlyContracts.find(row=>Number(row.identification)===id);
  const loadArchivedRentals = async () => {
    setArchivedRentalsError("");
    setArchivedRentalsLoaded(false);
    try {
      setArchivedRentals(normalizeArchivedRentals(await api<unknown>("/rentals/recently-deleted")));
      setArchivedRentalsLoaded(true);
    } catch (error: any) {
      setArchivedRentalsError(error.message || "Could not load recently deleted rentals.");
    }
  };
  const restoreArchivedRental = async (rental: ArchivedRental) => {
    if (!window.confirm(`Restore rental #${rental.identification} for ${rental.renter || "this renter"}? Previous payments will remain void and accounting will need review.`)) return;
    setRestoringRentalId(rental.identification);
    setArchivedRentalsError("");
    try {
      await api(`/rentals/${rental.identification}/restore`, { method: "POST" });
      await context.refresh();
      await loadArchivedRentals();
    } catch (error: any) {
      setArchivedRentalsError(error.message || "Could not restore this rental.");
    } finally {
      setRestoringRentalId(null);
    }
  };
  const [paymentRentalId, setPaymentRentalId] = useState<number | null>(null);
  const [reimbursementRecord, setReimbursementRecord] = useState<any>(null);
  const [insuranceEdit, setInsuranceEdit] = useState<any>(null);
  const [insuranceForm, setInsuranceForm] = useState<any>({ vehicle_identification: "", rental_identification: "", period_start: new Date().toISOString().slice(0,10), period_end: new Date().toISOString().slice(0,10), coverage_start: new Date().toISOString().slice(0,10), coverage_end: new Date().toISOString().slice(0,10), provider: "", policy_reference: "", amount: "", responsibility: "company", actual_payer: "Corporation", recipient: "", payment_date: "", payment_status: "unpaid", payment_method: "", reimbursement_expected: "0", expense_identification: "", reimbursement_expense_identification: "", notes: "" });
  const {
    month,
    monthRentals,
    chartData,
    setCalculationDetails,
    setMonth,
    cars,
    rentals,
    entities,
    expenses,
    insuranceRecords = [],
    valuations,
    setTab,
    openNew,
    openNewRental,
    openEdit,
    carName,
    depreciationCar,
    depreciationChartData,
    setDepreciationCarIdentification,
    money,
    num,
    today,
    rentalGrossRevenue,
    rentalRevenue,
    rentalTuroAdjustments,
    rentalEarnings,
    rentalDistance,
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
  } = context;
  const visibleRentals = [...rentals].filter((r) =>
    (rentalTypeFilter === "all" || (r.rental_type || "short_term") === rentalTypeFilter) &&
    (rentalFrequencyFilter === "all" || Boolean(r.use_weekly_package) === (rentalFrequencyFilter === "weekly")) &&
    rentalMatchesVehicleFilter(r, rentalVehicleFilter) &&
    (!rentalCustomerFilter || String(r.renter || "").toLowerCase().includes(rentalCustomerFilter.toLowerCase())) &&
    (rentalSourceFilter === "all" || r.booking_source === rentalSourceFilter) &&
    (!rentalFromFilter || r.end_date >= rentalFromFilter) &&
    (!rentalToFilter || r.start_date <= rentalToFilter),
  ).sort((a, b) => b.start_date.localeCompare(a.start_date) || b.identification - a.identification);
  const selectedVisibleRentalIds = visibleRentalSelection(visibleRentals.map((rental) => rental.identification), selectedRentalIds);
  const allVisibleRentalsSelected = visibleRentals.length > 0 && selectedVisibleRentalIds.length === visibleRentals.length;
  const runRentalArchive = async (identifications: number[]) => {
    setArchivingRentals(true);
    setArchiveSummary("");
    setArchiveError("");
    setArchiveRefreshError("");
    try {
      const result = await archiveRentalBatch(identifications, (identification) =>
        api(`/rentals/${identification}`, { method: "DELETE" }),
      );
      setSelectedRentalIds((current) => selectionAfterRentalArchive(current, result.archived));
      setArchiveSummary(`${result.archived.length} rental${result.archived.length === 1 ? "" : "s"} archived.${result.failed.length ? ` ${result.failed.length} could not be archived.` : ""}`);
      setArchiveError(result.failed.map((failure) => `Rental #${failure.identification}: ${failure.error}`).join(" "));
      if (result.archived.length > 0) {
        try {
          await refresh();
          if (archivedRentalsOpen) await loadArchivedRentals();
        } catch (error: any) {
          setArchiveRefreshError(error.message || "Archived rentals, but the ledger could not refresh.");
        }
      }
    } finally {
      setArchivingRentals(false);
    }
  };
  const archiveSelectedRentals = async () => {
    if (selectedVisibleRentalIds.length === 0) return;
    const identifiers = selectedVisibleRentalIds.map((id) => `#${id}`).join(", ");
    if (!window.confirm(`Archive ${selectedVisibleRentalIds.length} selected rental${selectedVisibleRentalIds.length === 1 ? "" : "s"}: ${identifiers}? Posted rental payments will be voided and active rental journals reversed. Records and history will be retained; restoring requires accounting review and voided payments stay void.`)) return;
    await runRentalArchive(selectedVisibleRentalIds);
  };
  const archiveSingleRental = async (identification: number) => {
    if (!window.confirm(`Archive rental #${identification}? Posted rental payments will be voided and active rental journals reversed. Records and history will be retained; restoring requires accounting review and voided payments stay void.`)) return;
    await runRentalArchive([identification]);
  };
  const saveInsurance = async (event: React.FormEvent) => {
    event.preventDefault();
    const payload = { ...insuranceForm, amount_cents: Math.round(Number(insuranceForm.amount || 0) * 100), reimbursement_expected_cents: Math.round(Number(insuranceForm.reimbursement_expected || 0) * 100), payment_status: insuranceForm.responsibility === "renter" ? "direct" : insuranceForm.payment_status };
    try { await api(`/insurance-records${insuranceEdit?.identification ? `/${insuranceEdit.identification}` : ""}`, { method: insuranceEdit?.identification ? "PUT" : "POST", body: JSON.stringify(payload) }); setInsuranceEdit(null); setInsuranceForm({ vehicle_identification: "", rental_identification: "", period_start: today(), period_end: today(), coverage_start: today(), coverage_end: today(), provider: "", policy_reference: "", amount: "", responsibility: "company", actual_payer: "Corporation", recipient: "", payment_date: "", payment_status: "unpaid", payment_method: "", reimbursement_expected: "0", expense_identification: "", reimbursement_expense_identification: "", notes: "" }); await context.refresh(); }
    catch (error: any) { alert(error.message); }
  };
  return (
    <>
      <div className="toolbar">
        <div>
          <h2>Bookings & rental profitability</h2>
          <p>
            Each row shows gross revenue, Turo reimbursements/fees, and the
            amount left after booking-linked costs. Vehicle lifetime mileage
            and depreciation are kept in vehicle reports.
          </p>
        </div>
      </div>
      <section className="toolbar" style={{marginTop:-8}}>
        <label>Rental model<select value={rentalTypeFilter} onChange={e=>{setRentalTypeFilter(e.target.value);setSelectedRentalIds(resetRentalSelection());}}><option value="all">All rentals</option><option value="monthly">Monthly contracts</option><option value="short_term">Short-term rentals</option></select></label>
        <label>Short-term pricing<select value={rentalFrequencyFilter} onChange={e=>{setRentalFrequencyFilter(e.target.value);setSelectedRentalIds(resetRentalSelection());}}><option value="all">Daily and weekly</option><option value="daily">Daily</option><option value="weekly">Weekly package</option></select></label>
        <label>Vehicle<select value={rentalVehicleFilter} onChange={e=>{setRentalVehicleFilter(e.target.value);setSelectedRentalIds(resetRentalSelection());}}><option value="all">All vehicles</option>{cars.map((car:Car)=><option key={car.identification} value={car.identification}>{car.name}</option>)}</select></label>
        <label>Customer<input value={rentalCustomerFilter} onChange={e=>{setRentalCustomerFilter(e.target.value);setSelectedRentalIds(resetRentalSelection());}} placeholder="Search customer"/></label>
        <label>Booking source<select value={rentalSourceFilter} onChange={e=>{setRentalSourceFilter(e.target.value);setSelectedRentalIds(resetRentalSelection());}}><option value="all">All sources</option><option>Direct</option><option>Turo</option><option>Other platform</option></select></label>
        <label>Period from<input type="date" value={rentalFromFilter} onChange={e=>{setRentalFromFilter(e.target.value);setSelectedRentalIds(resetRentalSelection());}}/></label><label>Period to<input type="date" value={rentalToFilter} onChange={e=>{setRentalToFilter(e.target.value);setSelectedRentalIds(resetRentalSelection());}}/></label>
        <button type="button" className="secondary" onClick={()=>{setRentalTypeFilter("monthly");setSelectedRentalIds(resetRentalSelection());setMonthlyDashboardOpen(value=>!value);}}>Monthly Contracts Dashboard</button>
        <button type="button" className="secondary" aria-expanded={archivedRentalsOpen} onClick={()=>{const open=!archivedRentalsOpen;setArchivedRentalsOpen(open);if(open)void loadArchivedRentals();}}>Recently deleted rentals</button>
      </section>
      {archivedRentalsOpen&&<section className="panel" aria-label="Recently deleted rentals">
        <h3>Recently deleted rentals</h3>
        <p>Restoring reactivates the rental record for review. Payments that were voided during archive remain void, and existing journal entries stay in the audit history. Review the rental’s accounting before confirming it.</p>
        {archivedRentalsError&&<div><p role="alert" className="negative">{archivedRentalsError}</p><button type="button" className="secondary compact-button" onClick={()=>void loadArchivedRentals()}>Retry loading</button></div>}
        {!archivedRentalsLoaded&&!archivedRentalsError&&<p>Loading archived rentals…</p>}
        {archivedRentalsLoaded&&archivedRentals.length===0&&!archivedRentalsError&&<p>No recently deleted rentals.</p>}
        {archivedRentalsLoaded&&archivedRentals.length>0&&<div className="table-panel"><table><thead><tr><th>Renter / booking</th><th>Dates</th><th>Archived</th><th>Action</th></tr></thead><tbody>{archivedRentals.map(rental=><tr key={rental.identification}><td>{rental.renter||"Rental"}<span className="cell-sub">#{rental.identification}</span></td><td>{rental.start_date} – {rental.end_date}</td><td>{rental.deleted_at}</td><td><button type="button" className="secondary compact-button" disabled={restoringRentalId!==null} onClick={()=>void restoreArchivedRental(rental)}>{restoringRentalId===rental.identification?"Restoring…":"Restore rental"}</button></td></tr>)}</tbody></table></div>}
      </section>}
      {rentals.length > 0 && <div className="expense-bulk-tools" role="group" aria-label="Bulk rental actions">
        <button type="button" className="secondary compact-button" disabled={visibleRentals.length === 0 || archivingRentals} onClick={() => setSelectedRentalIds(allVisibleRentalsSelected ? new Set() : new Set(visibleRentals.map((rental) => rental.identification)))}>
          {allVisibleRentalsSelected ? "Clear visible selection" : "Select all visible"}
        </button>
        <span aria-live="polite">{selectedVisibleRentalIds.length} of {visibleRentals.length} visible rentals selected</span>
        <button type="button" className="secondary compact-button" disabled={selectedVisibleRentalIds.length === 0 || archivingRentals} onClick={() => void archiveSelectedRentals()}>
          <Trash2 size={14} />{archivingRentals ? "Archiving…" : `Archive selected (${selectedVisibleRentalIds.length})`}
        </button>
      </div>}
      {archiveSummary && <p className="expense-bulk-status" role="status">{archiveSummary}</p>}
      {archiveError && <p className="error-banner expense-bulk-error" role="alert">{archiveError}</p>}
      {archiveRefreshError && <p className="error-banner expense-bulk-error" role="alert">{archiveRefreshError}</p>}
      {monthlyDashboardOpen&&<section className="panel" style={{marginBottom:16}}><h3>Monthly Contracts Dashboard</h3><p>Contract status and installment receivables only. These are not revenue or profit metrics. Confirmed receipts reduce the customer balance while remaining separate from posted cash and installment allocations.</p><div className="metric-grid">{["active","upcoming","expiring_soon","completed"].map(status=><div className="metric-card" key={status}><span>{status.replace(/_/g," ")}</span><strong>{monthlyContracts.filter(row=>row.contract_status===status).length}</strong></div>)}<div className="metric-card"><span>Customer balance after confirmed receipts</span><strong>{money(monthlyContracts.reduce((sum,row)=>sum+Number(row.outstanding_cents||0),0)/100)}</strong></div><div className="metric-card"><span>Overdue installments, allocation pending</span><strong>{money(monthlyContracts.reduce((sum,row)=>sum+Number(row.overdue_cents||0),0)/100)}</strong></div><div className="metric-card"><span>Due within 7 days, allocation pending</span><strong>{money(monthlyContracts.reduce((sum,row)=>sum+Number(row.due_next_7_days_cents||0),0)/100)}</strong></div><div className="metric-card"><span>Partially paid installments</span><strong>{monthlyContracts.reduce((sum,row)=>sum+Number(row.partially_paid_count||0),0)}</strong></div></div></section>}
      {rentals.length === 0 ? (
        <Empty
          text="Add a completed or active rental to see its profitability."
          action="Add rental"
          onClick={() => openNew("rental")}
        />
      ) : (
        <div className="panel table-panel" tabIndex={0} role="region" aria-label="Rental records table">
          <table>
            <thead>
              <tr>
                <th scope="col">Select</th>
                <th>Renter / booking</th>
                <th>Vehicle</th>
                <th>Dates</th>
                <th>Contract status / next due</th>
                <th>Rental km</th>
                <th>Gross revenue</th>
                <th>Turo adjustments</th>
                <th>Trip net after costs</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {visibleRentals.length === 0 ? <tr><td colSpan={10} className="empty-inline">No rentals match these filters.</td></tr> : visibleRentals.map((r) => {
                const gross = rentalGrossRevenue(r),
                  adjustments = rentalTuroAdjustments(r),
                  earnings = rentalEarnings(r),
                  km = rentalDistance(r),
                  rentalExpenses=expensesFor(r.identification).filter((e)=>e.treatment!=="loan_principal"),
                  rentalInsurance=insuranceRecords.filter((record:any)=>Number(record.rental_identification)===r.identification),
                  linkedInsuranceExpenseIds=rentalInsurance.map((record:any)=>Number(record.expense_identification)).filter(Boolean),
                  linkedLegacyReimbursementIds=rentalInsurance.map((record:any)=>Number(record.reimbursement_expense_identification)).filter(Boolean),
                  linkedOtherCosts=rentalExpenses.filter((e)=>!String(e.category).toLowerCase().includes("insurance")).reduce((sum:number,e:Expense)=>sum+num(e.amount),0),
                  unregisteredInsurance=rentalExpenses.filter((e)=>String(e.category).toLowerCase().includes("insurance")&&!String(e.category).toLowerCase().includes("reimbursement")&&!linkedInsuranceExpenseIds.includes(e.identification)).reduce((sum:number,e:Expense)=>sum+num(e.amount),0),
                  unlinkedLegacyReimbursements=rentalExpenses.filter((e)=>String(e.category).toLowerCase().includes("insurance reimbursement")&&!linkedLegacyReimbursementIds.includes(e.identification)).reduce((sum:number,e:Expense)=>sum+num(e.amount),0),
                  linkedRecordInsurance=rentalInsurance.filter((record:any)=>record.responsibility!=="renter").reduce((sum:number,record:any)=>sum+Math.max(0,(Number(record.amount_cents||0)-Number(record.reimbursement_recorded_cents||0))/100),0),
                  linked=linkedOtherCosts+unregisteredInsurance+unlinkedLegacyReimbursements+linkedRecordInsurance,
                  directInsurance=rentalInsurance.filter((record:any)=>record.responsibility==="renter").reduce((sum:number,record:any)=>sum+Number(record.amount_cents||0)/100,0);
                return (
                  <tr key={r.identification}>
                    <td><input type="checkbox" aria-label={`Select rental #${r.identification}`} checked={selectedRentalIds.has(r.identification)} disabled={archivingRentals} onChange={(event) => setSelectedRentalIds((current) => { const next = new Set(current); if (event.target.checked) next.add(r.identification); else next.delete(r.identification); return next; })} /></td>
                    <td>
                      <strong>{r.renter || "Rental booking"}</strong>
                      <span className="cell-sub">#{r.identification} · {r.rental_type === "monthly" ? "Monthly contract" : r.use_weekly_package ? "Weekly package" : "Daily booking"}</span>
                    </td>
                     <td>{rentalAssignmentDisplayRows(r).map((assignment, index) => <span className="cell-sub rental-assignment-cell" key={`${r.identification}-${assignment.vehicle_identification}-${index}`}><strong>{carName(assignment.vehicle_identification)}</strong><span>{assignment.start_date === assignment.end_date ? `${assignment.start_date} (same-day)` : `${assignment.start_date} – ${assignment.end_date} (end exclusive)`}</span></span>)}</td>
                    <td>
                      {r.start_date}
                      <span className="cell-sub">to {r.end_date}</span>
                      {directInsurance>0&&<span className="cell-sub">Renter-direct insurance {money(directInsurance)}</span>}
                    </td>
                    <td>{r.rental_type==="monthly"?(monthlyContract(r.identification)?.contract_status||"Draft"):"—"}{r.rental_type==="monthly"&&monthlyContract(r.identification)?.next_due_date&&<span className="cell-sub">Due {monthlyContract(r.identification).next_due_date}</span>}</td>
                    <td>{km.toLocaleString()} km</td>
                    <td className="positive">{money(gross)}</td>
                    <td>{adjustments ? `−${money(adjustments)}` : money(0)}</td>
                    <td
                      className={
                        earnings - linked - rentalPlatformCosts(r) >= 0
                          ? "positive"
                          : "negative"
                      }
                    >
                      {money(earnings - linked - rentalPlatformCosts(r))}
                    </td>
                    <td>
                      <div className="row-actions">
                        <button
                          className="icon-button"
                          onClick={() => openEdit("rental", r)}
                          title="Edit rental"
                        >
                          <Settings2 size={16} />
                        </button>
                        <button type="button" className="secondary compact-button" onClick={() => setReconcileRental(r)} title="Preview a correction to vehicle assignments and posted revenue">Correct vehicle revenue</button>
                        <button type="button" className="secondary compact-button" onClick={() => setSwitchRental(r)}>Switch vehicle</button>
                        <button
                          className="icon-button"
                          title="Duplicate booking"
                          aria-label={`Duplicate booking for ${r.renter || `rental ${r.identification}`}`}
                          onClick={() => {
                            if (!window.confirm("Create a new unpaid draft from this booking? Payment history, odometer readings, and rental assignments will not be copied. The draft keeps the same dates and vehicle; change dates or vehicle if they overlap an existing booking.")) return;
                            openNewRental(createRentalDuplicateDraft(r as Rental & Record<string, unknown>));
                          }}
                        >
                          <Copy size={16} />
                        </button>
                        <button className="secondary compact-button" onClick={() => setPaymentRentalId(r.identification)}>
                          {r.rental_type === "monthly" ? "Manage contract" : "Payments"}
                        </button>
                        <button
                          className="icon-button danger"
                          aria-label={`Archive rental #${r.identification}`}
                          disabled={archivingRentals}
                          onClick={() => void archiveSingleRental(r.identification)}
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
        </div>
      )}
      <details id="insurance-management" className="panel secondary-workflows"><summary>Insurance management <span className="cell-sub">Premiums, coverage periods, expenses and reimbursements</span></summary><div className="secondary-workflows-content">
      <VehicleInsurancePremiumPanel cars={cars} onRowsChanged={context.setInsurancePremiums}/>
      <section className="panel" style={{ marginBottom: 18 }}>
        <h3>Monthly insurance</h3>
        <p>Track each contractual period and link company expenses or existing reimbursement entries. Renter-direct coverage stays outside company cash and revenue.</p>
        <form className="form-grid" onSubmit={saveInsurance}>
          <label>Vehicle<select required value={insuranceForm.vehicle_identification} onChange={e => setInsuranceForm({...insuranceForm,vehicle_identification:e.target.value,rental_identification:""})}><option value="">Choose vehicle</option>{cars.map((car:Car)=><option key={car.identification} value={car.identification}>{car.name}</option>)}</select></label>
          <label>Rental<select value={insuranceForm.rental_identification} onChange={e=>{const rental=rentals.find((r:Rental)=>r.identification===Number(e.target.value));setInsuranceForm({...insuranceForm,rental_identification:e.target.value,vehicle_identification:rental?.vehicle_identification||insuranceForm.vehicle_identification,period_start:rental?.start_date||insuranceForm.period_start,period_end:rental?.end_date||insuranceForm.period_end,coverage_start:rental?.start_date||insuranceForm.coverage_start,coverage_end:rental?.end_date||insuranceForm.coverage_end})}}><option value="">No linked rental</option>{rentals.filter((r:Rental)=>!insuranceForm.vehicle_identification||r.vehicle_identification===Number(insuranceForm.vehicle_identification)).map((r:Rental)=><option key={r.identification} value={r.identification}>#{r.identification} · {r.renter}</option>)}</select></label>
          <label>Period start<input type="date" required value={insuranceForm.period_start} onChange={e=>setInsuranceForm({...insuranceForm,period_start:e.target.value})}/></label><label>Period end<input type="date" required value={insuranceForm.period_end} onChange={e=>setInsuranceForm({...insuranceForm,period_end:e.target.value})}/></label>
          <label>Coverage start<input type="date" required value={insuranceForm.coverage_start} onChange={e=>setInsuranceForm({...insuranceForm,coverage_start:e.target.value})}/></label><label>Coverage end<input type="date" required value={insuranceForm.coverage_end} onChange={e=>setInsuranceForm({...insuranceForm,coverage_end:e.target.value})}/></label>
          <label>Insurance amount<NumericInput min="0" step="0.01" required value={insuranceForm.amount} onChange={e=>setInsuranceForm({...insuranceForm,amount:e.target.value})}/></label>
          <label>Responsible payer<select value={insuranceForm.responsibility} onChange={e=>setInsuranceForm({...insuranceForm,responsibility:e.target.value,actual_payer:e.target.value==='company'?'Corporation':e.target.value==='renter'?'Renter':'Shareholder',payment_status:e.target.value==='renter'?'direct':'unpaid',expense_identification:e.target.value==='renter'?'':'',reimbursement_expense_identification:e.target.value==='renter'?'':'',reimbursement_expected:e.target.value==='renter'?'0':insuranceForm.reimbursement_expected})}><option value="company">Company</option><option value="renter">Renter pays insurer directly</option><option value="shareholder">Shareholder / personal payment</option></select></label>
          <label>Actual payer<input value={insuranceForm.actual_payer} onChange={e=>setInsuranceForm({...insuranceForm,actual_payer:e.target.value})}/></label><label>Insurance provider<input value={insuranceForm.provider} onChange={e=>setInsuranceForm({...insuranceForm,provider:e.target.value})}/></label>
          <label>Policy reference<input value={insuranceForm.policy_reference} onChange={e=>setInsuranceForm({...insuranceForm,policy_reference:e.target.value})}/></label><label>Payment recipient<input value={insuranceForm.recipient} onChange={e=>setInsuranceForm({...insuranceForm,recipient:e.target.value})}/></label>
          {insuranceForm.responsibility!=='renter'&&<><label>Linked company insurance expense<select value={insuranceForm.expense_identification} onChange={e=>setInsuranceForm({...insuranceForm,expense_identification:e.target.value})}><option value="">Choose expense</option>{expenses.filter((x:Expense)=>x.vehicle_identification===Number(insuranceForm.vehicle_identification)&&String(x.category).toLowerCase().includes('insurance')&&!String(x.category).toLowerCase().includes('reimbursement')).map((x:Expense)=><option key={x.identification} value={x.identification}>#{x.identification} · {x.date} · {money(x.amount)}</option>)}</select></label><label>Expected renter reimbursement<NumericInput min="0" max={insuranceForm.amount||undefined} step="0.01" value={insuranceForm.reimbursement_expected} onChange={e=>setInsuranceForm({...insuranceForm,reimbursement_expected:e.target.value})}/></label><label>Existing reimbursement expense<select value={insuranceForm.reimbursement_expense_identification} onChange={e=>setInsuranceForm({...insuranceForm,reimbursement_expense_identification:e.target.value})}><option value="">None recorded</option>{expenses.filter((x:Expense)=>x.vehicle_identification===Number(insuranceForm.vehicle_identification)&&(x.treatment==='insurance_reimbursement'||String(x.category).toLowerCase().includes('insurance reimbursement'))).map((x:Expense)=><option key={x.identification} value={x.identification}>#{x.identification} · {x.date} · {money(Math.abs(x.amount))}</option>)}</select></label><p className="cell-sub wide">Record company and shareholder funded payments in the linked expense's Payments workflow. Status and cash flow are derived from posted payments.</p></>}
          <label className="wide">Notes<input value={insuranceForm.notes} onChange={e=>setInsuranceForm({...insuranceForm,notes:e.target.value})}/></label>
          <div className="wide"><button className="primary" type="submit">{insuranceEdit?'Update insurance period':'Add insurance period'}</button>{insuranceEdit&&<button type="button" className="secondary" onClick={()=>{setInsuranceEdit(null);location.reload()}}>Cancel</button>}</div>
        </form>
        <div className="table-panel"><table><thead><tr><th>Period</th><th>Vehicle / renter</th><th>Insurance amount</th><th>Payer</th><th>Status</th><th>Reimbursement</th><th>Net company cost</th><th></th></tr></thead><tbody>{insuranceRecords.map((record:any)=><tr key={record.identification} data-insurance-record-id={record.identification} tabIndex={-1}><td>{record.period_start} – {record.period_end}<span className="cell-sub">Coverage {record.coverage_start} – {record.coverage_end}</span></td><td>{carName(record.vehicle_identification)}{record.rental_identification&&<span className="cell-sub">Rental #{record.rental_identification}</span>}</td><td>{money(record.amount_cents/100)}</td><td>{record.actual_payer}{record.responsibility==='renter'&&<span className="cell-sub">Direct to provider</span>}</td><td>{record.derived_payment_status||record.payment_status}<span className="cell-sub">Paid {money(Number(record.insurance_paid_cents||0)/100)} · Due {money(Number(record.insurance_outstanding_cents||0)/100)}</span></td><td>{money(Number(record.reimbursement_recorded_cents||0)/100)} / {money(record.reimbursement_expected_cents/100)}<span className="cell-sub">Outstanding {money(Math.max(0,record.reimbursement_expected_cents-record.reimbursement_recorded_cents)/100)}</span></td><td>{money(record.responsibility==='renter'?0:Math.max(0,(record.amount_cents-record.reimbursement_recorded_cents)/100))}</td><td><button className="secondary compact-button" onClick={()=>{setInsuranceEdit(record);setInsuranceForm({...record,amount:(record.amount_cents/100).toFixed(2),reimbursement_expected:(record.reimbursement_expected_cents/100).toFixed(2),expense_identification:record.expense_identification||'',reimbursement_expense_identification:record.reimbursement_expense_identification||'',rental_identification:record.rental_identification||''})}}>Edit</button>{record.responsibility!=='renter'&&<button className="secondary compact-button" onClick={()=>setReimbursementRecord(record)}>Reimbursements</button>}</td></tr>)}</tbody></table></div>
      </section>
      </div></details>
      {paymentRentalId !== null && <Modal title={`${rentals.find(r=>r.identification===paymentRentalId)?.rental_type==="monthly"?"Monthly contract management":"Customer payments"} · Rental #${paymentRentalId}`} onClose={() => setPaymentRentalId(null)}>
        <RentalPaymentPanel rentalId={paymentRentalId} entities={entities as AccountingEntity[]} onChanged={refresh} />
      </Modal>}
      {reconcileRental && <AssignmentReconciliationPanel rental={reconcileRental} cars={cars} onClose={() => setReconcileRental(null)} onChanged={refresh} />}
      {switchRental && <RentalSwitchDialog rental={switchRental} cars={cars} rentals={rentals} blocks={context.availabilityBlocks || []} cancelledRentalIds={context.dashboardCashData?.cancelledRentalIds || []} onClose={() => setSwitchRental(null)} onChanged={async () => { setSwitchRental(null); await refresh(); }} />}
      {reimbursementRecord&&<Modal title={`Insurance reimbursements · #${reimbursementRecord.identification}`} onClose={()=>setReimbursementRecord(null)}><InsuranceReimbursementPanel record={reimbursementRecord} onChanged={async()=>{await refresh();}}/></Modal>}
    </>
  );
}

type SwitchPricingMode = "keep_original" | "daily" | "weekly" | "monthly" | "custom_adjustment" | "complimentary_upgrade" | "discount_credit";
type RentalSwitchRequest = {
  switch_date: string;
  replacement_vehicle_identification: number;
  original_return_odometer_km?: number | null;
  replacement_start_odometer_km?: number | null;
  pricing: { mode: SwitchPricingMode; rate_cents?: number; adjustment_cents?: number };
  reason: string;
  expected_contract_version: number;
};
type RentalSwitchPreview = {
  preview_hash: string;
  expected_contract_version: number;
  proposed_vehicle_assignments: Array<{ vehicle_identification: number; start_date: string; end_date: string }>;
  original_vehicle_identification: number;
  replacement_vehicle_identification: number;
  original_segment_start_date: string;
  original_segment_end_date: string;
  replacement_segment_start_date: string;
  replacement_segment_end_date: string;
  original_rate_basis: string;
  original_rate_cents: number;
  replacement_rate_cents: number | null;
  original_segment_subtotal_cents: number;
  replacement_segment_subtotal_cents: number;
  previous_contract_total_cents: number;
  revised_contract_total_cents: number;
  contract_delta_cents: number;
  total_received_cents: number;
  total_refunded_cents: number;
  previous_balance_cents: number;
  updated_balance_cents: number;
  updated_overpaid_cents: number;
  unapplied_monthly_credit_cents?: number;
  availability: { available: boolean; conflicts: string[] };
  blockers: string[];
  unchanged_charges_note: string;
};

function assignmentForDate(rental: Rental, date: string) {
  const rows = rentalAssignmentDisplayRows(rental);
  return rows.find((row) => row.start_date <= date && date < row.end_date) || null;
}

function initialSwitchDate(rental: Rental) {
  const lastServiceDate = addCalendarDays(rental.end_date, -1);
  const now = today();
  if (rental.start_date <= now && now <= lastServiceDate) return now;
  return rental.start_date < lastServiceDate ? addCalendarDays(rental.start_date, 1) : rental.start_date;
}

function RentalSwitchDialog({ rental, cars, rentals, blocks, cancelledRentalIds, onClose, onChanged }: {
  rental: Rental;
  cars: Car[];
  rentals: Rental[];
  blocks: Array<{ vehicle_identification: number; start_date: string; end_date: string; status: "active" | "cancelled" }>;
  cancelledRentalIds: number[];
  onClose: () => void;
  onChanged: () => Promise<void>;
}) {
  const [switchDate, setSwitchDate] = useState(() => initialSwitchDate(rental));
  const [replacementId, setReplacementId] = useState(0);
  const [originalReturnOdometer, setOriginalReturnOdometer] = useState("");
  const [replacementStartOdometer, setReplacementStartOdometer] = useState("");
  const [pricingMode, setPricingMode] = useState<SwitchPricingMode>("keep_original");
  const [rate, setRate] = useState("");
  const [adjustment, setAdjustment] = useState("");
  const [reason, setReason] = useState("");
  const [preview, setPreview] = useState<RentalSwitchPreview | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const previewRevision = useRef(0);
  const lastServiceDate = addCalendarDays(rental.end_date, -1);
  const currentAssignment = assignmentForDate(rental, switchDate);
  const currentVehicleId = currentAssignment?.vehicle_identification ?? 0;
  const replacementEndDate = currentAssignment?.end_date || rental.end_date;
  const cancellationIds = new Set<number>(cancelledRentalIds.map(Number));
  const availabilityEndDate = addCalendarDays(replacementEndDate, -1);
  const availability = currentAssignment && switchDate <= availabilityEndDate ? findVehiclesAvailableDuring({
    cars,
    rentals: rentals.filter((row) => row.identification !== rental.identification),
    blocks,
    cancelledRentalIds: cancellationIds,
    start: switchDate,
    through: availabilityEndDate,
  }).availableVehicleIds.filter((id) => id !== currentVehicleId) : [];
  const offeredIds = availability;

  useEffect(() => {
    if (!offeredIds.includes(replacementId)) setReplacementId(offeredIds[0] || 0);
  }, [offeredIds.join(","), replacementId]);

  const buildRequest = (): RentalSwitchRequest => ({
    switch_date: switchDate,
    replacement_vehicle_identification: replacementId,
    original_return_odometer_km: originalReturnOdometer === "" ? null : Number(originalReturnOdometer),
    replacement_start_odometer_km: replacementStartOdometer === "" ? null : Number(replacementStartOdometer),
    pricing: {
      mode: pricingMode,
      ...(["daily", "weekly", "monthly"].includes(pricingMode) ? { rate_cents: Math.round(Number(rate || 0) * 100) } : {}),
      ...(["custom_adjustment", "discount_credit"].includes(pricingMode) ? { adjustment_cents: Math.round(Number(adjustment || 0) * 100) } : {}),
    },
    reason: reason.trim(),
    expected_contract_version: Number((rental as Rental & { contract_version?: number }).contract_version || 1),
  });

  const update = (setter: (value: any) => void) => (value: any) => {
    previewRevision.current += 1;
    setter(value);
    setPreview(null);
    setConfirmed(false);
    setError("");
  };
  const requestPreview = async (event: React.FormEvent) => {
    event.preventDefault();
    const revision = ++previewRevision.current;
    const request = buildRequest();
    setBusy(true); setError(""); setPreview(null); setConfirmed(false);
    try {
      const result = await api<RentalSwitchPreview>(`/rentals/${rental.identification}/switch/preview`, { method: "POST", body: JSON.stringify(request) });
      if (previewRevision.current === revision) setPreview(result);
    } catch (requestError: any) {
      if (previewRevision.current === revision) setError(requestError.message || "Could not preview the vehicle switch.");
    } finally { setBusy(false); }
  };
  const confirmSwitch = async () => {
    if (!preview || !confirmed || !preview.availability.available || preview.availability.conflicts.length > 0 || preview.blockers.length > 0) return;
    setBusy(true); setError("");
    try {
      await api(`/rentals/${rental.identification}/switch/confirm`, { method: "POST", body: JSON.stringify({ ...buildRequest(), preview_hash: preview.preview_hash, confirm_contract_change: true }) });
      await onChanged();
    } catch (requestError: any) {
      setError(requestError.message || "Could not confirm the vehicle switch.");
    } finally { setBusy(false); }
  };
  const carLabel = (id: number) => cars.find((car) => car.identification === id)?.name || `Vehicle #${id}`;
  const dollars = (cents: number) => money(Number(cents || 0) / 100);

  return <Modal title={`Switch vehicle · ${rental.renter || `Rental #${rental.identification}`}`} onClose={onClose}>
    <form className="form-grid rental-switch-form" onSubmit={requestPreview}>
      <p className="field wide">Review availability and the contract impact before saving. Payments already received are not changed.</p>
      <label>Effective switch date<input type="date" required min={rental.start_date} max={lastServiceDate} value={switchDate} onChange={(event) => update(setSwitchDate)(event.target.value)} /></label>
      <label>Current vehicle<input readOnly value={currentAssignment ? carLabel(currentVehicleId) : "No valid assignment on this date"} /></label>
      <label>Replacement vehicle<select required value={replacementId || ""} onChange={(event) => update(setReplacementId)(Number(event.target.value))} disabled={!offeredIds.length}><option value="">{offeredIds.length ? "Choose a vehicle" : "No vehicles available for the remaining period"}</option>{offeredIds.map((id) => <option value={id} key={id}>{carLabel(id)}</option>)}</select></label>
      <label>Original vehicle return odometer (km; optional)<input type="number" min="0" step="0.1" value={originalReturnOdometer} onChange={(event) => update(setOriginalReturnOdometer)(event.target.value)} /></label>
      <label>Replacement vehicle starting odometer (km; optional)<input type="number" min="0" step="0.1" value={replacementStartOdometer} onChange={(event) => update(setReplacementStartOdometer)(event.target.value)} /></label>
      <p className="field wide">Remaining assigned period: {switchDate || "Choose a date"} to {replacementEndDate} (end date exclusive). A later existing switch remains in place.</p>
      <label>Replacement pricing<select value={pricingMode} onChange={(event) => update(setPricingMode)(event.target.value as SwitchPricingMode)}>
        <option value="keep_original">Keep original contract price</option><option value="daily">New daily rate</option><option value="weekly">New weekly rate</option><option value="monthly">New monthly rate</option><option value="custom_adjustment">Custom price adjustment</option><option value="complimentary_upgrade">Complimentary upgrade</option><option value="discount_credit">Discount or credit</option>
      </select></label>
      {["daily", "weekly", "monthly"].includes(pricingMode) && <label>Agreed {pricingMode} rate (CAD)<input type="number" min="0" step="0.01" required value={rate} onChange={(event) => update(setRate)(event.target.value)} /></label>}
      {["custom_adjustment", "discount_credit"].includes(pricingMode) && <label>{pricingMode === "discount_credit" ? "Discount / credit (CAD; enter a negative amount)" : "Custom adjustment (CAD; positive charge, negative credit)"}<input type="number" step="0.01" required value={adjustment} onChange={(event) => update(setAdjustment)(event.target.value)} /></label>}
      <label className="field wide">Reason for switch / price agreement<textarea required minLength={8} maxLength={500} value={reason} onChange={(event) => update(setReason)(event.target.value)} /><small>Enter at least 8 characters, including the agreed price decision.</small></label>
      {error && <p className="error-banner field wide" role="alert">{error}</p>}
      <div className="field wide rental-switch-actions"><button type="submit" className="primary" disabled={busy || !replacementId || !currentAssignment || reason.trim().length < 8 || switchDate < rental.start_date || switchDate > lastServiceDate}>{busy ? "Calculating…" : "Preview switch and price"}</button><button type="button" className="secondary" onClick={() => requestModalClose()} disabled={busy}>Cancel</button></div>
      {preview && <section className="panel field wide rental-switch-preview" aria-label="Vehicle switch financial and availability preview">
        <h3>Switch and contract impact preview</h3>
        <div className="table-panel"><table><thead><tr><th>Segment</th><th>Vehicle / period</th><th>Rate</th><th>Subtotal</th></tr></thead><tbody>
          <tr><th scope="row">Original</th><td>{carLabel(preview.original_vehicle_identification)} · {preview.original_segment_start_date}–{preview.original_segment_end_date}</td><td>{dollars(preview.original_rate_cents)} / {preview.original_rate_basis}</td><td>{dollars(preview.original_segment_subtotal_cents)}</td></tr>
          <tr><th scope="row">Replacement</th><td>{carLabel(preview.replacement_vehicle_identification)} · {preview.replacement_segment_start_date}–{preview.replacement_segment_end_date}</td><td>{preview.replacement_rate_cents == null ? "Original contract allocation" : `${dollars(preview.replacement_rate_cents)} / ${pricingMode}`}</td><td>{dollars(preview.replacement_segment_subtotal_cents)}</td></tr>
        </tbody></table></div>
        <div className="metrics"><div className="metric-card"><span>Previous contract total</span><strong>{dollars(preview.previous_contract_total_cents)}</strong></div><div className="metric-card"><span>Revised contract total</span><strong>{dollars(preview.revised_contract_total_cents)}</strong></div><div className="metric-card"><span>Additional charge / credit</span><strong>{dollars(preview.contract_delta_cents)}</strong></div><div className="metric-card"><span>Payments received</span><strong>{dollars(preview.total_received_cents)}</strong><small>Refunds recorded: {dollars(preview.total_refunded_cents)}</small></div><div className="metric-card"><span>Outstanding before</span><strong>{dollars(preview.previous_balance_cents)}</strong></div><div className="metric-card"><span>Outstanding after</span><strong>{dollars(preview.updated_balance_cents)}</strong>{preview.updated_overpaid_cents > 0 && <small>Overpaid / credit: {dollars(preview.updated_overpaid_cents)}</small>}</div></div>
        <p>{pricingMode === "keep_original" || pricingMode === "complimentary_upgrade" ? "Replacement segment keeps the existing contract price." : pricingMode === "custom_adjustment" || pricingMode === "discount_credit" ? "The agreed adjustment applies to the replacement segment base price." : `Replacement segment uses the agreed ${pricingMode} rate, with its service-period calculation shown above.`}</p>
        {preview.unchanged_charges_note && <p>{preview.unchanged_charges_note}</p>}
        {Number(preview.unapplied_monthly_credit_cents || 0) > 0 && <p className="hint-box">Monthly credit beyond unpaid installments: {dollars(Number(preview.unapplied_monthly_credit_cents))}. Paid installment and payment history stays unchanged; the revised contract balance is shown above.</p>}
        <p>Vehicles passing the local availability search for this period: {offeredIds.map(carLabel).join(", ") || "None"}. The server rechecks availability before confirmation.</p>
        {(preview.availability.conflicts.length > 0 || preview.blockers.length > 0 || !preview.availability.available) && <div className="error-banner" role="alert"><strong>Switch cannot be confirmed</strong><ul>{[...preview.availability.conflicts, ...preview.blockers].map((conflict, index) => <li key={`${index}-${conflict}`}>{conflict}</li>)}</ul></div>}
        <label className="rental-switch-confirm"><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />I reviewed the availability and revised contract total and confirm this switch.</label>
        <div className="rental-switch-actions"><button type="button" className="primary" onClick={() => void confirmSwitch()} disabled={busy || !confirmed || !preview.availability.available || preview.availability.conflicts.length > 0 || preview.blockers.length > 0}>{busy ? "Saving…" : "Confirm vehicle switch and price"}</button><button type="button" className="secondary" onClick={() => { setPreview(null); setConfirmed(false); }} disabled={busy}>Edit switch</button></div>
      </section>}
    </form>
  </Modal>;
}
