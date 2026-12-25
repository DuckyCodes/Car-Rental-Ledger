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
      <details className="panel secondary-workflows" onToggle={(event) => { const open = event.currentTarget.open; setArchivedExpensesOpen(open); if (open) void loadArchivedExpenses(); }}>
        <summary>Recently deleted expenses</summary>
        <div className="secondary-workflows-content">
          <p>Restoring makes the expense visible for review. Prior payments remain void and journal history is not changed.</p>
          {archivedExpensesError && <p className="error-banner" role="alert">{archivedExpensesError}</p>}
          {!archivedExpensesLoaded && !archivedExpensesError && <p className="cell-sub">Loading archived expenses…</p>}
          {archivedExpensesLoaded && archivedExpenses.length === 0 && <p className="empty-inline">No archived expenses.</p>}
          {archivedExpensesLoaded && archivedExpenses.length > 0 && <div className="table-panel"><table><thead><tr><th>Expense</th><th>Date</th><th>Amount</th><th>Archived</th><th>Action</th></tr></thead><tbody>
            {archivedExpenses.map((expense) => <tr key={expense.identification}><td>{expense.description || expense.category}<span className="cell-sub">#{expense.identification} · {expense.category}</span></td><td>{expense.date}</td><td>{money(Math.abs(num(expense.amount)))}</td><td>{expense.deleted_at}</td><td><button type="button" className="secondary compact-button" disabled={restoringExpenseId !== null} onClick={() => void restoreArchivedExpense(expense)}>{restoringExpenseId === expense.identification ? "Restoring…" : "Restore expense"}</button></td></tr>)}
          </tbody></table></div>}
        </div>
      </details>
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
                    className={`tag ${e.category === "Reimbursement — insurance received" ? "tag-green" : e.treatment === "loan_principal" ? "tag-orange" : "tag-blue"}`}
                  >
                    {e.category === "Reimbursement — insurance received"
                      ? "Insurance received"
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
          <div className="empty-inline">No expenses match these filters.</div>
        )}
      </div>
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
