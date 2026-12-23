import test from "node:test";
import assert from "node:assert/strict";
import { calculateCashReserveForecast, type CashReservePlannerInputs } from "../src/cashReservePlanner";

const baseInputs = (): CashReservePlannerInputs => ({
  startingCashCents: 100_000,
  forecastStartDate: "2027-01-20",
  horizonMonths: 2,
  reserveTargetCents: 50_000,
  refundableDepositLiabilityCents: 0,
  expectedInflows: [],
  scheduledOutflows: [],
  recurringMonthlyExpenseCents: 0,
  monthlyMaintenanceReserveCents: 0,
  monthlyUnexpectedRepairAssumptionCents: 0,
});

test("cash reserve requires an entered finite starting balance", () => {
  const missing = baseInputs();
  missing.startingCashCents = null;
  assert.equal(calculateCashReserveForecast(missing), null);
  assert.equal(calculateCashReserveForecast({ ...baseInputs(), startingCashCents: Number.NaN }), null);
});

test("refundable deposits reduce available cash and never appear as earned rental inflows", () => {
  const input = baseInputs();
  input.refundableDepositLiabilityCents = 20_000;
  input.expectedInflows = [{ date: "2027-01-25", amountCents: 10_000, kind: "rental", sourceKey: "rental:1" }];
  const result = calculateCashReserveForecast(input)!;
  assert.equal(result.startingAvailableCashCents, 80_000);
  assert.equal(result.scenarios.expected.months[0].rentalAndReceivableInflowsCents, 10_000);
  assert.equal(result.scenarios.expected.months[0].closingAvailableCashCents, 90_000);
  assert.equal(result.scenarios.expected.months[0].maintenanceReserveSetAsideCents, 0);
});

test("dated rental and receivable inflows are deduplicated by source key", () => {
  const input = baseInputs();
  input.expectedInflows = [
    { date: "2027-01-25", amountCents: 20_000, kind: "rental", sourceKey: "payment:1" },
    { date: "2027-01-25", amountCents: 20_000, kind: "receivable", sourceKey: "payment:1" },
    { date: "2027-02-10", amountCents: 30_000, kind: "receivable", sourceKey: "invoice:2" },
  ];
  input.scheduledOutflows = [
    { date: "2027-01-28", amountCents: 15_000, kind: "loan", sourceKey: "loan:jan" },
    { date: "2027-01-28", amountCents: 15_000, kind: "loan", sourceKey: "loan:jan" },
  ];
  const result = calculateCashReserveForecast(input)!;
  assert.equal(result.duplicateFlowCount, 2);
  assert.equal(result.scenarios.expected.months[0].rentalAndReceivableInflowsCents, 20_000);
  assert.equal(result.scenarios.expected.months[0].scheduledOutflowsCents, 15_000);
  assert.equal(result.scenarios.expected.months[1].rentalAndReceivableInflowsCents, 30_000);
});

test("flow dates are assigned to the forecast month and outside-horizon or malformed rows are excluded", () => {
  const input = baseInputs();
  input.expectedInflows = [
    { date: "2027-01-19", amountCents: 10_000, kind: "rental", sourceKey: "before-start" },
    { date: "2027-03-01", amountCents: 50_000, kind: "rental", sourceKey: "end-exclusive" },
    { date: "2027-02-29", amountCents: 5_000, kind: "rental", sourceKey: "invalid-date" },
  ];
  input.scheduledOutflows = [
    { date: "2027-02-03", amountCents: 12_000, kind: "insurance", sourceKey: "insurance:feb" },
    { date: "2027-01-30", amountCents: -500, kind: "repair", sourceKey: "negative" },
  ];
  const result = calculateCashReserveForecast(input)!;
  assert.equal(result.excludedInvalidFlowCount, 4);
  assert.equal(result.scenarios.expected.months[0].rentalAndReceivableInflowsCents, 0);
  assert.equal(result.scenarios.expected.months[1].scheduledOutflowsCents, 12_000);
  assert.deepEqual(result.scenarios.expected.months.map((month) => month.month), ["2027-01", "2027-02"]);
});

test("conservative, expected, and optimistic scenarios expose shortfall and cash runway", () => {
  const input = baseInputs();
  input.startingCashCents = 8_000;
  input.reserveTargetCents = 8_000;
  input.monthlyUnexpectedRepairAssumptionCents = 4_000;
  input.recurringMonthlyExpenseCents = 5_000;
  input.expectedInflows = [{ date: "2027-01-25", amountCents: 2_000, kind: "rental", sourceKey: "rental:expected" }];
  const result = calculateCashReserveForecast(input)!;
  const conservative = result.scenarios.conservative;
  const expected = result.scenarios.expected;
  const optimistic = result.scenarios.optimistic;
  assert.equal(conservative.months[0].closingAvailableCashCents, -1_500);
  assert.equal(conservative.firstNegativeCashMonth, "2027-01");
  assert.equal(conservative.cashRunwayMonths, 1);
  assert.equal(conservative.firstReserveShortfallMonth, "2027-01");
  assert.equal(conservative.reserveShortfallCents, 20_500);
  assert.ok(conservative.minimumAvailableCashCents < expected.minimumAvailableCashCents);
  assert.ok(optimistic.minimumAvailableCashCents > expected.minimumAvailableCashCents);
  assert.equal(expected.firstNegativeCashMonth, "2027-01");
  assert.equal(expected.firstNegativeCashDate, "2027-01-20");
});

test("invalid fixed assumptions reject the forecast and horizon is bounded", () => {
  assert.equal(calculateCashReserveForecast({ ...baseInputs(), recurringMonthlyExpenseCents: -1 }), null);
  const forecast = calculateCashReserveForecast({ ...baseInputs(), horizonMonths: 100 })!;
  assert.equal(forecast.horizonMonths, 60);
  assert.equal(forecast.scenarios.expected.months.length, 60);
});

test("negative starting cash is visible and has no runway", () => {
  const result = calculateCashReserveForecast({ ...baseInputs(), startingCashCents: -500 })!;
  assert.equal(result.startingAvailableCashCents, -500);
  assert.equal(result.scenarios.expected.firstNegativeCashMonth, "2027-01");
  assert.equal(result.scenarios.expected.cashRunwayMonths, 0);
  assert.equal(result.scenarios.expected.firstReserveShortfallMonth, "2027-01");
});

test("chronological low-water balance reveals an early-month shortage before a later receipt", () => {
  const input = baseInputs();
  input.startingCashCents = 100_000;
  input.reserveTargetCents = 40_000;
  input.scheduledOutflows = [{ date: "2027-01-22", amountCents: 150_000, kind: "loan", sourceKey: "loan:jan" }];
  input.expectedInflows = [{ date: "2027-01-30", amountCents: 100_000, kind: "rental", sourceKey: "rental:late-jan" }];

  const expected = calculateCashReserveForecast(input)!.scenarios.expected;
  assert.equal(expected.months[0].closingAvailableCashCents, 50_000);
  assert.equal(expected.firstNegativeCashDate, "2027-01-22");
  assert.equal(expected.firstNegativeCashMonth, "2027-01");
  assert.equal(expected.firstReserveShortfallDate, "2027-01-22");
  assert.equal(expected.firstReserveShortfallMonth, "2027-01");
  assert.equal(expected.minimumAvailableCashCents, -50_000);
  assert.equal(expected.minimumAvailableCashDate, "2027-01-22");
  assert.equal(expected.cashRunwayMonths, 1);
});
