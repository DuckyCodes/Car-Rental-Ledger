import { useEffect, useState } from "react";
import { calculateDashboardFinancials, dashboardRentalValue } from "../../../../dashboardFinancials";
import { dashboardInsights } from "../../../../dashboardInsights";
import type { PageContext } from "../OverviewTypes";

const dollars = (cents: number) => `$${(cents / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const signedDollars = (cents: number) => cents < 0 ? `−${dollars(Math.abs(cents))}` : dollars(cents);
const dollarsOrUnavailable = (cents: number | null, unavailable = "Not allocated by vehicle") => cents == null ? unavailable : dollars(cents);
const dateLabel = (value: string) => value ? new Date(`${value}T12:00:00`).toLocaleDateString() : "—";
const value = (n: number) => Number.isFinite(n) ? n.toLocaleString(undefined, { maximumFractionDigits: 1 }) : "0";
const preciseValue = (n: number) => Number.isFinite(n) ? n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : "0.00";
const managementCashStorageKey = "car-rental-ledger-management-cash-estimates-v1";
type ManagementCashEstimate = { receipts: string; payments: string };
const readManagementCashEstimates = (): Record<string, ManagementCashEstimate> => {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(managementCashStorageKey) || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch { return {}; }
};

function Metric({ label, amount, note }: { label: string; amount: string; note?: string }) {
  return <article className="metric-card financial-metric"><span className="metric-top">{label}</span><strong className="metric-value">{amount}</strong>{note && <small className="metric-hint">{note}</small>}</article>;
}

export function OverviewMetrics({ context }: { context: PageContext }) {
  const cashData = context.dashboardCashData || { transactions: [], cancelledRentalIds: [] };
  const expensesWithPaymentRows = new Set((cashData.transactions || [])
    .filter((transaction: any) => transaction.source_type === "expense")
    .map((transaction: any) => Number(transaction.source_id)));
  const expenseRecordsWithoutPaymentCount = context.expenses.filter((expense: any) => !expensesWithPaymentRows.has(Number(expense.identification))).length;
  const forecastInput = {
    cars: context.cars, rentals: context.rentals, expenses: context.expenses,
    vehicleLoanLedgers: context.vehicleFinancingLedgers || {},
    transactions: cashData.transactions, cancelledRentalIds: cashData.cancelledRentalIds,
    recognizedRentalRevenue: cashData.recognizedRentalRevenue,
    switchPriceTerms: cashData.switchPriceTerms,
    otherCashFlows: cashData.otherCashFlows,
    rentalInstallments:cashData.rentalInstallments||[],rentalBalances:cashData.rentalBalances||[],confirmedRentalReceipts:cashData.confirmedRentalReceipts||[],managementBalanceConfirmations:cashData.managementBalanceConfirmations||[],
    insuranceRecords:context.insuranceRecords||[],insuranceReimbursementTransactions:context.insuranceReimbursementTransactions||[],
    availabilityBlocks: context.availabilityBlocks || [],
    period: context.month, today: context.today(), allThroughToday: context.allTimeBasis === "through-today",
    insuranceCostForMonth: context.insuranceCostForMonth,
    insuranceBreakdownForDateRange: context.insuranceBreakdownForDateRange,
    insurancePremiums: context.insurancePremiums,
    vehicleId: context.vehicleFilter, rentalValue: (r: any) => dashboardRentalValue(r, context.rentalRevenue),
  };
  const report = calculateDashboardFinancials(forecastInput);
  const perVehicleForecasts=context.cars.map((car:any)=>({car,report:calculateDashboardFinancials({...forecastInput,vehicleId:String(car.identification)})}));
  const selectedLabel = context.month === "all" ? "All time" : context.month;
  const selectedVehicle = context.vehicleFilter !== "all";
  const estimateKey = `${selectedLabel}|${context.vehicleFilter}`;
  const [cashEstimates, setCashEstimates] = useState<Record<string, ManagementCashEstimate>>(readManagementCashEstimates);
  useEffect(() => {
    try { window.localStorage.setItem(managementCashStorageKey, JSON.stringify(cashEstimates)); }
    catch { /* Browser storage can be disabled or full. The estimate remains usable for this page session. */ }
  }, [cashEstimates]);
  const managementCash = cashEstimates[estimateKey] || { receipts: "", payments: "" };
  const managementReceiptsCents = Number.isFinite(Number(managementCash.receipts)) ? Math.max(0, Math.round(Number(managementCash.receipts || 0) * 100)) : 0;
  const managementPaymentsCents = Number.isFinite(Number(managementCash.payments)) ? Math.max(0, Math.round(Number(managementCash.payments || 0) * 100)) : 0;
  const hasManagementCashEstimate = managementCash.receipts !== "" || managementCash.payments !== "";
  const loanSchedule = report.forecastLoanPaymentSchedule || [];
  const scheduledLoanDates = loanSchedule.filter((row: any) => row?.date).map((row: any) => {
    const vehicle = context.cars.find((car: any) => car.identification === row.vehicle_identification);
    return `${vehicle?.name || `Vehicle ${row.vehicle_identification}`} ${dateLabel(row.date)} ${dollars(row.amount_cents)}`;
  });
  const undatedLoanScheduleCents = loanSchedule.filter((row: any) => !row?.date).reduce((sum: number, row: any) => sum + (Number(row?.amount_cents) || 0), 0);
  const loanScheduleNote = [
    scheduledLoanDates.join(" · ") || "No dated installment falls in this window",
    undatedLoanScheduleCents ? `${dollars(undatedLoanScheduleCents)} has no recorded due date` : "",
    report.forecastLoanPaymentDateUncertainCents ? `${dollars(report.forecastLoanPaymentDateUncertainCents)} has no recorded schedule date` : "",
    report.forecastLoanPaymentBalanceUncertainCents ? `${dollars(report.forecastLoanPaymentBalanceUncertainCents)} is not confirmed against a dated loan balance` : "",
    "Scheduled is not paid.",
  ].filter(Boolean).join(" ");
  const insights = dashboardInsights({
    earnedUnpaidCents: report.earnedUnpaidCents,
    netOperatingResultCents: report.netOperatingResultCents,
    forecastCashFlowCents: report.forecastCashFlowCents,
  });
  return <div className="financial-dashboard">
    {report.assignmentReviewRows.length > 0 && <section className="panel financial-section" role="alert"><div className="panel-heading"><div><h3>Vehicle assignment records need review</h3><p>{report.assignmentReviewRows.length} rental(s) have invalid timelines. {dollars(report.unallocatedAssignmentRevenueCents)} rental value is currently unallocated, not included in vehicle totals.</p></div></div><ul>{report.assignmentReviewRows.slice(0, 8).map((row: any) => <li key={row.rental_identification}>Rental #{row.rental_identification} · {dollars(row.unallocated_revenue_cents)} unallocated: {row.reason}</li>)}</ul></section>}
    {report.assignmentMileageReviewRows.length > 0 && <section className="panel financial-section" role="status"><div className="panel-heading"><div><h3>Rental mileage totals need review</h3><p>Vehicle totals keep the recorded segment readings. These rentals do not reconcile to their rental-level kilometre totals.</p></div></div><ul>{report.assignmentMileageReviewRows.slice(0, 8).map((row: any) => <li key={row.rental_identification}>Rental #{row.rental_identification} · segment readings {value(row.assigned_kilometres)} km vs rental total {value(row.source_kilometres)} km ({row.discrepancy_kilometres > 0 ? "+" : ""}{preciseValue(row.discrepancy_kilometres)} km){row.has_estimated_mileage ? " · includes estimated segment mileage" : " · all segment mileage is recorded"}</li>)}</ul></section>}
    <section className="panel financial-section">
      <div className="panel-heading"><div><h3>Business overview</h3><p>{selectedLabel} · contract value is not the same as earned revenue or cash collected</p></div></div>
      <div className="metrics">
        <Metric label="Earned rental revenue" amount={dollars(report.earnedCents)} note={`Posted ${dollars(report.postedEarnedCents)} · estimated ${dollars(report.estimatedEarnedCents)} from service days without posted recognition`} />
        <Metric label="Booked contract value" amount={dollars(report.bookedCents)} note="Eligible bookings overlapping this period, including unconfirmed short-term rentals" />
        <Metric label="Accounting-confirmed booked value" amount={dollars(report.confirmedBookedCents)} note="Only records marked confirmed for accounting review; this is separate from operational booking status" />
        <Metric label="Confirmed future rental revenue" amount={dollars(report.confirmedFutureRevenueCents)} note="Contracted service after today; excludes hypothetical scenarios" />
        <Metric label="Rental cash collected" amount={dollarsOrUnavailable(report.rentalCollected)} note={`${selectedVehicle ? "Vehicle view uses dated switch subtotals where recorded, otherwise an analytical segment allocation" : "Posted rental receipts, less refunds"}. ${dollars(report.analyticallyAllocatedRentalCashCents)} is allocated across switched rentals; ${dollars(report.rentalCashUnallocatedPeriodCents)} remains unallocated.`} />
        <Metric label="Outstanding rental revenue" amount={dollarsOrUnavailable(report.outstandingCents)} note={selectedVehicle ? "Vehicle amount is an analytical allocation by contract segment, not a vehicle-specific receivable recorded in the ledger." : `Earned and unpaid ${dollarsOrUnavailable(report.earnedUnpaidCents)} · future service ${dollarsOrUnavailable(report.futureCents)}`} />
      </div>
    </section>
    {insights.length > 0 && <section className="panel financial-section" aria-label="Actionable business insights">
      <div className="panel-heading"><div><h3>Suggested reviews</h3><p>Based on this period's recorded results and labeled forecasts</p></div></div>
      <ul className="report-review-alerts">{insights.map((insight) => <li key={insight.kind}>
        {insight.kind === "earned-rental-unpaid" && <>{dollars(insight.amountCents)} of earned rental revenue remains unpaid. Review its payment status.</>}
        {insight.kind === "negative-result-estimate" && <>{selectedLabel} net operating result is estimated at {signedDollars(insight.amountCents)} after depreciation. Review vehicle costs and rental rates.</>}
        {insight.kind === "forecast-cash-shortfall" && <>Next 30-day cash flow is forecast at {signedDollars(insight.amountCents)}. Review expected receipts and scheduled payments.</>}
      </li>)}</ul>
    </section>}

    <section className="panel financial-section">
      <div className="panel-heading"><div><h3>Active rentals</h3><p>Current bookings with earnings recognized only through today</p></div></div>
      <div className="metrics">
        <Metric label="Active rentals" amount={String(report.activeCount)} />
        <Metric label="Active rental revenue earned this period" amount={dollars(report.activeRevenueEarnedCents)} />
        <Metric label="Remaining contracted revenue" amount={dollars(report.activeRemainingCents)} />
        <Metric label="Active rental days this period" amount={value(report.activeRentalDays)} />
        <Metric label="Current vehicle utilization" amount={`${(report.utilization * 100).toFixed(1)}%`} note={`${value(report.occupiedRentalDays)} occupied days ÷ ${value(report.availableVehicleDays)} available fleet days${report.blockedVehicleDays ? ` · ${value(report.blockedVehicleDays)} unavailable days excluded` : ""}`} />
      </div>
      {report.activeRentalRows.length ? <div className="table-wrap"><table><thead><tr><th>Vehicle / renter</th><th>Rental dates</th><th>Contract</th><th>Earned to date</th><th>Remaining</th><th>Posted cash</th><th>Confirmed, unreconciled</th><th>Outstanding after confirmations</th><th>Days elapsed / left</th></tr></thead><tbody>
        {report.activeRentalRows.map(({ rental, rowKey, vehicleLabel, totalCents, earnedCents, remainingCents, collectedCents, confirmedCents, outstandingCents, daysElapsed, daysRemaining }: any) => {
          const car = context.cars.find((item: any) => item.identification === rental.vehicle_identification);
          return <tr key={rowKey || rental.identification}><td>{vehicleLabel || car?.name || car?.make_model || `Vehicle ${rental.vehicle_identification}`}<small>{rental.renter || `Booking #${rental.identification}`}</small></td><td>{dateLabel(rental.start_date)} – {dateLabel(rental.end_date)}</td><td>{dollars(totalCents)}</td><td>{dollars(earnedCents)}</td><td>{dollars(remainingCents)}</td><td>{dollarsOrUnavailable(collectedCents)}</td><td>{dollarsOrUnavailable(confirmedCents)}{confirmedCents>0&&<small>Awaiting bank reconciliation, not cash</small>}</td><td>{dollarsOrUnavailable(outstandingCents)}</td><td>{daysElapsed} / {daysRemaining}</td></tr>;
        })}
      </tbody></table></div> : <p className="empty-inline">No active rentals for this vehicle selection.</p>}
    </section>

    <section className="panel financial-section">
      <div className="panel-heading"><div><h3>Management P&amp;L estimate</h3><p>Service / incurred-date estimate. It includes estimated service revenue and may include unposted legacy expense rows or insurance planning assumptions. Accounting shows the posted-book P&amp;L separately. Scheduled payments are not treated as paid; loan principal is excluded from profit.</p></div></div>
      <div className="financial-lines">
        <div><strong>Revenue</strong><span>Earned rental revenue</span><b>{dollars(report.earnedCents)}</b><span>Other rental income</span><b>{dollars(report.otherRentalIncomeCents)}</b><span>Total earned revenue</span><b>{dollars(report.earnedCents + report.otherRentalIncomeCents)}</b></div>
        <div><strong>Operating expenses</strong><span>Gross insurance, including recorded costs and planning estimates</span><b>{dollars(report.expenseGroupsCents.insurance)}</b><span>Contractual renter-covered insurance (credit, not necessarily received)</span><b>−{dollars(report.insuranceReimbursementsCents)}</b><span>Maintenance and repairs</span><b>{dollars(report.expenseGroupsCents.maintenance)}</b><span>Cleaning</span><b>{dollars(report.expenseGroupsCents.cleaning)}</b><span>Charging</span><b>{dollars(report.expenseGroupsCents.charging)}</b><span>Licensing and registration</span><b>{dollars(report.expenseGroupsCents.licensing)}</b><span>Other operating expenses</span><b>{dollars(Math.max(0, report.operatingExpensesGrossCents - Object.values(report.expenseGroupsCents).reduce((a: number, b: number) => a + b, 0)))}</b><span>Total operating expenses (net of contractual coverage)</span><b>{dollars(report.operatingExpenseCents)}</b></div>
        <div><strong>Financing and result</strong><span>Loan and insurance financing interest expense</span><b>{dollars(report.interestExpenseCents)}</b><span>Loan principal repayments (excluded from profit)</span><b>{dollars(report.principalPaidCents)}</b><span>Finance payments awaiting principal / interest breakdown</span><b>{dollars(report.unclassifiedFinanceCents)}</b><span>Operating profit before interest and depreciation</span><b>{dollars(report.operatingProfitCents)}</b><span>Time-based depreciation expense (estimated)</span><b>{dollars(report.depreciationCents)}</b><span>Net operating result after interest and depreciation</span><b>{dollars(report.netOperatingResultCents)}</b></div>
      </div>
      {report.insurancePolicyReviewNotes.length > 0 && <p className="accounting-warning" role="status">Insurance estimates and policy items requiring review are not evidence of premium or installment payments. {report.insurancePolicyReviewNotes.join(" ")}</p>}
    </section>

    <section className="panel financial-section">
      <div className="panel-heading"><div><h3>Recorded cash movement · posted transactions</h3><p>{selectedVehicle ? "Rental receipts and deposits are analytically allocated by contract segment for this vehicle view, not attributed to the vehicle in the original cash record." : "Deposits are shown as cash received but excluded from earned rental revenue."} This is ledger-recorded movement and is not bank-reconciled. Across active expense records, {expenseRecordsWithoutPaymentCount} have no linked payment row. Payment status is unknown, so $0 posted payments does not mean actual expenses were $0 or that the amounts are unpaid.</p></div></div>
      <div className="financial-lines"><div><strong>Inflows</strong><span>Rental payments received (net refunds)</span><b>{dollarsOrUnavailable(report.rentalCollected)}</b><span>Insurance reimbursements received</span><b>{dollars(report.insuranceReceipts)}</b><span>Security deposits received (net refunds)</span><b>{dollarsOrUnavailable(report.deposits)}</b><span>Other journaled cash inflows / (outflows)</span><b>{dollars(report.otherCashFlowCents)}</b></div><div><strong>Outflows</strong><span>Operating expense payments</span><b>{dollars(report.operatingPaidCents)}</b><span>Loan interest paid</span><b>{dollars(report.interestPaidCents)}</b><span>Loan principal paid</span><b>{dollars(report.principalPaidCents)}</b><span>Other financing payments</span><b>{dollars(report.otherFinancingPaidCents)}</b><span>Capital purchases</span><b>{dollars(report.capitalPaidCents)}</b><span>Net cash flow</span><b>{dollarsOrUnavailable(report.netCashFlowCents)}</b></div></div>
    </section>

    <section className="panel financial-section">
      <div className="panel-heading"><div><h3>Vehicle economics</h3><p>Loan balances use the latest dated statement or an estimate from posted principal transactions. Scheduled dates do not count as payments. Operating results include recorded operating costs and posted or recorded interest; missing lender statements can make the estimate incomplete.</p></div></div>
      <div className="table-wrap"><table><thead><tr><th>Vehicle</th><th>Market value</th><th>Loan principal outstanding</th><th>Balance source / date</th><th>Posted principal paid (lifetime to date)</th><th>Other balance reduction (inferred, lifetime to date)</th><th>Monthly earned</th><th>Daily / weekly earned</th><th>Net result after interest and depreciation (estimate)</th></tr></thead><tbody>
        {report.vehicleEconomics.map(({ car, vehicleValueCents, loanBalanceCents, loanBalanceSource, postedPrincipalPaidCents, inferredPrincipalReductionCents, monthlyRevenueCents, shortTermRevenueCents, netOperatingResultCents }: any) => <tr key={car.identification}><td>{car.name || car.make_model}</td><td>{dollars(vehicleValueCents)}</td><td>{loanBalanceCents == null ? "Unavailable" : dollars(loanBalanceCents)}</td><td>{loanBalanceSource}</td><td>{postedPrincipalPaidCents == null ? "Unavailable" : dollars(postedPrincipalPaidCents)}</td><td>{inferredPrincipalReductionCents == null ? "Unavailable" : dollars(inferredPrincipalReductionCents)}</td><td>{dollars(monthlyRevenueCents)}</td><td>{dollars(shortTermRevenueCents)}</td><td>{dollars(netOperatingResultCents)}</td></tr>)}
      </tbody></table></div>
    </section>

    <section className="panel financial-section">
      <div className="panel-heading"><div><h3>Booking performance</h3><p>Service-period measures include active rentals; future days are booked, not occupied</p></div></div>
      <div className="metrics"><Metric label="Booked rental days" amount={value(report.bookedRentalDays)} /><Metric label="Active rental days" amount={value(report.activeRentalDays)} /><Metric label="Completed rental days" amount={value(report.completedRentalDays)} /><Metric label="Vehicle utilization" amount={`${(report.utilization * 100).toFixed(1)}%`} /><Metric label="Average rental revenue / booking" amount={dollars(report.averageRevenuePerBookingCents)} /><Metric label="Average revenue / rental day" amount={dollars(report.averageRevenuePerRentalDayCents)} /><Metric label="Average km / booking" amount={`${value(report.averageKmPerBooking)} km`} /><Metric label="Average km / rental day" amount={`${value(report.averageKmPerRentalDay)} km`} /><Metric label="Total rental km" amount={`${value(report.rentalKm)} km`} note={`${value(report.estimatedRentalKm)} km estimated by service-day allocation`} /></div>
    </section>

    <section className="panel financial-section forecast-section">
      <div className="panel-heading"><div><h3>Financial forecast · next 30 days · estimates</h3><p>Future service days in active and upcoming bookings, one month of recurring costs and the next configured loan payments</p></div></div>
      <div className="metrics">
        <Metric label="Scheduled vehicle loan installments" amount={dollars(report.forecastLoanPaymentCents)} note={loanScheduleNote} />
        <Metric label="Confirmed booked rental revenue" amount={dollars(report.forecastRevenueCents)} note="Confirmed booking service value, not cash receipts. Prepaid rent is not counted again as a collection." />
        <Metric label="Unconfirmed booking value" amount={dollars(report.forecastUnconfirmedRevenueCents)} note="Conditional upside only. Excluded from confirmed-bookings forecast profit and cash surplus." />
        <Metric label="Expected dated rental collections" amount={dollars(report.forecastDatedRentalCollectionsCents)} note="Unpaid installment amounts due in this 30-day window. Explicitly paid, clearing, and prepaid amounts are excluded." />
        <Metric label="Dated cash-flow subtotal" amount={dollars(report.forecastDatedCashFlowCents)} note="Dated expected rental collections less dated loan schedules. It excludes recurring costs without payment dates and undated collections." />
        <Metric label="Undated expected collections" amount={dollars(report.forecastUndatedCollectionsCents)} note="Known remaining amounts with no supported collection date, including management-confirmed balances. Not posted A/R." />
        <Metric label="Confirmed management balances still due" amount={dollars(report.forecastManagementBalanceRemainingCents)} note="Open management-confirmed balance snapshots after linked confirmed receipts. Kept separate from contract rental A/R and posted cash." />
        <Metric label="Outstanding insurance reimbursements" amount={dollars(report.forecastOutstandingInsuranceReimbursementsCents)} note="Explicit expected reimbursement balances less posted receipts. Renter-direct records without a business reimbursement are excluded. Payer conflicts are flagged separately. These amounts are not cash received." />
        <Metric label="Overdue rental collections" amount={dollars(report.forecastOverdueRentalCollectionsCents)} note="Unpaid installments dated before this forecast window. Included in undated collections because no new expected receipt date is recorded." />
        <Metric label="Confirmed receipts awaiting bank reconciliation" amount={dollars(report.forecastConfirmedReceiptsAwaitingBankCents)} note="Confirmed receipt records are separate from future collections and bank-reconciled cash." />
        <Metric label="Gross insurance premium estimate" amount={dollars(report.forecastInsuranceGrossCents)} note="Recorded costs and planning assumptions. Scheduled installments are not proof of payment." />
        <Metric label="Renter-covered insurance" amount={dollars(report.forecastInsuranceRenterCoveredCents)} note="Contractual/direct coverage. Outstanding reimbursements are not cash received." />
        <Metric label="Net business insurance estimate" amount={dollars(report.forecastInsuranceNetCents)} note="Gross premium less renter-covered insurance." />
        <Metric label="PD Protect scheduled installments" amount={dollars(report.forecastInsuranceScheduledCashCents)} note="Scheduled financing cash, not a paid transaction. Kept separate from premium and interest recognition." />
        <Metric label="PD Protect financing-interest estimate" amount={dollars(report.forecastInsuranceFinancingCents)} note="Allocated from disclosed credit cost. The $25.21 contractual installment discrepancy remains unresolved." />
        <Metric label="Recurring operating cost estimate" amount={dollars(Math.max(0, report.forecastExpenseCents - report.forecastInsuranceNetCents))} note="Prorated to the same rolling 30-day period. Payment dates are not recorded." />
        <Metric label="Estimated vehicle-loan interest" amount={dollars(report.forecastInterestCents)} note={report.forecastInterestUnavailableVehicleCount ? `Partial calculation. ${report.forecastInterestUnavailableVehicleCount} vehicle loan schedule(s) lack sufficient terms.` : `${report.forecastInterestUncertainVehicleCount} balances are modeled from an unverified dated balance or original principal. No missing scheduled payment is treated as actual.`} />
        <Metric label="Forecast operating profit before interest" amount={dollars(report.forecastOperatingProfitCents)} />
        <Metric label="Forecast profit after estimated interest" amount={dollarsOrUnavailable(report.forecastProfitAfterInterestCents, "Unavailable")} note={report.forecastInterestUnavailableVehicleCount ? "Only a supported subtotal is available. The missing vehicle interest is identified above." : "Provisional contract-schedule estimate. Balances are not lender-confirmed and recorded schedules are not payment evidence."} />
        <Metric label="Undated obligations" amount={dollars(report.forecastUndatedObligationsCents)} note="Recurring cost, owner insurance and loan obligations without a supported payment date. Not included in the dated subtotal." />
        <Metric label="Conditional cash movement" amount={dollars(report.forecastConditionalCashMovementCents)} note="Hypothetical if all undated expected collections arrive and all undated obligations are paid in this window. It is not a dated or posted cash result." />
        <Metric label="Normalized monthly operating contribution" amount={dollars(report.forecastNormalizedMonthlyCashSurplusCents)} note="Confirmed booked service value less full-month recurring costs, owner insurance cash basis and one scheduled installment per active vehicle loan. Service value is not cash collection, so this is an operating planning estimate." />
      </div>
      <details className="forecast-breakdown"><summary>Vehicle loan estimate details</summary><div className="table-wrap"><table><thead><tr><th>Vehicle</th><th>Estimated balance at forecast date</th><th>Source and assumption</th><th>Estimated interest</th><th>Estimated principal</th><th>Projected ending balance</th><th>Confidence</th></tr></thead><tbody>{report.forecastLoanBalanceEstimates.map((row:any)=>{const vehicle=context.cars.find((car:any)=>car.identification===row.vehicle_identification);return <tr key={row.vehicle_identification}><td>{vehicle?.name||vehicle?.make_model||`Vehicle #${row.vehicle_identification}`}</td><td>{row.starting_balance_cents==null?"Unavailable":dollars(row.starting_balance_cents)}<small>As of {row.balance_effective_date}</small></td><td>{row.balance_source} · {row.schedule_assumption_note}</td><td>{row.estimated_interest_cents==null?"Unavailable":dollars(row.estimated_interest_cents)}</td><td>{dollars(row.estimated_principal_cents)}</td><td>{row.projected_ending_balance_cents==null?"Unavailable":dollars(row.projected_ending_balance_cents)}</td><td>{row.balance_uncertain?"Provisional · balance not lender-confirmed":"Provisional · recorded balance source"}</td></tr>;})}</tbody></table></div><p className="cell-sub">Scheduled principal and interest are contractual estimates, not verified repayments. Any past scheduled installments projected as paid remain estimates. Only posted lender transactions count as actual payments.</p></details>
      <details className="forecast-breakdown"><summary>Vehicle profitability and cash forecast</summary><div className="table-wrap"><table><thead><tr><th>Vehicle</th><th>Confirmed booked revenue</th><th>Unconfirmed value</th><th>Dated collections</th><th>Undated collections</th><th>Operating costs</th><th>Gross insurance</th><th>Renter-covered</th><th>Net insurance</th><th>Loan installments</th><th>Estimated interest</th><th>Operating profit</th><th>After-interest profit</th><th>Depreciation estimate</th><th>Economic profit</th><th>Dated cash movement</th></tr></thead><tbody>{perVehicleForecasts.map(({car,report:vehicleReport}:any)=>{const depreciation=vehicleReport.forecastDepreciationByVehicle?.find((row:any)=>row.vehicle_identification===car.identification)?.cents;return <tr key={car.identification}><td>{car.name||car.make_model||`Vehicle #${car.identification}`}</td><td>{dollars(vehicleReport.forecastRevenueCents)}</td><td>{dollars(vehicleReport.forecastUnconfirmedRevenueCents)}</td><td>{dollars(vehicleReport.forecastDatedRentalCollectionsCents)}</td><td>{dollars(vehicleReport.forecastUndatedCollectionsCents)}</td><td>{dollars(Math.max(0,vehicleReport.forecastExpenseCents-vehicleReport.forecastInsuranceNetCents))}</td><td>{dollars(vehicleReport.forecastInsuranceGrossCents)}</td><td>{dollars(vehicleReport.forecastInsuranceRenterCoveredCents)}</td><td>{dollars(vehicleReport.forecastInsuranceNetCents)}</td><td>{dollars(vehicleReport.forecastLoanPaymentCents)}</td><td>{vehicleReport.forecastInterestUnavailableVehicleCount?"Unavailable":dollars(vehicleReport.forecastInterestCents)}</td><td>{dollars(vehicleReport.forecastOperatingProfitCents)}</td><td>{dollarsOrUnavailable(vehicleReport.forecastProfitAfterInterestCents,"Unavailable")}</td><td>{depreciation==null?"Unavailable":dollars(depreciation)}</td><td>{dollarsOrUnavailable(vehicleReport.forecastEconomicProfitCents,"Unavailable")}</td><td>{dollars(vehicleReport.forecastDatedCashFlowCents)}</td></tr>;})}</tbody></table></div><p className="cell-sub">Vehicle collection amounts follow rental assignment shares. Unconfirmed booking value is conditional and excluded from forecast profit. Missing mileage or financing terms keep affected economic or after-interest results unavailable.</p></details>
      <div className="filterbar management-cash-estimate" aria-label="Optional management cash estimate">
        <strong>Management cash estimate · next 30 days</strong>
        <label>Expected total cash receipts <input aria-label="Management estimate of total cash receipts" type="number" min="0" step="0.01" value={managementCash.receipts} onChange={(event) => setCashEstimates((current) => ({ ...current, [estimateKey]: { ...managementCash, receipts: event.target.value } }))} /></label>
        <label>Expected total cash payments <input aria-label="Management estimate of total cash payments" type="number" min="0" step="0.01" value={managementCash.payments} onChange={(event) => setCashEstimates((current) => ({ ...current, [estimateKey]: { ...managementCash, payments: event.target.value } }))} /></label>
        {hasManagementCashEstimate && <Metric label="Management net cash estimate" amount={signedDollars(managementReceiptsCents - managementPaymentsCents)} note="Owner-entered planning estimate. Separate from posted cash and not an accounting record." />}
        <small>Enter the expected cash total from your management plan. Stored in this browser only and excluded from backups and accounting.</small>
      </div>
      <small>Forecasts are estimates. Recurring expenses are forecasting inputs, not new expense or payment transactions. Future rental service is kept separate from expected cash receipts.</small>
    </section>
  </div>;
}
