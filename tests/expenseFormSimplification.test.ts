import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { shouldOpenExpenseTaxDetails } from "../src/expenseFormOptions";

test("expense tax details stay collapsed for blank defaults and open for tax data or tax-related categories", () => {
  assert.equal(shouldOpenExpenseTaxDetails({
    category: "Insurance — fixed",
    tax_treatment: "review",
    input_tax_credit_status: "pending_review",
  }), false);
  assert.equal(shouldOpenExpenseTaxDetails({ category: "Insurance — fixed", gst_amount_cents: 0 }), true);
  assert.equal(shouldOpenExpenseTaxDetails({ category: "Taxes and licensing" }), true);
  assert.equal(shouldOpenExpenseTaxDetails({ input_tax_credit_status: "eligible" }), true);
  assert.equal(shouldOpenExpenseTaxDetails({ tax_treatment: "exempt" }), true);
});

test("tax fields remain in the collapsible form section with their save and review wiring", () => {
  const source = readFileSync(new URL("../src/components/forms/ExpenseForm.tsx", import.meta.url), "utf8");
  const start = source.indexOf("<details open={taxDetailsOpen}");
  const end = source.indexOf("</details>", start);
  assert.ok(start >= 0 && end > start, "tax details must be inside the native collapsible section");
  const section = source.slice(start, end);
  const accountingFieldsStart = source.indexOf("const accountingFields = new Set(");
  const accountingFieldsEnd = source.indexOf(");", accountingFieldsStart);
  assert.ok(accountingFieldsStart >= 0 && accountingFieldsEnd > accountingFieldsStart);
  const accountingFields = source.slice(accountingFieldsStart, accountingFieldsEnd);
  const validationStart = source.indexOf("for (const [label, value] of [[\"Tax\"");
  assert.ok(validationStart >= 0 && validationStart < start, "tax validation remains before the collapsed fields");
  const submitValidation = source.slice(validationStart, start);
  assert.ok(submitValidation.includes("Number(value) < 0"), "negative tax amounts stay blocked before the collapsed fields");
  assert.ok(submitValidation.includes("amount must be a non-negative number."), "tax validation keeps its error message");
  for (const field of ["tax_amount_cents", "gst_amount_cents", "pst_amount_cents"]) {
    assert.ok(submitValidation.includes(`d.${field}`), `${field} remains covered by non-negative validation`);
  }
  assert.match(source, /accountingFields\.has\(k\)[\s\S]*?setAccountingConfirmed\(false\)/,
    "editing a tax field must continue to reset accounting confirmation");
  for (const label of ["Tax amount (CAD)", "GST amount (CAD)", "PST amount (CAD)", "Tax treatment", "Input tax credit status"]) {
    assert.ok(section.includes(label), `${label} remains available inside Tax details`);
  }
  for (const field of ["tax_amount_cents", "gst_amount_cents", "pst_amount_cents", "tax_treatment", "input_tax_credit_status"]) {
    assert.ok(accountingFields.includes(`\"${field}\"`), `${field} remains an accounting-confirmed field`);
    assert.ok(source.includes(`set(\"${field}\"`), `${field} changes retain accounting-review handling`);
    assert.ok(source.includes(`${field}:`), `${field} remains in the saved expense payload`);
  }
});
