import test from "node:test";
import assert from "node:assert/strict";
import { normalizeBankHolidayDates, configuredProcessingDate } from "../src/vehicleFinancingRules";
import { contractualLoanPaymentSchedule, principalEstimateFromTransactions } from "../src/financialCalculations";
import { blankCar } from "../src/model";

test("bank holiday input is ISO validated, unique and bounded", () => {
  assert.deepEqual(normalizeBankHolidayDates("2027-01-18\n2027-01-01\n2027-01-18"), ["2027-01-01", "2027-01-18"]);
  assert.throws(() => normalizeBankHolidayDates("2027-02-29"), /Invalid bank holiday date/);
  assert.equal(configuredProcessingDate({ contractualDate: "2027-01-17", lender: "TD Auto Finance", rule: "unresolved", holidays: [] }).processingDate, null);
});

test("TD processing rolls through weekends and only explicitly configured holidays", () => {
  assert.deepEqual(configuredProcessingDate({ contractualDate: "2027-01-17", lender: "TD Auto Finance", rule: "next_business_day", holidays: ["2027-01-18"] }), { processingDate: "2027-01-19", status: "configured" });
  assert.deepEqual(configuredProcessingDate({ contractualDate: "2027-01-17", lender: "TD Auto Finance", rule: "next_business_day", holidays: [] }), { processingDate: "2027-01-18", status: "configured" });
});

test("historical installments are not marked paid without a posted transaction", () => {
  const car = { ...blankCar, identification: 4, loan_lender: "TD Auto Finance", loan_original_amount: 12000,
    loan_term_months: 3, loan_start_date: "2026-12-18", loan_first_payment_date: "2027-01-17",
    loan_monthly_payment: 4000, loan_annual_interest_rate: 0, loan_interest_method: "daily_actual_365" } as any;
  const pending = contractualLoanPaymentSchedule(car, [{ transaction_date: "2027-01-17", type: "scheduled_payment", principal_cents: 400000, interest_cents: 0, fees_cents: 0, status: "pending" }], "2027-03-01");
  assert.equal(pending[0].status, "pending");
  const paid = contractualLoanPaymentSchedule(car, [{ transaction_date: "2027-01-17", type: "scheduled_payment", principal_cents: 400000, interest_cents: 0, fees_cents: 0, status: "posted" }], "2027-03-01");
  assert.equal(paid[0].status, "paid");
  assert.equal(paid[1].status, "overdue");
});

test("historical schedules ignore transactions dated after the as-of date", () => {
  const car = { ...blankCar, identification: 4, loan_lender: "Synthetic lender", loan_original_amount: 12000,
    loan_term_months: 3, loan_start_date: "2026-12-18", loan_first_payment_date: "2027-01-17",
    loan_monthly_payment: 4000, loan_annual_interest_rate: 0 } as any;
  const schedule = contractualLoanPaymentSchedule(car, [
    { transaction_date: "2027-01-17", type: "scheduled_payment", principal_cents: 400000, interest_cents: 0, fees_cents: 0, status: "posted" },
    { transaction_date: "2027-02-17", type: "payoff", principal_cents: 800000, interest_cents: 0, fees_cents: 0, status: "posted" },
  ], "2027-01-10");
  assert.equal(schedule[0].status, "upcoming");
  assert.equal(schedule.length, 3, "a future payoff must not terminate the earlier schedule");
});

test("remaining schedule starts from the latest statement balance without replaying past installments", () => {
  const car = { ...blankCar, identification: 4, loan_lender: "Synthetic lender", loan_original_amount: 12000,
    loan_term_months: 3, loan_start_date: "2026-12-18", loan_first_payment_date: "2027-01-17",
    loan_monthly_payment: 4000, loan_annual_interest_rate: 0 } as any;
  const schedule = contractualLoanPaymentSchedule(car, [
    { transaction_date: "2027-01-17", type: "scheduled_payment", principal_cents: 400000, interest_cents: 0, fees_cents: 0, status: "posted" },
  ], "2027-02-01", 30, { effective_date: "2027-02-01", balance_cents: 700000 });
  assert.equal(schedule.length, 2);
  assert.equal(schedule[0].paymentDate, "2027-02-17");
  assert.equal(schedule[0].endingBalance, 3000);
  assert.equal(schedule[1].payment, 3000);
});

test("a late reconciliation with no historical transactions counts only the reconciled balance", () => {
  const car = { ...blankCar, identification: 4, loan_lender: "Synthetic lender", loan_original_amount: 12000,
    loan_term_months: 3, loan_start_date: "2026-12-18", loan_first_payment_date: "2027-01-17",
    loan_monthly_payment: 4000, loan_annual_interest_rate: 0 } as any;
  const schedule = contractualLoanPaymentSchedule(car, [], "2027-03-01", 30, { effective_date: "2027-02-01", balance_cents: 700000 });
  assert.equal(schedule.length, 2, "the January installment is already reflected in the statement balance");
  assert.equal(schedule.reduce((sum, row) => sum + row.payment, 0), 7000);
});

test("a positive reconciled balance after contractual maturity remains visible as overdue", () => {
  const car = { ...blankCar, identification: 4, loan_lender: "Synthetic lender", loan_original_amount: 12000,
    loan_term_months: 3, loan_start_date: "2026-12-18", loan_first_payment_date: "2027-01-17",
    loan_monthly_payment: 4000, loan_annual_interest_rate: 0 } as any;
  const schedule = contractualLoanPaymentSchedule(car, [], "2027-05-01", 30, { effective_date: "2027-04-01", balance_cents: 250000 });
  assert.equal(schedule.length, 1);
  assert.equal(schedule[0].status, "overdue");
  assert.equal(schedule[0].payment, 2500);
});

test("early posted payments already included in a statement do not change its projected balance again", () => {
  const car = { ...blankCar, identification: 4, loan_lender: "Synthetic lender", loan_original_amount: 12000,
    loan_term_months: 3, loan_start_date: "2026-12-18", loan_first_payment_date: "2027-02-15",
    loan_monthly_payment: 4000, loan_annual_interest_rate: 10, loan_interest_method: "fixed_monthly_in_arrears" } as any;
  const schedule = contractualLoanPaymentSchedule(car, [
    { transaction_date: "2027-01-31", type: "scheduled_payment", principal_cents: 390000, interest_cents: 10000, fees_cents: 0, status: "posted" },
  ], "2027-02-01", 30, { effective_date: "2027-02-01", balance_cents: 700000 });
  assert.equal(schedule[0].status, "paid");
  assert.equal(schedule[0].endingBalance, 7000);
});

test("post-statement split payment still reduces balance when an early installment portion is already reconciled", () => {
  const car = { ...blankCar, identification: 4, loan_lender: "Synthetic lender", loan_original_amount: 12000,
    loan_term_months: 3, loan_start_date: "2026-12-18", loan_first_payment_date: "2027-02-15",
    loan_monthly_payment: 4000, loan_annual_interest_rate: 10, loan_interest_method: "fixed_monthly_in_arrears" } as any;
  const schedule = contractualLoanPaymentSchedule(car, [
    { transaction_date: "2027-01-31", type: "scheduled_payment", principal_cents: 200000, interest_cents: 5000, fees_cents: 0, status: "posted" },
    { transaction_date: "2027-02-10", type: "scheduled_payment", principal_cents: 100000, interest_cents: 5000, fees_cents: 0, status: "posted" },
  ], "2027-02-15", 30, { effective_date: "2027-02-01", balance_cents: 700000 });
  assert.equal(schedule[0].status, "paid");
  assert.ok(schedule[0].endingBalance < 7000);
});

test("posted actual principal affects estimate while pending and void entries do not", () => {
  const car = { ...blankCar, identification: 1, loan_original_amount: 10000, loan_start_date: "2026-01-01" } as any;
  const transactions = [
    { transaction_date: "2026-02-01", type: "scheduled_payment", principal_cents: 100000, interest_cents: 5000, fees_cents: 200, status: "posted" },
    { transaction_date: "2026-03-01", type: "extra_principal", principal_cents: 50000, interest_cents: 0, fees_cents: 0, status: "pending" },
    { transaction_date: "2026-04-01", type: "payoff", principal_cents: 25000, interest_cents: 0, fees_cents: 0, status: "void" },
  ] as any;
  assert.equal(principalEstimateFromTransactions(car, transactions), 9000);
  assert.equal(principalEstimateFromTransactions(car, transactions, { effective_date: "2026-02-01", balance_cents: 800000 }), 8000);
  assert.equal(principalEstimateFromTransactions(car, transactions, null, "2026-01-31"), 10000, "future posted transactions must not reduce today's balance");
});

test("a late scheduled payment matches only its nearest installment", () => {
  const car = { ...blankCar, identification: 3, loan_lender: "RBC", loan_original_amount: 24000,
    loan_term_months: 3, loan_start_date: "2026-12-17", loan_first_payment_date: "2027-01-16",
    loan_monthly_payment: 8000, loan_annual_interest_rate: 0 } as any;
  const schedule = contractualLoanPaymentSchedule(car, [
    { transaction_date: "2027-01-30", type: "scheduled_payment", principal_cents: 790000, interest_cents: 0, fees_cents: 10000, status: "posted" },
  ], "2027-03-31");
  assert.deepEqual(schedule.slice(0, 2).map((row) => row.status), ["paid", "overdue"]);
  assert.equal(schedule[0].actualPayment, 8000);
  assert.equal(schedule[1].actualPayment, 0);
});

test("same-date extra-principal transactions are all applied to daily interest", () => {
  const car = { ...blankCar, identification: 4, loan_lender: "TD Auto Finance", loan_original_amount: 10000,
    loan_term_months: 2, loan_start_date: "2026-12-18", loan_first_payment_date: "2027-01-17",
    loan_monthly_payment: 5100, loan_annual_interest_rate: 36.5, loan_interest_method: "daily_actual_365" } as any;
  const schedule = contractualLoanPaymentSchedule(car, [
    { transaction_date: "2027-01-01", type: "extra_principal", principal_cents: 100000, interest_cents: 0, fees_cents: 0, status: "posted" },
    { transaction_date: "2027-01-01", type: "extra_principal", principal_cents: 200000, interest_cents: 0, fees_cents: 0, status: "posted" },
  ], "2027-01-31");
  assert.equal(schedule[0].extraPrincipal, 3000);
  assert.equal(schedule[0].interest, 252);
});

test("pre-first-payment balance and principal repaid remain unchanged until actual posted principal", () => {
  const car = { ...blankCar, identification: 4, loan_lender: "TD Auto Finance", loan_original_amount: 50219.15,
    loan_term_months: 96, loan_start_date: "2026-12-18", loan_first_payment_date: "2027-01-17",
    loan_monthly_payment: 643.69, loan_annual_interest_rate: 5.33, loan_interest_method: "daily_actual_365" } as any;
  const beforeFirstPayment = contractualLoanPaymentSchedule(car, [], "2026-12-23");
  assert.equal(beforeFirstPayment[0].paymentDate, "2027-01-17");
  assert.equal(beforeFirstPayment[0].status, "upcoming");
  assert.equal(principalEstimateFromTransactions(car, [], null, "2026-12-23"), 50219.15);
});

test("a statement-dated balance accrues only from the statement date to the next installment",()=>{
  const car={...blankCar,identification:1,loan_lender:"Test lender",loan_original_amount:52726.42,
    loan_term_months:96,loan_start_date:"2026-04-05",loan_first_payment_date:"2026-05-05",loan_monthly_payment:661,
    loan_annual_interest_rate:4.74,loan_interest_method:"daily_actual_actual"} as any;
  const schedule=contractualLoanPaymentSchedule(car,[],"2026-12-25",30,{effective_date:"2026-11-30",balance_cents:5_024_000});
  const december=schedule.find(row=>row.paymentDate==="2026-12-05");
  assert.ok(december);
  assert.equal(december.interest,32.62,"$50,240 at 4.74% for five days, Actual/Actual 2026");
  assert.equal(december.principal,628.38,"scheduled payment less the five-day interest estimate");
  assert.equal(december.endingBalance,49_611.62);
  assert.equal(december.actualPayment,0,"the modelled installment is not an actual payment");
});
