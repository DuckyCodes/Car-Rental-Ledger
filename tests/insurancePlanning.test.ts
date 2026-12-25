import assert from "node:assert/strict";
import test from "node:test";
import { insuranceBreakdownForDateRange, monthlyInsuranceBreakdown, DEFAULT_PD_PROTECT_MONTHLY, DEFAULT_REGULAR_INSURANCE_MONTHLY } from "../src/insurancePlanning";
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
  const result = monthlyInsuranceBreakdown({ car: car({ identification: 4 }), month: "2027-01", premiums: [{ vehicle_identification: 4, effective_start: "2026-12-18", effective_end: "2027-12-17", actual_monthly_premium_cents: cents(357), notes: "Policy premium equivalent" }] });
  assert.equal(result.regularGross, 357);
  assert.equal(result.pdProtectGross, 78.05);
  assert.equal(result.gross, 435.05);
  assert.equal(result.netBusiness, 435.05);
});

test("effective-dated PD Protect installment replaces the default only for its policy term", () => {
  const policy = {
    vehicle_identification: 4, coverage_type: "pd_protect" as const, policy_reference: "RICHM00016088",
    effective_start: "2026-12-18", effective_end: "2030-12-17", actual_monthly_premium_cents: cents(75.21),
    monthly_installment_cents: cents(75.21), policy_expiry: "2030-12-17", base_premium_cents: cents(2762),
    policy_fee_cents: cents(100), total_policy_cost_cents: cents(2862), financed_principal_cents: cents(2862),
    financing_term_months: 48, annual_interest_rate_bps: 1099, apr_bps: 1181,
    total_cost_of_credit_cents: cents(722.87), total_scheduled_payments_cents: cents(3584.87), rideshare_delivery_endorsement: "no" as const,
    notes: "Scheduled payment only; no paid transactions recorded.",
  };
  const before = monthlyInsuranceBreakdown({ car: car({ identification: 4 }), month: "2026-11", premiums: [policy] });
  const active = monthlyInsuranceBreakdown({ car: car({ identification: 4 }), month: "2027-01", premiums: [policy] });
  const after = monthlyInsuranceBreakdown({ car: car({ identification: 4 }), month: "2030-12", premiums: [policy] });
  assert.equal(before.pdProtectGross, 78.05);
  assert.equal(active.pdProtectGross, 59.63);
  assert.equal(active.pdProtectFinancingCost, 15.06);
  assert.equal(active.pdProtectScheduledCash, 75.21);
  assert.equal(active.gross, 397.45);
  assert.equal(after.pdProtectGross, 67.95);
});

test("Keemper direct ICBC coverage reduces only regular insurance during the assigned period", () => {
  const result = insuranceBreakdownForDateRange({
    car: car({ identification: 4 }), startDate: "2026-12-18", endDate: "2027-02-28",
    premiums: [{ vehicle_identification: 4, effective_start: "2026-12-18", effective_end: "2027-12-17", actual_monthly_premium_cents: cents(357), notes: "Policy premium equivalent" }],
    records: [{ vehicle_identification: 4, period_start: "2026-12-18", period_end: "2027-02-28", responsibility: "renter", amount_cents: 87523 }],
  });
  assert.equal(result.gross, 1066.58);
  assert.equal(result.renterCovered, 875.23);
  assert.equal(result.netBusiness, 191.35);
  assert.ok(result.renterCovered > 0);
  assert.equal(result.renterCovered, result.regularGross);
  assert.equal(result.netBusiness, Math.round((result.gross - result.renterCovered) * 100) / 100);
});

test("renter-direct insurance offsets only its recorded amount and period", () => {
  const result = insuranceBreakdownForDateRange({
    car: car({ identification: 2 }), startDate: "2027-01-01", endDate: "2027-01-31",
    premiums: [{ vehicle_identification: 2, effective_start: "2026-12-01", effective_end: null, actual_monthly_premium_cents: cents(403.09) }],
    records: [{ vehicle_identification: 2, period_start: "2027-01-01", period_end: "2027-02-28", responsibility: "renter", amount_cents: 35301 }],
  });
  assert.equal(result.regularGross, 403.09);
  assert.equal(result.renterCovered, 185.48);
  assert.equal(result.netBusiness, 295.66);
});

test("Grey provisional change preserves old rate and switches without adding both premiums", () => {
  const premiums = [
    { vehicle_identification: 1, effective_start: "2026-04-05", effective_end: "2026-12-17", actual_monthly_premium_cents: cents(337.82), notes: "Verified prior policy premium" },
    { vehicle_identification: 1, effective_start: "2026-12-18", effective_end: "2027-04-04", actual_monthly_premium_cents: cents(297.22), notes: "PROVISIONAL, unverified against original policy" },
  ];
  const prior = monthlyInsuranceBreakdown({ car: car(), month: "2026-11", premiums });
  const adjusted = monthlyInsuranceBreakdown({ car: car(), month: "2027-01", premiums });
  assert.equal(prior.regularGross, 337.82);
  assert.equal(adjusted.regularGross, 297.22);
  assert.equal(adjusted.gross, 375.27);
  assert.equal(adjusted.provisional, true);
  assert.ok(adjusted.reviewNotes.some((note) => /provisional/i.test(note)));
});

test("all insurance expense rows remain included while finance-like and travel candidates are flagged or excluded", () => {
  const expenses: Expense[] = [
    { identification: 1, vehicle_identification: 2, date: "2026-11-19", category: "Insurance — fixed", description: "Monthly insurance", amount: 353.09, recurring_monthly: 1, recurring_start_date: "2026-11-19", recurring_end_date: null } as Expense,
    { identification: 2, vehicle_identification: 2, date: "2026-11-21", category: "Insurance — fixed", description: "Monthly insurance", amount: 353.09, recurring_monthly: 0 } as Expense,
    { identification: 3, vehicle_identification: 2, date: "2026-12-18", category: "Insurance — fixed", description: "Financing installment", amount: 644.48, recurring_monthly: 1, recurring_start_date: "2026-12-18", recurring_end_date: null } as Expense,
    { identification: 4, vehicle_identification: 2, date: "2027-01-10", category: "Insurance — fixed", description: "BC Ferries with vehicle", amount: 131.01, recurring_monthly: 0 } as Expense,
    { identification: 5, vehicle_identification: 2, date: "2026-12-18", category: "Finance payment — principal", description: "PD Protect first loan", amount: 78.05, recurring_monthly: 1, recurring_start_date: "2026-12-18", recurring_end_date: null } as Expense,
  ];
  const result = monthlyInsuranceBreakdown({ car: car({ identification: 2, loan_monthly_payment: 644.48 }), month: "2027-01", expenses });
  assert.equal(result.regularGross, 997.57);
  assert.equal(result.pdProtectGross, 78.05);
  assert.ok(result.reviewNotes.some((note) => /matches the recorded loan installment/i.test(note)));
  assert.ok(result.reviewNotes.some((note) => /Finance-classified insurance entry #5 is excluded from premium expense/i.test(note)));
});

test("one-time insurance matching a recurring amount remains included pending source reconciliation", () => {
  const expenses: Expense[] = [
    { identification: 10, vehicle_identification: 2, date: "2026-11-21", category: "Insurance — fixed", description: "Monthly insurance", amount: 353.09, recurring_monthly: 0 } as Expense,
    { identification: 11, vehicle_identification: 2, date: "2026-11-19", category: "Insurance — fixed", description: "", amount: 353.09, recurring_monthly: 1, recurring_start_date: "2026-11-19", recurring_end_date: null } as Expense,
  ];
  const result = monthlyInsuranceBreakdown({ car: car({ identification: 2 }), month: "2026-11", expenses });
  assert.equal(result.regularGross, 697.02);
  assert.ok(result.reviewNotes.some((note) => /both records remain included/i.test(note)));
});

test("same-priced insurance rows with different coverage dates remain separate", () => {
  const expenses: Expense[] = [
    { identification: 20, vehicle_identification: 2, date: "2026-11-01", category: "Insurance — fixed", description: "Policy A", amount: 337.82, recurring_monthly: 1, recurring_start_date: "2026-11-01", recurring_end_date: null } as Expense,
    { identification: 21, vehicle_identification: 2, date: "2026-12-01", category: "Insurance — fixed", description: "Policy B", amount: 337.82, recurring_monthly: 1, recurring_start_date: "2026-12-01", recurring_end_date: null } as Expense,
  ];
  const result = monthlyInsuranceBreakdown({ car: car({ identification: 2 }), month: "2026-12", expenses });
  assert.equal(result.regularGross, 675.64);
});

test("same-date same-amount insurance rows from different vendors remain separate", () => {
  const expenses: Expense[] = [
    { identification: 30, vehicle_identification: 2, date: "2026-12-01", category: "Insurance — fixed", description: "Monthly policy", vendor: "Carrier A", amount: 337.82, recurring_monthly: 1, recurring_start_date: "2026-12-01", recurring_end_date: null } as Expense,
    { identification: 31, vehicle_identification: 2, date: "2026-12-01", category: "Insurance — fixed", description: "Monthly policy", vendor: "Carrier B", amount: 337.82, recurring_monthly: 1, recurring_start_date: "2026-12-01", recurring_end_date: null } as Expense,
  ];
  const result = monthlyInsuranceBreakdown({ car: car({ identification: 2 }), month: "2026-12", expenses });
  assert.equal(result.regularGross, 675.64);
});

test("same-date same-amount insurance rows with distinct tax treatment remain separate", () => {
  const expenses: Expense[] = [
    { identification: 40, vehicle_identification: 2, date: "2026-12-01", category: "Insurance — fixed", description: "Monthly policy", vendor: "Carrier", amount: 337.82, tax_treatment: "taxable", recurring_monthly: 1, recurring_start_date: "2026-12-01", recurring_end_date: null } as Expense,
    { identification: 41, vehicle_identification: 2, date: "2026-12-01", category: "Insurance — fixed", description: "Monthly policy", vendor: "Carrier", amount: 337.82, tax_treatment: "exempt", recurring_monthly: 1, recurring_start_date: "2026-12-01", recurring_end_date: null } as Expense,
  ];
  const result = monthlyInsuranceBreakdown({ car: car({ identification: 2 }), month: "2026-12", expenses });
  assert.equal(result.regularGross, 675.64);
});

test("conflicting vehicle and recurring insurance sources are visible without changing the recorded calculation", () => {
  const result = monthlyInsuranceBreakdown({
    car: car({ identification: 2, personal_insurance_monthly: 403.09 }),
    month: "2026-12",
    expenses: [
      { identification: 11, vehicle_identification: 2, date: "2026-11-19", category: "Insurance — fixed", amount: 353.09, recurring_monthly: 1, recurring_start_date: "2026-11-19" } as Expense,
      { identification: 12, vehicle_identification: 2, date: "2026-12-20", category: "Insurance — fixed", description: "pd protect first loan", amount: 50, treatment: "operating", recurring_monthly: 0 } as Expense,
    ],
  });
  assert.equal(result.regularGross, 353.09);
  assert.equal(result.pdProtectGross, 125.53, "monthly fallback applies on the other December dates while the one-time entry remains on its date");
  assert.equal(result.gross, 478.62);
  assert.equal(result.provisional, true);
  assert.ok(result.reviewNotes.some((note) => note.includes("Vehicle #2 insurance field is $403.09/month") && note.includes("#11") && note.includes("$353.09/month")));
  assert.ok(result.reviewNotes.some((note) => note.includes("#12") && /financing in the description/i.test(note) && /No payment is implied/i.test(note)));
  assert.ok(result.reviewNotes.some((note) => note.includes("one-time PD Protect record #12 is not treated as a monthly premium")));
});
