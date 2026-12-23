type ExpenseTaxOptions = {
  category?: unknown;
  tax_amount_cents?: unknown;
  gst_amount_cents?: unknown;
  pst_amount_cents?: unknown;
  tax_treatment?: unknown;
  input_tax_credit_status?: unknown;
};

function hasRecordedAmount(value: unknown): boolean {
  return value !== undefined && value !== null && value !== "";
}

export function shouldOpenExpenseTaxDetails(expense: ExpenseTaxOptions): boolean {
  const categorySuggestsTaxReview = /\b(?:tax(?:es)?|gst|pst|hst|vat)\b/i.test(String(expense.category || ""));
  const hasRecordedTaxAmount = [expense.tax_amount_cents, expense.gst_amount_cents, expense.pst_amount_cents]
    .some(hasRecordedAmount);
  const hasNonDefaultTaxDecision =
    (expense.tax_treatment != null && expense.tax_treatment !== "" && expense.tax_treatment !== "review") ||
    (expense.input_tax_credit_status != null && expense.input_tax_credit_status !== "" && expense.input_tax_credit_status !== "pending_review");

  return categorySuggestsTaxReview || hasRecordedTaxAmount || hasNonDefaultTaxDecision;
}
