import { Metric, Empty, Modal } from "../Ui";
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
import type { AccountingEntity } from "../../model";
import { ExpensePaymentPanel } from "./ExpensePaymentPanel";
import { orderExpenses, type ExpenseSortMode } from "../../expenseOrdering";
import { archiveExpenseBatch } from "../../expenseBulkArchive";
import { appendExpenseNoteBatch } from "../../expenseBulkNotes";
import { buildMonthlyVehicleCommitments, unallocatedMonthlyCommitmentRows } from "../../expenseCommitments";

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

export function ExpensesPage({ context }: { context: PageContext }) {
  const [paymentExpenseId, setPaymentExpenseId] = useState<number | null>(null);
  const [sortMode, setSortMode] = useState<ExpenseSortMode>("date-newest");
  const [archivedExpenses, setArchivedExpenses] = useState<{ identification: number; vehicle_identification: number | null; rental_identification: number | null; date: string; category: string; description: string; amount: number; deleted_at: string }[]>([]);
  const [archivedExpensesLoaded, setArchivedExpensesLoaded] = useState(false);
  const [archivedExpensesError, setArchivedExpensesError] = useState("");
  const [restoringExpenseId, setRestoringExpenseId] = useState<number | null>(null);
  const [selectedExpenseIds, setSelectedExpenseIds] = useState<Set<number>>(() => new Set());
  const [archivingExpenses, setArchivingExpenses] = useState(false);
  const [bulkArchiveSummary, setBulkArchiveSummary] = useState("");
  const [bulkArchiveError, setBulkArchiveError] = useState("");
  const [bulkArchiveRefreshError, setBulkArchiveRefreshError] = useState("");
  const [bulkNoteOpen, setBulkNoteOpen] = useState(false);
  const [bulkNoteDraft, setBulkNoteDraft] = useState("");
  const [appendingExpenseNotes, setAppendingExpenseNotes] = useState(false);
  const [bulkNoteSummary, setBulkNoteSummary] = useState("");
  const [bulkNoteError, setBulkNoteError] = useState("");
  const [bulkNoteRefreshError, setBulkNoteRefreshError] = useState("");
  const [archivedExpensesOpen, setArchivedExpensesOpen] = useState(false);
  const {
    month,
    monthRentals,
    chartData,
    setCalculationDetails,
    setMonth,
    cars,
    rentals,
    expenses,
    entities,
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
    rentalRevenueForSelectedPeriod,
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
    insuranceBreakdownForMonth,
    insurancePremiums,
    insuranceConfigured,
    totalVehicleKilometres,
    depreciationDescription,
  } = context;
  const paymentRowsByExpenseId = new Map<number, any[]>();
  const cashTransactions = context.dashboardCashData?.transactions || [];
  for (const transaction of cashTransactions) {
    if (transaction.source_type !== "expense") continue;
    const id = Number(transaction.source_id);
    paymentRowsByExpenseId.set(id, [...(paymentRowsByExpenseId.get(id) || []), transaction]);
  }
  const paymentStatusForExpense = (identification: number) => {
    const rows = paymentRowsByExpenseId.get(identification) || [];
    if (!rows.length) return "No payment record · status unknown";
    const postedCents = rows.filter((row) => row.status === "posted").reduce((sum, row) => sum + Number(row.amount_cents || 0), 0);
    if (postedCents > 0) return `Posted payments ${money(postedCents / 100)}`;
    if (rows.some((row) => row.status === "pending")) return "Payment pending";
    return "No posted payment · status unknown";
  };
  const visibleExpenseIds = new Set(visibleExpenses.map((expense) => expense.identification));
  const postedBusinessPaymentCents = cashTransactions.filter((transaction: any) =>
    transaction.source_type === "expense" && transaction.status === "posted" && transaction.funding_source === "business_account" && visibleExpenseIds.has(Number(transaction.source_id)),
  ).reduce((sum: number, transaction: any) => sum + Number(transaction.amount_cents || 0), 0);
  const loadArchivedExpenses = async () => {
    setArchivedExpensesError("");
    setArchivedExpensesLoaded(false);
    try {
      setArchivedExpenses(await api<typeof archivedExpenses>("/expenses/recently-deleted"));
      setArchivedExpensesLoaded(true);
    } catch (error: any) { setArchivedExpensesError(error.message || "Could not load archived expenses."); }
  };
  const restoreArchivedExpense = async (expense: typeof archivedExpenses[number]) => {
    if (!window.confirm(`Restore expense #${expense.identification}? Previous payments will remain void and accounting will need review.`)) return;
    setRestoringExpenseId(expense.identification);
    setArchivedExpensesError("");
    try {
      await api(`/expenses/${expense.identification}/restore`, { method: "POST" });
      await refresh();
      await loadArchivedExpenses();
    } catch (error: any) { setArchivedExpensesError(error.message || "Could not restore this expense."); }
    finally { setRestoringExpenseId(null); }
  };
  const orderedExpenses = orderExpenses(visibleExpenses, sortMode);
  const commitmentsMonth = month === "all" ? today().slice(0, 7) : month;
  const monthlyCommitments = buildMonthlyVehicleCommitments({
    cars,
    expenses,
    insurancePremiums,
    month: commitmentsMonth,
    vehicleFilter: carFilter,
    insuranceFor: insuranceBreakdownForMonth,
    loanFor: loanBreakdownForMonth,
    expenseAppliesToMonth,
    isManualFinanceEntry,
  });
  const unallocatedCommitments = carFilter === "all"
    ? unallocatedMonthlyCommitmentRows(expenses, commitmentsMonth, expenseAppliesToMonth)
    : [];
  const grossCommitmentTotal = monthlyCommitments.reduce((sum, row) => sum + row.grossScheduledCommitment, 0)
    + unallocatedCommitments.reduce((sum, row) => sum + row.amount, 0);
  const ownerCommitmentTotal = monthlyCommitments.reduce((sum, row) => sum + row.totalScheduledOwnerCommitment, 0)
    + unallocatedCommitments.reduce((sum, row) => sum + row.amount, 0);
  const selectedVisibleExpenses = orderedExpenses.filter((expense) => selectedExpenseIds.has(expense.identification));
  const allVisibleExpensesSelected = orderedExpenses.length > 0 && selectedVisibleExpenses.length === orderedExpenses.length;
  const runExpenseArchive = async (expenseIds: number[]) => {
    setArchivingExpenses(true);
    setBulkArchiveSummary("");
    setBulkArchiveError("");
    setBulkArchiveRefreshError("");
    try {
      const result = await archiveExpenseBatch(expenseIds, (identification) =>
        api(`/expenses/${identification}`, { method: "DELETE" }),
      );
      const archivedIds = new Set(result.archived);
      setSelectedExpenseIds((current) => new Set([...current].filter((identification) => !archivedIds.has(identification))));
      setBulkArchiveSummary(`${result.archived.length} expense${result.archived.length === 1 ? "" : "s"} archived.${result.failed.length ? ` ${result.failed.length} could not be archived.` : ""}`);
      setBulkArchiveError(result.failed.map((failure) => `Expense #${failure.identification}: ${failure.error}`).join(" "));
      if (result.archived.length > 0) {
        try {
          await refresh();
          if (archivedExpensesOpen) await loadArchivedExpenses();
        } catch (error: any) {
          setBulkArchiveRefreshError(error.message || "Archived expenses, but the ledger could not refresh.");
        }
      }
    } finally {
      setArchivingExpenses(false);
    }
  };
  const archiveSelectedExpenses = async () => {
    const selected = selectedVisibleExpenses;
    if (selected.length === 0) return;
    const identifiers = selected.map((expense) => `#${expense.identification}`).join(", ");
    if (!window.confirm(`Archive ${selected.length} selected expense${selected.length === 1 ? "" : "s"}: ${identifiers}? This reverses active accounting journal entries and voids posted expense payments while preserving their history. Restoring an expense reopens it for accounting review.`)) return;
    await runExpenseArchive(selected.map((expense) => expense.identification));
  };
  const archiveSingleExpense = async (expense: Expense) => {
    if (!window.confirm(`Archive expense #${expense.identification}? This reverses active accounting journal entries and voids posted expense payments while preserving their history. Restoring it reopens the expense for accounting review.`)) return;
    await runExpenseArchive([expense.identification]);
  };
  const appendNotesToSelectedExpenses = async () => {
    const identifiers = selectedVisibleExpenses.map((expense) => expense.identification);
    if (!identifiers.length || appendingExpenseNotes) return;
    setAppendingExpenseNotes(true);
    setBulkNoteSummary("");
    setBulkNoteError("");
    setBulkNoteRefreshError("");
    try {
      const result = await appendExpenseNoteBatch(identifiers, bulkNoteDraft, async (identification, note) => {
        try {
          await api(`/expenses/${identification}/notes`, { method: "PATCH", body: JSON.stringify({ note }) });
        } catch (error: any) {
          if (String(error.message || "").toLowerCase().includes("manager")) throw new Error("Manager access required to add expense notes.");
          throw error;
        }
      });
      const appendedIds = new Set(result.appended);
      setSelectedExpenseIds((current) => new Set([...current].filter((identification) => !appendedIds.has(identification))));
      setBulkNoteSummary(`${result.appended.length} expense note${result.appended.length === 1 ? "" : "s"} appended.${result.failed.length ? ` ${result.failed.length} failed; those expenses remain selected.` : ""}`);
      setBulkNoteError(result.failed.map((failure) => `Expense #${failure.identification}: ${failure.error}`).join(" "));
      if (result.appended.length > 0) {
        try {
          await refresh();
        } catch (error: any) {
          setBulkNoteRefreshError(error.message || "Notes were appended, but the ledger could not refresh.");
        }
      }
      if (result.failed.length === 0) {
        setBulkNoteOpen(false);
        setBulkNoteDraft("");
      }
    } finally {
      setAppendingExpenseNotes(false);
    }
  };
  return (
    <>
      <div className="toolbar">
        <div>
          <h2>Expense ledger</h2>
          <p>Expense records describe costs; payment records establish cash outflow. A missing payment record leaves payment status unknown.</p>
        </div>
        <button className="secondary" onClick={() => openNew("expense")}>
          <Plus size={16} /> Add expense
        </button>
      </div>
      <div className="filterbar">
        <div className="searchbox">
          <span>⌕</span>
          <input
            aria-label="Search expenses"
            value={search}
            onChange={(e) => { setSelectedExpenseIds(new Set()); setSearch(e.target.value); }}
            placeholder="Search expenses, categories, vehicles…"
          />
        </div>
        <select aria-label="Filter expenses by month" value={month} onChange={(e) => { setSelectedExpenseIds(new Set()); setMonth(e.target.value); }}>
          <option value="all">All dates</option>
          <option value={today().slice(0, 7)}>This month</option>
          {Array.from(new Set(expenses.map((e) => monthKey(e.date))))
            .sort()
            .reverse()
            .map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
        </select>
        <select
          aria-label="Filter expenses by vehicle"
          value={carFilter}
          onChange={(e) => { setSelectedExpenseIds(new Set()); setCarFilter(e.target.value); }}
        >
          <option value="all">All vehicles</option>
          {cars.map((c) => (
            <option key={c.identification} value={c.identification}>
              {c.name}
            </option>
          ))}
        </select>
        <select aria-label="Sort expenses" value={sortMode} onChange={(event) => setSortMode(event.target.value as ExpenseSortMode)}>
          <option value="date-newest">Newest first</option>
          <option value="date-oldest">Oldest first</option>
          <option value="amount-high">Highest amount</option>
          <option value="amount-low">Lowest amount</option>
        </select>
        <button className="secondary" onClick={exportCsv}>
          <ArrowDownToLine size={15} /> Export CSV
        </button>
      </div>
      <div className="expense-bulk-tools" role="group" aria-label="Bulk expense actions">
        <button type="button" className="secondary compact-button" disabled={orderedExpenses.length === 0 || archivingExpenses} onClick={() => setSelectedExpenseIds(allVisibleExpensesSelected ? new Set() : new Set(orderedExpenses.map((expense) => expense.identification)))}>
          {allVisibleExpensesSelected ? "Clear visible selection" : "Select all visible"}
        </button>
        <span aria-live="polite">{selectedVisibleExpenses.length} of {orderedExpenses.length} visible expenses selected</span>
        <button type="button" className="secondary compact-button" disabled={selectedVisibleExpenses.length === 0 || archivingExpenses} onClick={() => void archiveSelectedExpenses()}>
          <Trash2 size={14} />{archivingExpenses ? "Archiving…" : `Archive selected (${selectedVisibleExpenses.length})`}
        </button>
        <button type="button" className="secondary compact-button" disabled={selectedVisibleExpenses.length === 0 || archivingExpenses || appendingExpenseNotes} onClick={() => { setBulkNoteDraft(""); setBulkNoteSummary(""); setBulkNoteError(""); setBulkNoteRefreshError(""); setBulkNoteOpen(true); }}>
          Append note ({selectedVisibleExpenses.length})
        </button>
      </div>
      {bulkArchiveSummary && <p className="expense-bulk-status" role="status">{bulkArchiveSummary}</p>}
      {bulkArchiveError && <p className="error-banner expense-bulk-error" role="alert">{bulkArchiveError}</p>}
      {bulkArchiveRefreshError && <p className="error-banner expense-bulk-error" role="alert">{bulkArchiveRefreshError}</p>}
      {bulkNoteSummary && <p className="expense-bulk-status" role="status">{bulkNoteSummary}</p>}
      {bulkNoteError && <p className="error-banner expense-bulk-error" role="alert">{bulkNoteError}</p>}
      {bulkNoteRefreshError && <p className="error-banner expense-bulk-error" role="alert">{bulkNoteRefreshError}</p>}
      <div className="expense-totals">
        <div>
          <span>Visible transactions</span>
          <strong>{visibleExpenses.length}</strong>
        </div>
        <div>
          <span>Recorded expense amount</span>
          <strong>
            {money(visibleExpenses.reduce((s, e) => s + (e.category === "Reimbursement — insurance received" ? -1 : 1) * Math.abs(num(e.amount)), 0))}
          </strong>
        </div>
        <div>
          <span>Posted business-account payments for visible records</span>
          <strong>{money(postedBusinessPaymentCents / 100)}</strong>
        </div>
        <div>
          <span>Recorded insurance reimbursement amounts</span>
          <strong>
            {money(
              visibleExpenses
                .filter((e) => e.category === "Reimbursement — insurance received")
                .reduce((s, e) => s + Math.abs(num(e.amount)), 0),
            )}
          </strong>
        </div>
      </div>
      <section className="panel expense-commitments-panel" aria-labelledby="expense-commitments-heading">
        <div className="expense-commitments-heading">
          <div>
            <h3 id="expense-commitments-heading">Full monthly vehicle costs</h3>
            <p>{commitmentsMonth} plan. The full cost includes all insurance, even when a renter pays the insurer directly. The smaller owner-share amount subtracts renter-covered insurance. These are estimates, and only posted payment records show money paid.</p>
          </div>
          <div className="expense-commitments-totals">
            <strong>{money(grossCommitmentTotal)} / month full fleet cost</strong>
            <small>{money(ownerCommitmentTotal)} / month owner share after renter coverage</small>
          </div>
        </div>
        <p className="cell-sub">Full vehicle cost includes insurance assigned to renters. Owner share subtracts that coverage, including amounts still owed. Neither total proves money was paid. Posted payments are shown separately in the ledger.</p>
        {monthlyCommitments.map((row) => {
          const vehicle = cars.find((candidate) => candidate.identification === row.vehicleIdentification);
          const confirmedBookedRentalValue = monthRentals
            .filter((rental) => rental.vehicle_identification === row.vehicleIdentification && rental.accounting_review_status === "confirmed")
            .reduce((sum, rental) => sum + Number(rentalRevenueForSelectedPeriod(rental)), 0);
          return <details className="expense-commitment-vehicle" key={row.vehicleIdentification}>
            <summary>
              <span>{row.vehicleName}</span>
              <strong>{money(row.grossScheduledCommitment)} / month full cost including insurance</strong>
              <small>{money(row.totalScheduledOwnerCommitment)} owner share after renter coverage · {money(row.renterCoveredInsurance)} renter-covered insurance</small>
            </summary>
            <div className="expense-commitment-breakdown">
              <dl>
                <div><dt>Scheduled loan installment{row.loanSplitMonth ? ` · due ${row.loanSplitMonth}` : " · vehicle loan settings"}</dt><dd>{money(row.loanPayment)}</dd></div>
                <div><dt>Loan principal estimate{row.loanSplitMonth ? ` · ${row.loanSplitMonth}` : ""}</dt><dd>{row.loanSplitMonth ? money(row.loanPrincipal) : row.loanPayment > 0 ? "Unavailable" : money(0)}</dd></div>
                <div><dt>Loan interest estimate{row.loanSplitMonth ? ` · ${row.loanSplitMonth}` : ""}</dt><dd>{row.loanSplitMonth ? money(row.loanInterest) : row.loanPayment > 0 ? "Unavailable" : money(0)}</dd></div>
                <div><dt>Regular insurance premium · policy or planning amount</dt><dd>{money(row.regularInsuranceGross)}</dd></div>
                {row.regularPolicyFees > 0 && <div><dt>Policy fees · monthly equivalent</dt><dd>{money(row.regularPolicyFees)}</dd></div>}
                <div><dt>PD Protect premium cost</dt><dd>{money(row.pdProtectPremium)}</dd></div>
                <div><dt>Gross insurance, including allocated policy fees</dt><dd>{money(row.insuranceGross)}</dd></div>
                <div><dt>Insurance covered by renter or contract</dt><dd>{money(row.renterCoveredInsurance)}</dd></div>
                <div><dt>Net owner insurance cost</dt><dd>{money(row.netOwnerInsurance)}</dd></div>
                {row.pdProtectScheduledCash > 0 && <div><dt>PD Protect scheduled installment, included in planning total</dt><dd>{money(row.pdProtectScheduledCash)}</dd></div>}
                {row.pdProtectFinancingInterest > 0 && <div><dt>PD Protect interest estimate, included in installment</dt><dd>{money(row.pdProtectFinancingInterest)}</dd></div>}
                {row.regularPolicyFeeEquivalent > 0 && <div><dt>Normalized full-month policy-fee equivalent</dt><dd>{money(row.regularPolicyFeeEquivalent)}</dd></div>}
                <div><dt>Owner insurance included in monthly total</dt><dd>{money(row.insuranceCashPlanning)}</dd></div>
                <div><dt>Other recurring vehicle expenses</dt><dd>{money(row.recurringExpenses.reduce((sum, expense) => sum + expense.amount, 0))}</dd></div>
                <div><dt>Confirmed booked rental value · service revenue, not cash</dt><dd>{money(confirmedBookedRentalValue)}</dd></div>
                <div><dt>Planning surplus after net owner plan</dt><dd>{money(confirmedBookedRentalValue - row.totalScheduledOwnerCommitment)}</dd></div>
              </dl>
              <div className="expense-commitment-source-list">
                <strong>Source records in this plan</strong>
                {insurancePremiums.filter((premium: any) => Number(premium.vehicle_identification) === row.vehicleIdentification
                  && premium.effective_start <= `${row.insuranceReferenceMonth}-31`
                  && (!premium.effective_end || premium.effective_end >= `${row.insuranceReferenceMonth}-01`))
                  .map((premium: any) => {
                    const financedPdProtect = premium.coverage_type === "pd_protect" && Number(premium.financing_term_months) > 0;
                    const pdProtectMonthlyPolicyCost = financedPdProtect && premium.total_policy_cost_cents != null
                      ? Number(premium.total_policy_cost_cents) / 100 / Number(premium.financing_term_months)
                      : Math.abs(Number(premium.actual_monthly_premium_cents || 0)) / 100;
                    const pdProtectMonthlyInterest = financedPdProtect && premium.total_cost_of_credit_cents != null
                      ? Number(premium.total_cost_of_credit_cents) / 100 / Number(premium.financing_term_months)
                      : null;
                    const installmentTotal = Number(premium.monthly_installment_cents || 0) / 100 * Number(premium.financing_term_months || 0);
                    const scheduledDifference = premium.total_scheduled_payments_cents == null
                      ? 0
                      : installmentTotal - Number(premium.total_scheduled_payments_cents) / 100;
                    return <p key={`policy-${premium.identification}`}>
                      {premium.coverage_type === "pd_protect" ? "PD Protect policy" : "Regular insurance policy"} #{premium.identification} · {premium.effective_start}{premium.effective_end ? ` to ${premium.effective_end}` : " onward"} · {money(pdProtectMonthlyPolicyCost)} monthly policy-cost equivalent
                      <small>Policy schedule only · this row is not evidence of a payment.</small>
                      {financedPdProtect && premium.monthly_installment_cents != null && <small>Disclosed installment {money(Number(premium.monthly_installment_cents) / 100)} per month{pdProtectMonthlyInterest == null ? "" : ` · allocated disclosed financing interest ${money(pdProtectMonthlyInterest)} per month`}.</small>}
                      {financedPdProtect && Math.abs(scheduledDifference) >= 0.01 && <small>Installment total differs from disclosed scheduled payments by {money(Math.abs(scheduledDifference))} over the term. Reconcile against the lender schedule.</small>}
                    </p>;
                  })}
                {row.loanPayment > 0 && <p>Vehicle #{row.vehicleIdentification} loan settings · {money(row.loanPayment)} monthly installment
                  <small>Scheduled amount only · this row is not evidence of a payment.</small>
                </p>}
                {insurancePremiums.filter((premium: any) => Number(premium.vehicle_identification) === row.vehicleIdentification
                  && premium.effective_start <= `${row.insuranceReferenceMonth}-31`
                  && (!premium.effective_end || premium.effective_end >= `${row.insuranceReferenceMonth}-01`)).length === 0
                  && <p>No effective-dated policy record covers this month. The insurance line items above use recorded expenses or planning assumptions.</p>}
              </div>
              {row.insuranceReferenceMonth !== commitmentsMonth && <p className="cell-sub">Insurance and recurring expenses use {row.insuranceReferenceMonth} as the next full-month reference for this vehicle.</p>}
              {row.recurringExpenses.length > 0 && <ul className="expense-commitment-sources">
                {row.recurringExpenses.map((item) => {
                  const sourceExpense = expenses.find((expense) => expense.identification === item.identification);
                  return <li key={item.identification}>
                    <span>{item.label} · record #{item.identification}
                      <small>{item.scheduledStartDate ? `Recorded recurrence start ${item.scheduledStartDate} · not proof of a paid renewal` : "Recurring expense · next renewal date not recorded"}{item.endDate ? ` · ends ${item.endDate}` : ""} · {paymentStatusForExpense(item.identification)}</small>
                      {item.possibleDuplicateSourceIds.length > 0 && <small className="accounting-warning">Possible duplicate source records {item.possibleDuplicateSourceIds.map((id) => `#${id}`).join(", ")}. Both remain visible until reviewed.</small>}
                    </span>
                    <strong>{money(item.amount)} / month</strong>
                    {sourceExpense && <button type="button" className="secondary compact-button" onClick={() => openEdit("expense", sourceExpense)}>Edit source</button>}
                  </li>;
                })}
              </ul>}
              {row.provisionalInsurance && <p className="accounting-warning" role="status">Some insurance values are planning assumptions or provisional. They are not verified payment amounts.</p>}
              {row.insuranceReviewNotes.map((note) => <p className="cell-sub" key={note}>{note}</p>)}
              {vehicle && <button type="button" className="secondary compact-button" onClick={() => { setTab("Cars"); openEdit("car", vehicle); }}>Review vehicle financing and insurance sources</button>}
            </div>
          </details>;
        })}
        {unallocatedCommitments.map((item) => {
          const sourceExpense = expenses.find((expense) => expense.identification === item.identification);
          return <div className="expense-commitment-unallocated" key={item.identification}>
            <span>Unallocated · {item.label} · record #{item.identification}</span>
            <strong>{money(item.amount)} / month</strong>
            {sourceExpense && <button type="button" className="secondary compact-button" onClick={() => openEdit("expense", sourceExpense)}>Edit source</button>}
          </div>;
        })}
      </section>
      <div className="panel table-panel expense-table-panel">
        <p className="expense-table-hint">On smaller screens, swipe horizontally to see every column.</p>
        <div className="expense-table-scroll" role="region" aria-label="Expense records table" tabIndex={0}>
        <table className="expense-record-table">
          <thead>
            <tr>
              <th scope="col">Select</th>
              <th>Date</th>
              <th>Expense</th>
              <th>Vehicle / rental</th>
              <th>Treatment</th>
              <th>Payment record</th>
              <th>Receipt</th>
              <th>Amount</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {orderedExpenses.map((e) => (
              <tr key={e.identification}>
                <td className="expense-select-cell"><input type="checkbox" aria-label={`Select expense #${e.identification}`} checked={selectedExpenseIds.has(e.identification)} disabled={archivingExpenses} onChange={(event) => setSelectedExpenseIds((current) => { const next = new Set(current); if (event.target.checked) next.add(e.identification); else next.delete(e.identification); return next; })} /></td>
                <td>{e.date}</td>
                <td>
                  <strong>{e.description || e.category}</strong>
                  <span className="cell-sub">{e.category}</span>
                </td>
                <td>
                  {carName(e.vehicle_identification)}
                  {e.rental_identification && (
                    <span className="cell-sub">
                      Rental #{e.rental_identification}
                    </span>
                  )}
                </td>
                <td>
                  <span
                    className={`tag ${e.category === "Reimbursement — insurance received" ? "tag-green" : isManualFinanceEntry(e) || e.treatment === "loan_principal" ? "tag-orange" : "tag-blue"}`}
                  >
                    {e.category === "Reimbursement — insurance received"
                      ? "Insurance received"
                      : isManualFinanceEntry(e)
                      ? "Financing entry · split unverified"
                      : e.treatment === "loan_principal"
                      ? "Loan principal"
                      : e.treatment === "capital"
                        ? "Capital asset"
                        : "Operating cost"}
                  </span>
                </td>
                <td>{paymentStatusForExpense(e.identification)}</td>
                <td>
                  {e.receipt_path ? (
                    <a
                      className="receipt-link"
                      href={`${API}/receipt/${encodeURIComponent(e.receipt_path.split("/").pop() || "")}`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      <FileText size={15} /> View
                    </a>
                  ) : (
                    <span className="cell-sub">—</span>
                  )}
                </td>
                <td className="amount-cell">
                  {e.category === "Reimbursement — insurance received" ? "+" : ""}
                  {money(Math.abs(num(e.amount)))}
                </td>
                <td>
                  <div className="row-actions">
                    <button
                      className="icon-button"
                      onClick={() => openEdit("expense", e)}
                    >
                      <Settings2 size={16} />
                    </button>
                      <button className="secondary compact-button" onClick={() => setPaymentExpenseId(e.identification)}>Payments</button>
                    <button
                      type="button"
                      className="icon-button danger"
                      aria-label={`Archive expense #${e.identification}`}
                      disabled={archivingExpenses}
                      onClick={() => void archiveSingleExpense(e)}
                    >
                      <Trash2 size={16} />
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
        {visibleExpenses.length === 0 && (
          <div className="empty-inline">
            No expense transactions are recorded for {carFilter === "all" ? "any vehicle" : carName(Number(carFilter))} in {month === "all" ? "all dates" : month === today().slice(0, 7) ? "this month" : month}.
            {month !== "all" && " Choose All dates to see older records."} Current monthly costs by vehicle are listed above.
          </div>
        )}
      </div>
      <details className="panel secondary-workflows" onToggle={(event) => { const open = event.currentTarget.open; setArchivedExpensesOpen(open); if (open) void loadArchivedExpenses(); }}>
        <summary>Recently deleted expenses</summary>
        <div className="secondary-workflows-content">
          <p>Restore an archived expense to return it to the ledger for review. Its previous payment history stays preserved.</p>
          {archivedExpensesError && <p className="error-banner" role="alert">{archivedExpensesError}</p>}
          {!archivedExpensesLoaded && !archivedExpensesError && <p className="cell-sub">Loading archived expenses…</p>}
          {archivedExpensesLoaded && archivedExpenses.length === 0 && <p className="empty-inline">No archived expenses.</p>}
          {archivedExpensesLoaded && archivedExpenses.length > 0 && <div className="table-panel"><table><thead><tr><th>Expense</th><th>Date</th><th>Amount</th><th>Archived</th><th>Action</th></tr></thead><tbody>
            {archivedExpenses.map((expense) => <tr key={expense.identification}><td>{expense.description || expense.category}<span className="cell-sub">#{expense.identification} · {expense.category}</span></td><td>{expense.date}</td><td>{money(Math.abs(num(expense.amount)))}</td><td>{expense.deleted_at}</td><td><button type="button" className="secondary compact-button" disabled={restoringExpenseId !== null} onClick={() => void restoreArchivedExpense(expense)}>{restoringExpenseId === expense.identification ? "Restoring…" : "Restore expense"}</button></td></tr>)}
          </tbody></table></div>}
        </div>
      </details>
      {paymentExpenseId !== null && <Modal title={`Expense payments · #${paymentExpenseId}`} onClose={() => setPaymentExpenseId(null)}>
        <ExpensePaymentPanel expenseId={paymentExpenseId} entities={entities as AccountingEntity[]} onChanged={refresh} />
      </Modal>}
      {bulkNoteOpen && <Modal title="Append note to selected expenses" onClose={() => { if (!appendingExpenseNotes) setBulkNoteOpen(false); }}>
        <p>Append this note to {selectedVisibleExpenses.length} selected expense{selectedVisibleExpenses.length === 1 ? "" : "s"}. Existing notes will be kept. This action does not change amounts, dates, payments, or accounting entries.</p>
        <label className="field"><span>Note to append</span><textarea value={bulkNoteDraft} maxLength={500} rows={4} onChange={(event) => setBulkNoteDraft(event.target.value)} placeholder="For example: Receipt verified on Dec 18" /></label>
        <p className="cell-sub">{bulkNoteDraft.length}/500 characters · Manager access required</p>
        {bulkNoteSummary && <p role="status">{bulkNoteSummary}</p>}
        {bulkNoteError && <p className="error-banner" role="alert">{bulkNoteError}</p>}
        {bulkNoteRefreshError && <p className="error-banner" role="alert">{bulkNoteRefreshError}</p>}
        <div className="modal-actions"><button type="button" className="secondary" disabled={appendingExpenseNotes} onClick={() => setBulkNoteOpen(false)}>Cancel</button><button type="button" disabled={appendingExpenseNotes || !bulkNoteDraft.trim() || selectedVisibleExpenses.length === 0} onClick={() => void appendNotesToSelectedExpenses()}>{appendingExpenseNotes ? "Appending…" : `Append to ${selectedVisibleExpenses.length} expense${selectedVisibleExpenses.length === 1 ? "" : "s"}`}</button></div>
      </Modal>}
    </>
  );
}
