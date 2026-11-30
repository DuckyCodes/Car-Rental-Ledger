import assert from "node:assert/strict";
import test from "node:test";
import {
  moneyToCents,
  recognizeRentalRevenueByMonth,
  rentalPaymentStatus,
  reverseJournalLines,
  validateJournalLines,
} from "../src/accountingCore";

test("money is rounded to cents at transaction boundaries", () => {
  assert.equal(moneyToCents(12.345), 1235);
  assert.equal(moneyToCents(12.344), 1234);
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
