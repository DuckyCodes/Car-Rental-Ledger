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
  } = context;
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
  return (
    <>
      <div className="toolbar">
        <div>
          <h2>Expense ledger</h2>
          <p>Separate cash outflow from accounting-style operating costs.</p>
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
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search expenses, categories, vehicles…"
          />
        </div>
        <select aria-label="Filter expenses by month" value={month} onChange={(e) => setMonth(e.target.value)}>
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
          onChange={(e) => setCarFilter(e.target.value)}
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
      <div className="expense-totals">
        <div>
          <span>Visible transactions</span>
          <strong>{visibleExpenses.length}</strong>
        </div>
        <div>
          <span>Net cash outflow</span>
          <strong>
            {money(visibleExpenses.reduce((s, e) => s + (e.category === "Reimbursement — insurance received" ? -1 : 1) * Math.abs(num(e.amount)), 0))}
          </strong>
        </div>
        <div>
          <span>Insurance money received</span>
          <strong>
            {money(
              visibleExpenses
                .filter((e) => e.category === "Reimbursement — insurance received")
                .reduce((s, e) => s + Math.abs(num(e.amount)), 0),
            )}
          </strong>
        </div>
      </div>
      <details className="panel secondary-workflows" onToggle={(event) => { if (event.currentTarget.open) void loadArchivedExpenses(); }}>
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
      <div className="panel table-panel">
        <table>
          <thead>
            <tr>
              <th>Date</th>
              <th>Expense</th>
              <th>Vehicle / rental</th>
              <th>Treatment</th>
              <th>Receipt</th>
              <th>Amount</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {orderedExpenses.map((e) => (
              <tr key={e.identification}>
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
                      className="icon-button danger"
                      onClick={() => remove("expenses", e.identification)}
                    >
                      <Trash2 size={16} />
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {visibleExpenses.length === 0 && (
          <div className="empty-inline">No expenses match these filters.</div>
        )}
      </div>
      {paymentExpenseId !== null && <Modal title={`Expense payments · #${paymentExpenseId}`} onClose={() => setPaymentExpenseId(null)}>
        <ExpensePaymentPanel expenseId={paymentExpenseId} entities={entities as AccountingEntity[]} onChanged={refresh} />
      </Modal>}
    </>
  );
}
