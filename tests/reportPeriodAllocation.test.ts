import test from "node:test";
import assert from "node:assert/strict";
import { allocateAmountToMonthByServiceDays } from "../src/reportPeriodAllocation";

test("monthly cents allocations add exactly to the original segment across month boundaries", () => {
  const segment = { amount: 0.01, start: "2027-01-31", end: "2027-02-03" };
  const jan = allocateAmountToMonthByServiceDays(segment.amount, segment.start, segment.end, "2027-01", 100);
  const feb = allocateAmountToMonthByServiceDays(segment.amount, segment.start, segment.end, "2027-02", 100);
  assert.equal(jan, 0);
  assert.equal(feb, 0.01);
  assert.equal(Math.round((jan + feb) * 100), 1);
});

test("vehicle assignment segment allocations reconcile to the rental total", () => {
  const segments = [
    { amount: 0.01, start: "2027-01-30", end: "2027-02-01" },
    { amount: 0.02, start: "2027-02-01", end: "2027-02-03" },
  ];
  const months = ["2027-01", "2027-02"];
  const total = segments.reduce((sum, segment) => sum + segment.amount, 0);
  const allocated = months.reduce((sum, month) => sum + segments.reduce((segmentSum, segment) =>
    segmentSum + allocateAmountToMonthByServiceDays(segment.amount, segment.start, segment.end, month, 100), 0), 0);
  assert.equal(Math.round(allocated * 100), Math.round(total * 100));
});

test("cumulative allocation preserves sub-kilometre precision and same-day service", () => {
  const amount = 7.321;
  const jan = allocateAmountToMonthByServiceDays(amount, "2027-01-31", "2027-02-03", "2027-01", 1000);
  const feb = allocateAmountToMonthByServiceDays(amount, "2027-01-31", "2027-02-03", "2027-02", 1000);
  assert.equal(Math.round((jan + feb) * 1000), 7321);
  assert.equal(allocateAmountToMonthByServiceDays(125.55, "2027-02-10", "2027-02-10", "2027-02", 100), 125.55);
  assert.equal(allocateAmountToMonthByServiceDays(125.55, "2027-02-10", "2027-02-10", "2027-03", 100), 0);
});
