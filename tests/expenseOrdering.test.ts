import test from "node:test";
import assert from "node:assert/strict";
import { orderExpenses } from "../src/expenseOrdering";

const rows = [
  { identification: 1, date: "2027-01-03", amount: 25 },
  { identification: 2, date: "2027-01-01", amount: -80 },
  { identification: 3, date: "2027-01-03", amount: 25 },
];

test("expense ordering sorts dates and visible amount magnitudes with stable ID ties", () => {
  assert.deepEqual(orderExpenses(rows, "date-newest").map((row) => row.identification), [3, 1, 2]);
  assert.deepEqual(orderExpenses(rows, "date-oldest").map((row) => row.identification), [2, 3, 1]);
  assert.deepEqual(orderExpenses(rows, "amount-high").map((row) => row.identification), [2, 3, 1]);
  assert.deepEqual(orderExpenses(rows, "amount-low").map((row) => row.identification), [3, 1, 2]);
  assert.deepEqual(rows.map((row) => row.identification), [1, 2, 3], "source rows remain in their original order");
});
