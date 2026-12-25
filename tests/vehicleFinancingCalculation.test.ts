import test from "node:test";
import assert from "node:assert/strict";
import { blankCar } from "../src/model";
import { loanContractualSummary } from "../src/financialCalculations";

test("contractual first-payment date drives the loan maturity date", () => {
  const summary = loanContractualSummary({
    ...blankCar, identification: 3, loan_original_amount: 50913.72, loan_annual_interest_rate: 5.37,
    loan_term_months: 96, loan_start_date: "2026-12-17", loan_first_payment_date: "2027-01-16",
    loan_monthly_payment: 653.54, loan_total_interest: 11826.12,
  } as any);
  assert.equal(summary.payoffDate, "2034-12-16");
  assert.equal(summary.scheduledInterest, 11826.12);
});

test("daily actual/365 contracts use daily accrual in the projected amortization", () => {
  const summary = loanContractualSummary({
    ...blankCar, identification: 4, loan_original_amount: 50219.15, loan_annual_interest_rate: 5.33,
    loan_term_months: 96, loan_start_date: "2026-12-18", loan_first_payment_date: "2027-01-17",
    loan_monthly_payment: 643.69, loan_total_interest: 11575.09, loan_interest_method: "daily_actual_365",
  } as any);
  assert.equal(summary.payoffDate, "2034-12-17");
  assert.ok(summary.calculatedInterest > 0);
});
