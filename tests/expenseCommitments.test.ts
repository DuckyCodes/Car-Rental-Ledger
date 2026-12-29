import assert from "node:assert/strict";
import test from "node:test";
import type { Car, Expense } from "../src/model";
import { monthlyInsuranceBreakdown } from "../src/insurancePlanning";
import { buildMonthlyVehicleCommitments, unallocatedMonthlyCommitments } from "../src/expenseCommitments";

const cents = (amount: number) => Math.round(amount * 100);
const car = (overrides: Partial<Car> = {}): Car => ({
  identification: 4, name: "Synthetic Model Y", make_model: "Model Y", trim: "", province: "BC", postal_code: "", year: 2026,
  purchase_date: "2025-01-01", purchase_price: 30000, current_value: 30000, odometer_km: 123, depreciation_per_km: 0,
  depreciation_model: "mileage", annual_decline_rate: 0.2, residual_value: 0, personal_insurance_monthly: 0,
  commercial_insurance_daily: 0, loan_original_amount: 50000, loan_annual_interest_rate: 0.05, loan_term_months: 96,
  loan_start_date: "2025-01-01", loan_current_balance: 25000, loan_balance_effective_date: null, loan_monthly_payment: 600,
  loan_total_interest: 10000, notes: "", ...overrides,
});
const expense = (overrides: Partial<Expense> = {}): Expense => ({
  identification: 1, vehicle_identification: 4, rental_identification: null, date: "2025-02-18", category: "Subscription",
  description: "Synthetic driver-assistance subscription", amount: 90, treatment: "operating", recurring_monthly: 1, receipt_path: "", notes: "",
  recurring_start_date: "2025-02-18", recurring_end_date: null, ...overrides,
});
const pdPolicy = {
  vehicle_identification: 4, coverage_type: "pd_protect" as const, effective_start: "2025-01-01", effective_end: "2028-12-31",
  actual_monthly_premium_cents: cents(65), monthly_installment_cents: cents(65), base_premium_cents: cents(2400),
  policy_fee_cents: cents(100), total_policy_cost_cents: cents(2500), financing_term_months: 48,
  total_cost_of_credit_cents: cents(620), total_scheduled_payments_cents: cents(3120),
};

test("scheduled commitments combine loan schedules, insurance and subscriptions without duplicate manual rows", () => {
  const vehicle = car();
  const regularPolicy = {
    vehicle_identification: 4, effective_start: "2025-01-01", effective_end: "2025-12-31", actual_monthly_premium_cents: cents(300),
    base_premium_cents: cents(3600), policy_fee_cents: cents(120), total_policy_cost_cents: cents(3720),
  };
  const expenses = [
    expense({ identification: 25 }),
    expense({ identification: 26, category: "Premium Connectivity", description: "Synthetic connectivity subscription", amount: 12 }),
    expense({ identification: 27, category: "Finance payment — principal", description: "Scheduled car loan payment", amount: 600 }),
    expense({ identification: 28, category: "Insurance — fixed", description: "Regular insurance", amount: 300 }),
    expense({ identification: 29, category: "Repairs", description: "One-time tire replacement", amount: 700, recurring_monthly: 0 }),
  ];
  const rows = buildMonthlyVehicleCommitments({
    cars: [vehicle], expenses, insurancePremiums: [regularPolicy, pdPolicy], month: "2025-02", vehicleFilter: "all",
    insuranceFor: (selected, month) => monthlyInsuranceBreakdown({ car: selected, month, premiums: [regularPolicy, pdPolicy], expenses }),
    loanFor: () => ({ payment: 600, principal: 400, interest: 200 }),
    expenseAppliesToMonth: (row, month) => month >= (row.recurring_start_date || row.date).slice(0, 7),
    isManualFinanceEntry: (row) => /finance|loan/i.test(row.category),
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].loanPayment, 600);
  assert.equal(rows[0].loanPrincipal + rows[0].loanInterest, 600);
  assert.equal(rows[0].insuranceGross, 362.08);
  assert.equal(rows[0].renterCoveredInsurance, 0);
  assert.equal(rows[0].netOwnerInsurance, 362.08);
  assert.equal(rows[0].pdProtectScheduledCash, 65);
  assert.equal(rows[0].pdProtectFinancingInterest, 12.92);
  assert.equal(rows[0].regularPolicyFeeEquivalent, 10);
  assert.deepEqual(rows[0].recurringExpenses.map((row) => row.amount), [90, 12]);
  assert.equal(rows[0].recurringExpenses[0].scheduledStartDate, "2025-02-18");
  assert.equal(rows[0].insuranceCashPlanning, 375);
  assert.equal(rows[0].totalScheduledOwnerCommitment, 1077);
});

test("all-inclusive rental keeps insurance owner-paid and separates planning surplus from cash", () => {
  const vehicle = car({ identification: 41, loan_monthly_payment: 500, loan_first_payment_date: "2025-02-17" });
  const regular = {
    vehicle_identification: 41, coverage_type: "regular" as const, effective_start: "2025-01-01", effective_end: "2025-12-31",
    actual_monthly_premium_cents: 20000, base_premium_cents: 240000, policy_fee_cents: 0,
    total_policy_cost_cents: 240000, financed_principal_cents: 249600, financed_fees_cents: 9600,
  };
  const pd = {
    ...pdPolicy, vehicle_identification: 41, effective_start: "2025-01-01", effective_end: "2028-12-31",
    actual_monthly_premium_cents: 5000, monthly_installment_cents: 6500,
    base_premium_cents: 240000, policy_fee_cents: 0, total_policy_cost_cents: 240000,
    financing_term_months: 48, total_cost_of_credit_cents: 72000, total_scheduled_payments_cents: 312000,
  };
  const expenses = [
    expense({ identification: 25, vehicle_identification: 41, amount: 40, description: "Synthetic driver assistance", recurring_start_date: "2025-02-01" }),
    expense({ identification: 26, vehicle_identification: 41, amount: 20, description: "Synthetic connectivity", recurring_start_date: "2025-02-01" }),
  ];
  const premiums = [regular, pd];
  const rows = buildMonthlyVehicleCommitments({
    cars: [vehicle], expenses, insurancePremiums: premiums, month: "2025-02",
    insuranceFor: (selected, month) => monthlyInsuranceBreakdown({
      car: selected, month, premiums,
      records: [{ vehicle_identification: 41, period_start: "2025-02-01", period_end: "2025-02-28", responsibility: "company", amount_cents: cents(200), reimbursement_expected_cents: 0 }],
      expenses,
    }),
    loanFor: () => ({ payment: 500, principal: 400, interest: 100 }),
    expenseAppliesToMonth: (row, month) => month >= (row.recurring_start_date || row.date).slice(0, 7),
  });
  assert.equal(rows[0].loanPayment, 500);
  assert.equal(rows[0].regularInsuranceGross, 200);
  assert.equal(rows[0].regularPolicyFees, 8);
  assert.equal(rows[0].insuranceGross, 258);
  assert.equal(rows[0].renterCoveredInsurance, 0);
  assert.equal(rows[0].pdProtectPremium, 50);
  assert.equal(rows[0].pdProtectScheduledCash, 65);
  assert.equal(rows[0].insuranceCashPlanning, 273);
  assert.deepEqual(rows[0].recurringExpenses.map((row) => row.amount), [40, 20]);
  assert.equal(rows[0].totalScheduledOwnerCommitment, 833);
  assert.equal(Math.round((1000 - rows[0].totalScheduledOwnerCommitment) * 100) / 100, 167);
});

test("renter-direct insurance remains separate from the owner's planning amount", () => {
  const vehicle = car();
  const premiums = [
    { vehicle_identification: 4, effective_start: "2025-01-01", effective_end: "2025-12-31", actual_monthly_premium_cents: cents(300) },
    pdPolicy,
  ];
  const rows = buildMonthlyVehicleCommitments({
    cars: [vehicle], expenses: [], insurancePremiums: premiums, month: "2025-02",
    insuranceFor: (selected, month) => monthlyInsuranceBreakdown({
      car: selected, month, premiums,
      records: [{ vehicle_identification: 4, period_start: "2025-02-01", period_end: "2025-02-28", responsibility: "renter", amount_cents: cents(300) }],
    }),
    loanFor: () => ({ payment: 600, principal: 400, interest: 200 }),
    expenseAppliesToMonth: () => true,
  });
  assert.equal(rows[0].insuranceGross, 352.08);
  assert.equal(rows[0].renterCoveredInsurance, 300);
  assert.equal(rows[0].netOwnerInsurance, 52.08);
  assert.equal(rows[0].totalScheduledOwnerCommitment, 665);
  assert.equal(rows[0].grossScheduledCommitment, 965);
});

test("partial-month selections use full-month policy and upcoming subscription equivalents with contractual loan payment", () => {
  const vehicle = car();
  const regularPolicy = {
    vehicle_identification: 4, effective_start: "2025-01-01", effective_end: "2025-12-31", actual_monthly_premium_cents: cents(300),
    base_premium_cents: cents(3600), policy_fee_cents: cents(120), total_policy_cost_cents: cents(3720),
  };
  const expenses = [
    expense({ identification: 60, recurring_start_date: "2025-02-18", date: "2025-02-18", amount: 90 }),
    expense({ identification: 61, category: "Premium Connectivity", description: "Synthetic connectivity", recurring_start_date: "2025-02-07", date: "2025-02-07", amount: 12 }),
  ];
  const policies = [regularPolicy, pdPolicy];
  const rows = buildMonthlyVehicleCommitments({
    cars: [vehicle], expenses, insurancePremiums: policies, month: "2025-01",
    insuranceFor: (selected, month) => monthlyInsuranceBreakdown({ car: selected, month, premiums: policies }),
    loanFor: (_selected, month) => month === "2025-02"
      ? { payment: 600, principal: 400, interest: 200 }
      : { payment: 0, principal: 0, interest: 0 },
    expenseAppliesToMonth: (row, month) => month >= (row.recurring_start_date || row.date).slice(0, 7),
  });
  assert.equal(rows[0].insuranceReferenceMonth, "2025-02");
  assert.equal(rows[0].loanPayment, 600);
  assert.equal(rows[0].loanSplitMonth, "2025-02");
  assert.equal(rows[0].loanPrincipal, 400);
  assert.equal(rows[0].loanInterest, 200);
  assert.equal(rows[0].pdProtectScheduledCash, 65);
  assert.deepEqual(rows[0].recurringExpenses.map((row) => row.amount), [90, 12]);
  assert.equal(rows[0].totalScheduledOwnerCommitment, 1077);
});

test("a vehicle acquired mid-month uses the next full month for its monthly insurance plan", () => {
  const vehicle = car({
    purchase_date: "2025-02-18",
    loan_start_date: "2025-02-18",
    loan_first_payment_date: "2025-03-18",
    loan_monthly_payment: 600,
  });
  const rows = buildMonthlyVehicleCommitments({
    cars: [vehicle], expenses: [], insurancePremiums: [], month: "2025-02",
    insuranceFor: (selected, month) => monthlyInsuranceBreakdown({ car: selected, month, premiums: [] }),
    loanFor: (_selected, month) => month === "2025-03"
      ? { payment: 600, principal: 400, interest: 200 }
      : { payment: 0, principal: 0, interest: 0 },
    expenseAppliesToMonth: () => false,
  });
  assert.equal(rows[0].insuranceReferenceMonth, "2025-03");
  assert.equal(rows[0].regularInsuranceGross, 337.82);
  assert.equal(rows[0].pdProtectPremium, 78.05);
  assert.equal(rows[0].totalScheduledOwnerCommitment, 1015.87);
});

test("monthly plan does not include a loan installment before its configured first payment date", () => {
  const vehicle = car({
    purchase_date: "2025-04-05",
    loan_start_date: "2025-04-05",
    loan_first_payment_date: "2025-05-05",
    loan_monthly_payment: 500,
  });
  const rows = buildMonthlyVehicleCommitments({
    cars: [vehicle], expenses: [], insurancePremiums: [], month: "2025-04",
    insuranceFor: (selected, month) => monthlyInsuranceBreakdown({ car: selected, month, premiums: [] }),
    loanFor: () => ({ payment: 0, principal: 0, interest: 0 }),
    expenseAppliesToMonth: () => true,
  });
  assert.equal(rows[0].loanPayment, 0);
});

test("a prior policy that ends mid-month does not block the next full month rate", () => {
  const vehicle = car({ identification: 1, name: "Synthetic Grey Model Y", loan_monthly_payment: 500 });
  const expenses = [
    expense({ identification: 2, vehicle_identification: 1, date: "2024-04-05", category: "Insurance — PD Protect", description: "Synthetic replacement premium", amount: 50, recurring_start_date: "2024-04-05" }),
    expense({ identification: 3, vehicle_identification: 1, date: "2024-04-05", category: "Insurance — fixed", amount: 300, recurring_start_date: "2024-04-05", recurring_end_date: "2024-12-17" }),
    expense({ identification: 4, vehicle_identification: 1, date: "2024-07-05", description: "Synthetic driver assistance", amount: 80, recurring_start_date: "2024-07-05" }),
    expense({ identification: 6, vehicle_identification: 1, date: "2024-07-07", description: "Synthetic connectivity", amount: 15, recurring_start_date: "2024-07-07" }),
  ];
  const premiums = [
    { vehicle_identification: 1, coverage_type: "regular" as const, effective_start: "2024-04-05", effective_end: "2024-12-17", actual_monthly_premium_cents: cents(300) },
    { vehicle_identification: 1, coverage_type: "regular" as const, effective_start: "2024-12-18", effective_end: "2025-04-04", actual_monthly_premium_cents: cents(291.1), notes: "PROVISIONAL" },
  ];
  const applies = (row: Expense, month: string) => {
    const starts = row.recurring_start_date || row.date;
    return month >= starts.slice(0, 7) && (!row.recurring_end_date || month <= row.recurring_end_date.slice(0, 7));
  };
  const rows = buildMonthlyVehicleCommitments({
    cars: [vehicle], expenses, insurancePremiums: premiums, month: "2025-01",
    insuranceFor: (selected, month) => monthlyInsuranceBreakdown({ car: selected, month, premiums, expenses }),
    loanFor: () => ({ payment: 500, principal: 400, interest: 100 }),
    expenseAppliesToMonth: applies,
    isManualFinanceEntry: (row) => /finance|loan/i.test(row.category),
  });
  assert.equal(rows[0].insuranceReferenceMonth, "2025-01");
  assert.equal(rows[0].insuranceGross, 341.1);
  assert.equal(rows[0].insuranceCashPlanning, 341.1);
  assert.equal(rows[0].totalScheduledOwnerCommitment, 936.1);
});

test("monthly plan includes a first loan installment due in the next reference month", () => {
  const vehicle = car({
    loan_start_date: "2025-01-17",
    loan_first_payment_date: "2025-02-16",
    loan_monthly_payment: 550,
    loan_maturity_date: "2032-01-16",
  });
  const rows = buildMonthlyVehicleCommitments({
    cars: [vehicle], expenses: [], insurancePremiums: [], month: "2025-01",
    insuranceFor: () => ({ regularGross: 0, regularPolicyFees: 0, pdProtectGross: 0, pdProtectFinancingCost: 0, pdProtectScheduledCash: 0, policyBackedGross: 0, policyBackedRenterCovered: 0, recordedRenterCovered: 0, policyBackedFinancingCost: 0, gross: 0, renterCovered: 0, netBusiness: 0, provisional: false, regularSource: "default", reviewNotes: [] }),
    loanFor: (_selected, month) => month === "2025-02"
      ? { payment: 550, principal: 350, interest: 200 }
      : { payment: 0, principal: 0, interest: 0 },
    expenseAppliesToMonth: () => false,
  });
  assert.equal(rows[0].loanSplitMonth, "2025-02");
  assert.equal(rows[0].loanPayment, 550);
  assert.equal(rows[0].loanPrincipal, 350);
  assert.equal(rows[0].loanInterest, 200);
  assert.equal(rows[0].totalScheduledOwnerCommitment, 550);
});

test("unallocated recurring costs stay separate from vehicle attribution", () => {
  const rows: Expense[] = [
    expense({ identification: 40, vehicle_identification: null, amount: 25, recurring_start_date: "2025-02-01" }),
    expense({ identification: 41, vehicle_identification: null, amount: 500, category: "Loan payment" }),
    expense({ identification: 42, vehicle_identification: null, amount: 80, recurring_monthly: 0 }),
  ];
  assert.equal(unallocatedMonthlyCommitments(rows, "2025-02", (row, month) => month >= (row.recurring_start_date || row.date).slice(0, 7)), 25);
});

test("matching recurring source records remain visible and are flagged without silent deduplication", () => {
  const first = expense({ identification: 50, amount: 20, category: "Premium Connectivity", description: "Synthetic connectivity", recurring_start_date: "2025-02-07" });
  const second = expense({ identification: 51, amount: 20, category: "Premium Connectivity", description: "Synthetic connectivity", recurring_start_date: "2025-02-07" });
  const vehicle = car();
  const rows = buildMonthlyVehicleCommitments({
    cars: [vehicle], expenses: [first, second], month: "2025-02",
    insuranceFor: () => ({ regularGross: 0, regularPolicyFees: 0, pdProtectGross: 0, pdProtectFinancingCost: 0, pdProtectScheduledCash: 0, policyBackedGross: 0, policyBackedRenterCovered: 0, recordedRenterCovered: 0, policyBackedFinancingCost: 0, gross: 0, renterCovered: 0, netBusiness: 0, provisional: false, regularSource: "default", reviewNotes: [] }),
    loanFor: () => ({ payment: 0, principal: 0, interest: 0 }),
    expenseAppliesToMonth: () => true,
  });
  assert.equal(rows[0].recurringExpenses.length, 2);
  assert.deepEqual(rows[0].recurringExpenses.map((row) => row.possibleDuplicateSourceIds), [[51], [50]]);
  assert.equal(rows[0].loanPayment, 600);
  assert.equal(rows[0].loanSplitMonth, null);
  assert.equal(rows[0].totalScheduledOwnerCommitment, 640);
});
