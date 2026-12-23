export type ExpenseSortMode = "date-newest" | "date-oldest" | "amount-high" | "amount-low";

export type ExpenseOrderable = {
  identification: number;
  date: string;
  amount: number;
};

/** Returns a copy sorted by visible transaction date or absolute amount. */
export function orderExpenses<T extends ExpenseOrderable>(expenses: readonly T[], mode: ExpenseSortMode): T[] {
  return [...expenses].sort((a, b) => {
    if (mode === "amount-high" || mode === "amount-low") {
      const amountA = Number.isFinite(Number(a.amount)) ? Math.abs(Number(a.amount)) : 0;
      const amountB = Number.isFinite(Number(b.amount)) ? Math.abs(Number(b.amount)) : 0;
      const delta = amountB - amountA;
      if (delta) return mode === "amount-high" ? delta : -delta;
    } else {
      const delta = a.date.localeCompare(b.date);
      if (delta) return mode === "date-newest" ? -delta : delta;
    }
    return b.identification - a.identification;
  });
}
