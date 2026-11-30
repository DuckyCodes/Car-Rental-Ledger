import { Metric, Empty, Modal } from "../Ui";
import { useState } from "react";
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
import type { AccountingEntity } from "../../model";
import { RentalPaymentPanel } from "./RentalPaymentPanel";
import { api } from "../../api";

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
  const [paymentRentalId, setPaymentRentalId] = useState<number | null>(null);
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
    openEdit,
    remove,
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
        <button className="secondary" onClick={() => openNew("rental")}>
          <Plus size={16} /> Add rental
        </button>
      </div>
      <section className="panel" style={{ marginBottom: 18 }}>
        <h3>Monthly insurance</h3>
        <p>Track each contractual period and link company expenses or existing reimbursement entries. Renter-direct coverage stays outside company cash and revenue.</p>
        <form className="form-grid" onSubmit={saveInsurance}>
          <label>Vehicle<select required value={insuranceForm.vehicle_identification} onChange={e => setInsuranceForm({...insuranceForm,vehicle_identification:e.target.value,rental_identification:""})}><option value="">Choose vehicle</option>{cars.map((car:Car)=><option key={car.identification} value={car.identification}>{car.name}</option>)}</select></label>
          <label>Rental<select value={insuranceForm.rental_identification} onChange={e=>{const rental=rentals.find((r:Rental)=>r.identification===Number(e.target.value));setInsuranceForm({...insuranceForm,rental_identification:e.target.value,vehicle_identification:rental?.vehicle_identification||insuranceForm.vehicle_identification,period_start:rental?.start_date||insuranceForm.period_start,period_end:rental?.end_date||insuranceForm.period_end,coverage_start:rental?.start_date||insuranceForm.coverage_start,coverage_end:rental?.end_date||insuranceForm.coverage_end})}}><option value="">No linked rental</option>{rentals.filter((r:Rental)=>!insuranceForm.vehicle_identification||r.vehicle_identification===Number(insuranceForm.vehicle_identification)).map((r:Rental)=><option key={r.identification} value={r.identification}>#{r.identification} · {r.renter}</option>)}</select></label>
          <label>Period start<input type="date" required value={insuranceForm.period_start} onChange={e=>setInsuranceForm({...insuranceForm,period_start:e.target.value})}/></label><label>Period end<input type="date" required value={insuranceForm.period_end} onChange={e=>setInsuranceForm({...insuranceForm,period_end:e.target.value})}/></label>
          <label>Coverage start<input type="date" required value={insuranceForm.coverage_start} onChange={e=>setInsuranceForm({...insuranceForm,coverage_start:e.target.value})}/></label><label>Coverage end<input type="date" required value={insuranceForm.coverage_end} onChange={e=>setInsuranceForm({...insuranceForm,coverage_end:e.target.value})}/></label>
          <label>Insurance amount<input type="number" min="0" step="0.01" required value={insuranceForm.amount} onChange={e=>setInsuranceForm({...insuranceForm,amount:e.target.value})}/></label>
          <label>Responsible payer<select value={insuranceForm.responsibility} onChange={e=>setInsuranceForm({...insuranceForm,responsibility:e.target.value,actual_payer:e.target.value==='company'?'Corporation':e.target.value==='renter'?'Renter':'Shareholder',payment_status:e.target.value==='renter'?'direct':'unpaid'})}><option value="company">Company</option><option value="renter">Renter pays insurer directly</option><option value="shareholder">Shareholder / personal payment</option></select></label>
          <label>Actual payer<input value={insuranceForm.actual_payer} onChange={e=>setInsuranceForm({...insuranceForm,actual_payer:e.target.value})}/></label><label>Insurance provider<input value={insuranceForm.provider} onChange={e=>setInsuranceForm({...insuranceForm,provider:e.target.value})}/></label>
          <label>Policy reference<input value={insuranceForm.policy_reference} onChange={e=>setInsuranceForm({...insuranceForm,policy_reference:e.target.value})}/></label><label>Payment recipient<input value={insuranceForm.recipient} onChange={e=>setInsuranceForm({...insuranceForm,recipient:e.target.value})}/></label>
          {insuranceForm.responsibility!=='renter'&&<><label>Payment status<select value={insuranceForm.payment_status} onChange={e=>setInsuranceForm({...insuranceForm,payment_status:e.target.value})}><option value="unpaid">Unpaid</option><option value="partial">Partially paid</option><option value="paid">Paid</option></select></label><label>Payment date<input type="date" value={insuranceForm.payment_date} onChange={e=>setInsuranceForm({...insuranceForm,payment_date:e.target.value})}/></label><label>Payment method<input value={insuranceForm.payment_method} onChange={e=>setInsuranceForm({...insuranceForm,payment_method:e.target.value})}/></label><label>Linked company insurance expense<select value={insuranceForm.expense_identification} onChange={e=>setInsuranceForm({...insuranceForm,expense_identification:e.target.value})}><option value="">Choose expense</option>{expenses.filter((x:Expense)=>x.vehicle_identification===Number(insuranceForm.vehicle_identification)&&!String(x.category).toLowerCase().includes('reimbursement')).map((x:Expense)=><option key={x.identification} value={x.identification}>#{x.identification} · {x.date} · {money(x.amount)}</option>)}</select></label><label>Expected renter reimbursement<input type="number" min="0" max={insuranceForm.amount||undefined} step="0.01" value={insuranceForm.reimbursement_expected} onChange={e=>setInsuranceForm({...insuranceForm,reimbursement_expected:e.target.value})}/></label><label>Existing reimbursement expense<select value={insuranceForm.reimbursement_expense_identification} onChange={e=>setInsuranceForm({...insuranceForm,reimbursement_expense_identification:e.target.value})}><option value="">None recorded</option>{expenses.filter((x:Expense)=>x.vehicle_identification===Number(insuranceForm.vehicle_identification)&&(x.treatment==='insurance_reimbursement'||String(x.category).toLowerCase().includes('insurance reimbursement'))).map((x:Expense)=><option key={x.identification} value={x.identification}>#{x.identification} · {x.date} · {money(Math.abs(x.amount))}</option>)}</select></label></>}
          <label className="wide">Notes<input value={insuranceForm.notes} onChange={e=>setInsuranceForm({...insuranceForm,notes:e.target.value})}/></label>
          <div className="wide"><button className="primary" type="submit">{insuranceEdit?'Update insurance period':'Add insurance period'}</button>{insuranceEdit&&<button type="button" className="secondary" onClick={()=>{setInsuranceEdit(null);location.reload()}}>Cancel</button>}</div>
        </form>
        <div className="table-panel"><table><thead><tr><th>Period</th><th>Vehicle / renter</th><th>Insurance amount</th><th>Payer</th><th>Status</th><th>Reimbursement</th><th>Net company cost</th><th></th></tr></thead><tbody>{insuranceRecords.map((record:any)=><tr key={record.identification}><td>{record.period_start} – {record.period_end}<span className="cell-sub">Coverage {record.coverage_start} – {record.coverage_end}</span></td><td>{carName(record.vehicle_identification)}{record.rental_identification&&<span className="cell-sub">Rental #{record.rental_identification}</span>}</td><td>{money(record.amount_cents/100)}</td><td>{record.actual_payer}{record.responsibility==='renter'&&<span className="cell-sub">Direct to provider</span>}</td><td>{record.payment_status}</td><td>{money(Number(record.reimbursement_recorded_cents||0)/100)} / {money(record.reimbursement_expected_cents/100)}</td><td>{money(record.responsibility==='renter'?0:Math.max(0,(record.amount_cents-record.reimbursement_recorded_cents)/100))}</td><td><button className="secondary compact-button" onClick={()=>{setInsuranceEdit(record);setInsuranceForm({...record,amount:(record.amount_cents/100).toFixed(2),reimbursement_expected:(record.reimbursement_expected_cents/100).toFixed(2),expense_identification:record.expense_identification||'',reimbursement_expense_identification:record.reimbursement_expense_identification||'',rental_identification:record.rental_identification||''})}}>Edit</button></td></tr>)}</tbody></table></div>
      </section>
      {rentals.length === 0 ? (
        <Empty
          text="Add a completed or active rental to see its profitability."
          action="Add rental"
          onClick={() => openNew("rental")}
        />
      ) : (
        <div className="panel table-panel">
          <table>
            <thead>
              <tr>
                <th>Renter / booking</th>
                <th>Vehicle</th>
                <th>Dates</th>
                <th>Rental km</th>
                <th>Gross revenue</th>
                <th>Turo adjustments</th>
                <th>Trip net after costs</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {[...rentals]
                .sort(
                  (a, b) =>
                    b.start_date.localeCompare(a.start_date) ||
                    b.identification - a.identification,
                )
                .map((r) => {
                const gross = rentalGrossRevenue(r),
                  adjustments = rentalTuroAdjustments(r),
                  earnings = rentalEarnings(r),
                  km = rentalDistance(r),
                  linked = expensesFor(r.identification)
                    .filter((e) => e.treatment !== "loan_principal")
                    .reduce((s, e) => s + num(e.amount), 0);
                return (
                  <tr key={r.identification}>
                    <td>
                      <strong>{r.renter || "Rental booking"}</strong>
                      <span className="cell-sub">#{r.identification}</span>
                    </td>
                    <td>{carName(r.vehicle_identification)}</td>
                    <td>
                      {r.start_date}
                      <span className="cell-sub">to {r.end_date}</span>
                    </td>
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
                        <button className="secondary compact-button" onClick={() => setPaymentRentalId(r.identification)}>
                          Payments
                        </button>
                        <button
                          className="icon-button danger"
                          onClick={() => remove("rentals", r.identification)}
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
      {paymentRentalId !== null && <Modal title={`Customer payments · Rental #${paymentRentalId}`} onClose={() => setPaymentRentalId(null)}>
        <RentalPaymentPanel rentalId={paymentRentalId} entities={entities as AccountingEntity[]} onChanged={refresh} />
      </Modal>}
    </>
  );
}
