import assert from "node:assert/strict";
import test from "node:test";
import {
  allocateFixedRentalContractByMonth,
  calculateRentalContractCents,
  moneyToCents,
  recognizeRentalRevenueByMonth,
  rentalPaymentStatus,
  reverseJournalLines,
  validateJournalLines,
} from "../src/accountingCore";

test("fixed rental contracts allocate equal service days with cumulative whole-cent rounding", () => {
  const full = allocateFixedRentalContractByMonth(290000, "2026-12-21", "2027-03-01");
  assert.deepEqual([...full], [["2026-12", 45571], ["2027-01", 128429], ["2027-02", 116000]]);
  assert.equal([...full.values()].reduce((sum, amount) => sum + amount, 0), 290000);

  const throughFiveDays = allocateFixedRentalContractByMonth(290000, "2026-12-21", "2027-03-01", "2026-12-25");
  assert.deepEqual([...throughFiveDays], [["2026-12", 20714]]);
  assert.equal(throughFiveDays.get("2026-12"), 20714);
  assert.equal(full.get("2026-12"), 45571, "eleven December service days allocate $455.71");
});

test("fixed rental allocation preserves same-day service and rejects invalid dates or cents", () => {
  assert.deepEqual([...allocateFixedRentalContractByMonth(999, "2026-12-21", "2026-12-21")], [["2026-12", 999]]);
  assert.deepEqual([...allocateFixedRentalContractByMonth(290000, "2026-12-21", "2027-03-01", "2026-12-20")], []);
  assert.throws(() => allocateFixedRentalContractByMonth(-1, "2026-12-21", "2027-03-01"), /non-negative whole cents/);
  assert.throws(() => allocateFixedRentalContractByMonth(290000, "2026-02-30", "2027-03-01"), /valid calendar dates/);
});

test("money is rounded to cents at transaction boundaries", () => {
  assert.equal(moneyToCents(12.345), 1235);
  assert.equal(moneyToCents(12.344), 1234);
});

test("contract accounting fallback uses the same weekly-package and discount pricing as rental reports", () => {
  const weekly = {
    start_date: "2026-12-01", end_date: "2026-12-11", daily_rate: 70, weekly_rate: 400,
    use_weekly_package: true, weekly_discount_percent: 0,
  };
  assert.equal(calculateRentalContractCents(weekly), 61000);
  assert.equal(calculateRentalContractCents({ ...weekly, use_weekly_package: false, weekly_discount_percent: 10 }), 63000);
  assert.equal(calculateRentalContractCents({ ...weekly, direct_total_income: 525 }), 52500, "an explicit direct amount remains authoritative");
});

test("three full service months recognize a 5400 dollar contract at 1800 per month", () => {
  const amounts = recognizeRentalRevenueByMonth(540000, "2025-01-01", "2025-04-01");
  assert.deepEqual([...amounts], [["2025-01", 180000], ["2025-02", 180000], ["2025-03", 180000]]);
  assert.equal([...amounts.values()].reduce((sum, amount) => sum + amount, 0), 540000);
});

test("partial months allocate cents by service fraction and residuals sum exactly", () => {
  const amounts = recognizeRentalRevenueByMonth(10001, "2025-01-16", "2025-03-16");
  assert.deepEqual([...amounts.keys()], ["2025-01", "2025-02", "2025-03"]);
  assert.equal([...amounts.values()].reduce((sum, amount) => sum + amount, 0), 10001);
  assert.ok(amounts.get("2025-02")! > amounts.get("2025-01")!);
});

test("same-day service recognizes one day of revenue", () => {
  const amounts = recognizeRentalRevenueByMonth(999, "2025-02-04", "2025-02-04");
  assert.deepEqual([...amounts], [["2025-02", 999]]);
});

test("payment status distinguishes underpayment, overpayment and refunds", () => {
  assert.equal(rentalPaymentStatus(10000, 0, 0), "unpaid");
  assert.equal(rentalPaymentStatus(10000, 5000, 0), "partially_paid");
  assert.equal(rentalPaymentStatus(10000, 10000, 0), "paid");
  assert.equal(rentalPaymentStatus(10000, 12000, 0), "overpaid");
  assert.equal(rentalPaymentStatus(10000, 10000, 2000), "partially_refunded");
  assert.equal(rentalPaymentStatus(10000, 10000, 10000), "refunded");
  assert.equal(rentalPaymentStatus(10000, 5000, 6000), "refunded");
});

test("journals must balance and reversals invert all debit and credit lines", () => {
  const lines = [
    { accountCode: "1000", debitCents: 540000, creditCents: 0 },
    { accountCode: "2100", debitCents: 0, creditCents: 540000 },
  ];
  assert.deepEqual(validateJournalLines(lines), { debits: 540000, credits: 540000 });
  assert.deepEqual(reverseJournalLines(lines), [
    { accountCode: "1000", debitCents: 0, creditCents: 540000 },
    { accountCode: "2100", debitCents: 540000, creditCents: 0 },
  ]);
  assert.throws(() => validateJournalLines([lines[0], { ...lines[1], creditCents: 539999 }]), /out of balance/);
});
