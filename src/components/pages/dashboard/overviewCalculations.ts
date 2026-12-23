import { monthKey, monthsBetween } from "../../../model";
import type { Expense, Rental } from "../../../model";

export function getAvailableExpenseMonths(expenses: Expense[], rentals: Rental[]) {
  return Array.from(new Set([
    ...expenses.map((expense) => monthKey(expense.date)),
    ...rentals.flatMap((rental) => monthsBetween(rental.start_date, rental.end_date)),
  ])).sort().reverse();
}
