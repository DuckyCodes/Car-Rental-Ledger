import { useMemo, useState } from "react";
import { ExpensePaymentPanel } from "./ExpensePaymentPanel";
import type { Expense, AccountingEntity } from "../../model";
import { money } from "../../model";

const canRecordOrdinaryPayment = (expense: Expense) => {
  const category = String(expense.category || "").toLowerCase();
  const treatment = String(expense.treatment || "").toLowerCase();
  return expense.accounting_review_status === "confirmed"
    && Number(expense.entity_identification) > 0
    && treatment !== "loan_principal"
    && !category.includes("finance payment")
    && treatment !== "insurance_reimbursement"
    && !category.includes("insurance reimbursement");
};

/** Reusable expense selector for the global Record Payment action. */
export function ExpensePaymentSelector({ expenses, entities, onChanged, initialExpenseId = null }: {
  expenses: Expense[];
  entities: AccountingEntity[];
  onChanged: () => void;
  initialExpenseId?: number | null;
}) {
  const payableExpenses = useMemo(() => expenses
    .filter(canRecordOrdinaryPayment)
    .slice()
    .sort((a, b) => b.date.localeCompare(a.date) || b.identification - a.identification), [expenses]);
  const [expenseId, setExpenseId] = useState<number | null>(() => {
    const requested = Number(initialExpenseId);
    return payableExpenses.some((expense) => expense.identification === requested) ? requested : null;
  });
  const selected = payableExpenses.find((expense) => expense.identification === expenseId);

  return <div className="form-stack">
    <label className="field" htmlFor="payment-expense-selection"><span>Expense</span>
      <select id="payment-expense-selection" value={expenseId ?? ""} onChange={(event) => setExpenseId(event.target.value ? Number(event.target.value) : null)}>
        <option value="">Choose an expense</option>
        {payableExpenses.map((expense) => <option key={expense.identification} value={expense.identification}>
          #{expense.identification} · {expense.date} · {expense.vendor || expense.description || expense.category} · {money(Math.abs(expense.amount))}
        </option>)}
      </select>
    </label>
    {!selected
      ? <p className="cell-sub">{payableExpenses.length ? "Choose a confirmed, entity-assigned expense to view its payment ledger." : "No confirmed expenses are eligible for an ordinary payment. Finance principal and insurance reimbursement entries use their dedicated workflows."}</p>
      : <ExpensePaymentPanel key={selected.identification} expenseId={selected.identification} entities={entities} onChanged={onChanged} />}
  </div>;
}
