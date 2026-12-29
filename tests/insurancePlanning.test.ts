import assert from "node:assert/strict";
import test from "node:test";
import { insuranceBreakdownForDateRange, monthlyInsuranceBreakdown, withCommercialInsuranceAdjustment, DEFAULT_PD_PROTECT_MONTHLY, DEFAULT_REGULAR_INSURANCE_MONTHLY } from "../src/insurancePlanning";
import type { Car, Expense } from "../src/model";

const car = (overrides: Partial<Car> = {}): Car => ({
  identification: 1, name: "Synthetic Grey Model Y", make_model: "Model Y", trim: "", province: "BC", postal_code: "", year: 2026,
  purchase_date: "2026-01-01", purchase_price: 60000, current_value: 50000, odometer_km: 10000, depreciation_per_km: 0.1,
  depreciation_model: "mileage", annual_decline_rate: 0.2, residual_value: 0, personal_insurance_monthly: 0,
  commercial_insurance_daily: 0, loan_original_amount: 0, loan_annual_interest_rate: 0, loan_term_months: 0, loan_start_date: null,
  loan_current_balance: 0, loan_balance_effective_date: null, loan_monthly_payment: 0, loan_total_interest: 0, notes: "", ...overrides,
});
const cents = (amount: number) => Math.round(amount * 100);

test("monthly defaults produce the requested per-vehicle and four-vehicle fleet assumptions", () => {
  const result = monthlyInsuranceBreakdown({ car: car(), month: "2027-02" });
  assert.equal(result.regularGross, DEFAULT_REGULAR_INSURANCE_MONTHLY);
  assert.equal(result.pdProtectGross, DEFAULT_PD_PROTECT_MONTHLY);
  assert.equal(result.gross, 415.87);
  assert.equal(result.gross * 4, 1663.48);
});

test("verified vehicle premium overrides regular default and keeps PD Protect separate", () => {
  const result = monthlyInsuranceBreakdown({ car: car({ identification: 4, purchase_date: "2025-01-01" }), month: "2025-05", premiums: [{ vehicle_identification: 4, effective_start: "2025-04-01", effective_end: "2026-03-31", actual_monthly_premium_cents: cents(301.5), notes: "Synthetic policy premium equivalent" }] });
  assert.equal(result.regularGross, 301.5);
  assert.equal(result.pdProtectGross, 78.05);
  assert.equal(result.gross, 379.55);
  assert.equal(result.netBusiness, 379.55);
});

test("regular policy fees are separately recognized across a synthetic effective coverage term", () => {
  const result = monthlyInsuranceBreakdown({
    car: car({ identification: 4, purchase_date: "2025-01-01" }), month: "2025-06",
    premiums: [{
      vehicle_identification: 4, effective_start: "2025-01-01", effective_end: "2025-12-31",
      actual_monthly_premium_cents: cents(300), base_premium_cents: cents(3600), policy_fee_cents: cents(120),
      total_policy_cost_cents: cents(3720),
    }],
    records: [],
  });
  assert.equal(result.regularGross, 300);
  assert.equal(result.regularPolicyFees, 10);
  assert.equal(result.pdProtectGross, DEFAULT_PD_PROTECT_MONTHLY);
  assert.equal(result.policyBackedGross, 310);
  assert.equal(result.gross, 388.05);
  assert.equal(result.netBusiness, 388.05);
});

test("financed regular-policy fees are allocated separately and exactly across the policy term", () => {
  const regular = {
    vehicle_identification: 41, coverage_type: "regular" as const,
    effective_start: "2025-01-01", effective_end: "2025-12-31",
    actual_monthly_premium_cents: 20000, base_premium_cents: 240000,
    policy_fee_cents: 0, total_policy_cost_cents: 240000,
    financed_principal_cents: 249600, financed_fees_cents: 9600,
  };
  const pd = {
    vehicle_identification: 41, coverage_type: "pd_protect" as const,
    effective_start: "2025-01-01", effective_end: "2028-12-31",
    actual_monthly_premium_cents: 5000, monthly_installment_cents: 6500,
    total_policy_cost_cents: 240000, financing_term_months: 48,
    total_cost_of_credit_cents: 72000,
  };
  const january = monthlyInsuranceBreakdown({
    car: car({ identification: 41, purchase_date: "2025-01-01" }), month: "2025-01",
    premiums: [regular, pd], records: [],
  });
  assert.equal(january.regularGross, 200);
  assert.equal(january.regularPolicyFees, 8);
  assert.equal(january.pdProtectGross, 50);
  assert.equal(january.pdProtectFinancingCost, 15);
  assert.equal(january.pdProtectScheduledCash, 65);
  assert.equal(january.gross, 258);
  assert.equal(january.renterCovered, 0);
  const annual = insuranceBreakdownForDateRange({
    car: car({ identification: 41, purchase_date: "2025-01-01" }),
    startDate: "2025-01-01", endDate: "2025-12-31",
    premiums: [regular, pd], records: [],
  });
  assert.equal(annual.regularGross, 2400);
  assert.equal(annual.regularPolicyFees, 96);
});

test("policy fee is not added when monthly premium cannot be tied to disclosed base premium", () => {
  const result = monthlyInsuranceBreakdown({
    car: car({ identification: 4, purchase_date: "2025-01-01" }), month: "2025-06",
    premiums: [{
      vehicle_identification: 4, effective_start: "2025-01-01", effective_end: "2025-12-31",
      actual_monthly_premium_cents: cents(310), base_premium_cents: cents(3600), policy_fee_cents: cents(120),
      total_policy_cost_cents: cents(3720),
    }],
    records: [],
  });
  assert.equal(result.regularGross, 310);
  assert.equal(result.regularPolicyFees, 0);
  assert.equal(result.gross, 388.05);
  assert.match(result.reviewNotes.join(" "), /do not reconcile/i);
});

test("commercial insurance adjustment preserves disclosed regular policy fees", () => {
  const base = monthlyInsuranceBreakdown({
    car: car({ identification: 4, purchase_date: "2025-01-01" }), month: "2025-06",
    premiums: [{
      vehicle_identification: 4, effective_start: "2025-01-01", effective_end: "2025-12-31",
      actual_monthly_premium_cents: cents(300), base_premium_cents: cents(3600), policy_fee_cents: cents(120),
      total_policy_cost_cents: cents(3720),
    }],
    records: [],
  });
  const adjusted = withCommercialInsuranceAdjustment(base, 20);
  assert.equal(adjusted.regularGross, 320);
  assert.equal(adjusted.regularPolicyFees, 10);
  assert.equal(adjusted.gross, 408.05);
  assert.equal(adjusted.netBusiness, 408.05);
});

test("synthetic effective-dated PD Protect installment replaces the default only for its policy term", () => {
  const policy = {
    vehicle_identification: 4, coverage_type: "pd_protect" as const, policy_reference: "SYNTHETIC-PD-0041",
    effective_start: "2025-04-01", effective_end: "2029-03-31", actual_monthly_premium_cents: cents(65),
    monthly_installment_cents: cents(65), policy_expiry: "2029-03-31", base_premium_cents: cents(2400),
    policy_fee_cents: cents(100), total_policy_cost_cents: cents(2500), financed_principal_cents: cents(2500),
    financing_term_months: 48, annual_interest_rate_bps: 900, apr_bps: 950,
    total_cost_of_credit_cents: cents(620), total_scheduled_payments_cents: cents(3120), rideshare_delivery_endorsement: "no" as const,
    notes: "Scheduled payment only; no paid transactions recorded.",
  };
  const before = monthlyInsuranceBreakdown({ car: car({ identification: 4, purchase_date: "2025-01-01" }), month: "2025-03", premiums: [policy] });
  const active = monthlyInsuranceBreakdown({ car: car({ identification: 4, purchase_date: "2025-01-01" }), month: "2025-05", premiums: [policy] });
  const after = monthlyInsuranceBreakdown({ car: car({ identification: 4, purchase_date: "2025-01-01" }), month: "2029-04", premiums: [policy] });
  assert.equal(before.pdProtectGross, DEFAULT_PD_PROTECT_MONTHLY);
  assert.equal(active.pdProtectGross, 52.08);
  assert.equal(active.pdProtectFinancingCost, 12.92);
  assert.equal(active.pdProtectScheduledCash, 65);
  assert.equal(active.gross, 389.9);
  assert.equal(after.pdProtectGross, DEFAULT_PD_PROTECT_MONTHLY);
});

test("renter-covered insurance reduces only its recorded coverage period", () => {
  const result = insuranceBreakdownForDateRange({
    car: car({ identification: 4 }), startDate: "2025-04-01", endDate: "2025-05-31",
    premiums: [{ vehicle_identification: 4, effective_start: "2025-04-01", effective_end: "2026-03-31", actual_monthly_premium_cents: cents(301.5), notes: "Synthetic policy premium equivalent" }],
    records: [{ vehicle_identification: 4, period_start: "2025-04-01", period_end: "2025-05-31", responsibility: "renter", amount_cents: 60300 }],
  });
  assert.equal(result.gross, 603);
  assert.equal(result.renterCovered, 603);
  assert.equal(result.netBusiness, 0);
  assert.ok(result.renterCovered > 0);
  assert.equal(result.renterCovered, result.regularGross);
  assert.equal(result.netBusiness, Math.round((result.gross - result.renterCovered) * 100) / 100);
});

test("renter-direct insurance offsets only its recorded amount and period", () => {
  const result = insuranceBreakdownForDateRange({
    car: car({ identification: 2 }), startDate: "2027-01-01", endDate: "2027-01-31",
    premiums: [{ vehicle_identification: 2, effective_start: "2026-12-01", effective_end: null, actual_monthly_premium_cents: cents(320) }],
    records: [{ vehicle_identification: 2, period_start: "2027-01-01", period_end: "2027-02-28", responsibility: "renter", amount_cents: 31000 }],
  });
  assert.equal(result.regularGross, 320);
  assert.equal(result.renterCovered, 162.88);
  assert.equal(result.netBusiness, 235.17);
});

test("Grey provisional change preserves old rate and switches without adding both premiums", () => {
  const premiums = [
    { vehicle_identification: 1, effective_start: "2025-04-05", effective_end: "2025-12-17", actual_monthly_premium_cents: cents(300), notes: "Synthetic prior policy premium" },
    { vehicle_identification: 1, effective_start: "2025-12-18", effective_end: "2026-04-04", actual_monthly_premium_cents: cents(291.1), notes: "PROVISIONAL, unverified against synthetic policy" },
  ];
  const prior = monthlyInsuranceBreakdown({ car: car({ purchase_date: "2025-01-01" }), month: "2025-11", premiums });
  const adjusted = monthlyInsuranceBreakdown({ car: car({ purchase_date: "2025-01-01" }), month: "2026-01", premiums });
  assert.equal(prior.regularGross, 300);
  assert.equal(adjusted.regularGross, 291.1);
  assert.equal(adjusted.gross, 369.15);
  assert.equal(adjusted.provisional, true);
  assert.ok(adjusted.reviewNotes.some((note) => /provisional/i.test(note)));
});

test("all insurance expense rows remain included while finance-like and travel candidates are flagged or excluded", () => {
  const expenses: Expense[] = [
    { identification: 1, vehicle_identification: 2, date: "2025-11-19", category: "Insurance — fixed", description: "Synthetic monthly insurance", amount: 300, recurring_monthly: 1, recurring_start_date: "2025-11-19", recurring_end_date: null } as Expense,
    { identification: 2, vehicle_identification: 2, date: "2026-01-10", category: "Insurance — fixed", description: "Synthetic one-time insurance", amount: 300, recurring_monthly: 0 } as Expense,
    { identification: 3, vehicle_identification: 2, date: "2025-12-18", category: "Insurance — fixed", description: "Synthetic financing installment", amount: 600, recurring_monthly: 1, recurring_start_date: "2025-12-18", recurring_end_date: null } as Expense,
    { identification: 4, vehicle_identification: 2, date: "2026-01-10", category: "Insurance — fixed", description: "Synthetic travel expense", amount: 120, recurring_monthly: 0 } as Expense,
    { identification: 5, vehicle_identification: 2, date: "2025-12-18", category: "Insurance — fixed", treatment: "loan_principal", description: "Synthetic replacement insurance loan", amount: 65, recurring_monthly: 1, recurring_start_date: "2025-12-18", recurring_end_date: null } as Expense,
  ];
  const result = monthlyInsuranceBreakdown({ car: car({ identification: 2, purchase_date: "2025-01-01", loan_monthly_payment: 600 }), month: "2026-01", expenses });
  assert.equal(result.regularGross, 1200);
  assert.equal(result.pdProtectGross, DEFAULT_PD_PROTECT_MONTHLY);
  assert.ok(result.reviewNotes.some((note) => /matches the recorded loan installment/i.test(note)));
  assert.ok(result.reviewNotes.some((note) => /Finance-classified insurance entry #5 is excluded from premium expense/i.test(note)));
});

test("one-time insurance matching a recurring amount remains included pending source reconciliation", () => {
  const expenses: Expense[] = [
    { identification: 10, vehicle_identification: 2, date: "2026-11-21", category: "Insurance — fixed", description: "Monthly insurance", amount: 327.16, recurring_monthly: 0 } as Expense,
    { identification: 11, vehicle_identification: 2, date: "2026-11-19", category: "Insurance — fixed", description: "", amount: 327.16, recurring_monthly: 1, recurring_start_date: "2026-11-19", recurring_end_date: null } as Expense,
  ];
  const result = monthlyInsuranceBreakdown({ car: car({ identification: 2 }), month: "2026-11", expenses });
  assert.equal(result.regularGross, 660.72);
  assert.ok(result.reviewNotes.some((note) => /both records remain included/i.test(note)));
});

test("same-priced insurance rows with different coverage dates remain separate", () => {
  const expenses: Expense[] = [
    { identification: 20, vehicle_identification: 2, date: "2026-11-01", category: "Insurance — fixed", description: "Policy A", amount: 331.27, recurring_monthly: 1, recurring_start_date: "2026-11-01", recurring_end_date: null } as Expense,
    { identification: 21, vehicle_identification: 2, date: "2026-12-01", category: "Insurance — fixed", description: "Policy B", amount: 331.27, recurring_monthly: 1, recurring_start_date: "2026-12-01", recurring_end_date: null } as Expense,
  ];
  const result = monthlyInsuranceBreakdown({ car: car({ identification: 2 }), month: "2026-12", expenses });
  assert.equal(result.regularGross, 662.54);
});

test("same-date same-amount insurance rows from different vendors remain separate", () => {
  const expenses: Expense[] = [
    { identification: 30, vehicle_identification: 2, date: "2026-12-01", category: "Insurance — fixed", description: "Monthly policy", vendor: "Carrier A", amount: 331.27, recurring_monthly: 1, recurring_start_date: "2026-12-01", recurring_end_date: null } as Expense,
    { identification: 31, vehicle_identification: 2, date: "2026-12-01", category: "Insurance — fixed", description: "Monthly policy", vendor: "Carrier B", amount: 331.27, recurring_monthly: 1, recurring_start_date: "2026-12-01", recurring_end_date: null } as Expense,
  ];
  const result = monthlyInsuranceBreakdown({ car: car({ identification: 2 }), month: "2026-12", expenses });
  assert.equal(result.regularGross, 662.54);
});

test("same-date same-amount insurance rows with distinct tax treatment remain separate", () => {
  const expenses: Expense[] = [
    { identification: 40, vehicle_identification: 2, date: "2026-12-01", category: "Insurance — fixed", description: "Monthly policy", vendor: "Carrier", amount: 331.27, tax_treatment: "taxable", recurring_monthly: 1, recurring_start_date: "2026-12-01", recurring_end_date: null } as Expense,
    { identification: 41, vehicle_identification: 2, date: "2026-12-01", category: "Insurance — fixed", description: "Monthly policy", vendor: "Carrier", amount: 331.27, tax_treatment: "exempt", recurring_monthly: 1, recurring_start_date: "2026-12-01", recurring_end_date: null } as Expense,
  ];
  const result = monthlyInsuranceBreakdown({ car: car({ identification: 2 }), month: "2026-12", expenses });
  assert.equal(result.regularGross, 662.54);
});

test("conflicting vehicle and recurring insurance sources are visible without changing the recorded calculation", () => {
  const result = monthlyInsuranceBreakdown({
    car: car({ identification: 2, personal_insurance_monthly: 377.16 }),
    month: "2026-12",
    expenses: [
      { identification: 11, vehicle_identification: 2, date: "2026-11-19", category: "Insurance — fixed", amount: 327.16, recurring_monthly: 1, recurring_start_date: "2026-11-19" } as Expense,
      { identification: 12, vehicle_identification: 2, date: "2026-12-20", category: "Insurance — fixed", description: "pd protect first loan", amount: 50, treatment: "operating", recurring_monthly: 0 } as Expense,
    ],
  });
  assert.equal(result.regularGross, 327.16);
  assert.equal(result.pdProtectGross, 125.53, "monthly fallback applies on the other December dates while the one-time entry remains on its date");
  assert.equal(result.gross, 452.69);
  assert.equal(result.provisional, true);
  assert.ok(result.reviewNotes.some((note) => note.includes("Vehicle #2 insurance field is $377.16/month") && note.includes("#11") && note.includes("$327.16/month")));
  assert.ok(result.reviewNotes.some((note) => note.includes("#12") && /financing in the description/i.test(note) && /No payment is implied/i.test(note)));
  assert.ok(result.reviewNotes.some((note) => note.includes("one-time PD Protect record #12 is not treated as a monthly premium")));
});
