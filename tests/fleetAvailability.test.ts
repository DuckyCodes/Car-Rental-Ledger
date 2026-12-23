import test from "node:test";
import assert from "node:assert/strict";
import { validateAvailabilityBlock, validateAvailabilityBlockConflicts, validateRentalAssignmentsAgainstAvailabilityBlocks, type AvailabilityBlockRow } from "../server/fleetAvailabilityValidation";

const draft = (overrides: Record<string, unknown> = {}) => ({ vehicle_identification: 2, block_type: "maintenance", start_date: "2027-01-05", end_date: "2027-01-08", title: "Shop visit", notes: "", ...overrides });
const vehicles = new Set([1, 2, 3]);
const rental = { identification: 10, vehicle_identification: 1, start_date: "2027-01-01", end_date: "2027-01-10", vehicle_assignments_json: JSON.stringify([
  { vehicle_identification: 1, start_date: "2027-01-01", end_date: "2027-01-05" },
  { vehicle_identification: 2, start_date: "2027-01-05", end_date: "2027-01-10" },
]) };

test("availability blocks validate type, vehicle, calendar dates, and status without normalizing invalid input", () => {
  assert.equal(validateAvailabilityBlock(draft()).valid, true);
  assert.equal(validateAvailabilityBlock(draft({ block_type: "inspection" })).valid, false);
  assert.equal(validateAvailabilityBlock(draft({ vehicle_identification: 0 })).valid, false);
  assert.equal(validateAvailabilityBlock(draft({ start_date: "2027-02-30" })).valid, false);
  assert.equal(validateAvailabilityBlock(draft({ end_date: "2027-01-04" })).valid, false);
  assert.equal(validateAvailabilityBlock(draft({ status: "deleted" })).valid, false);
  assert.equal(validateAvailabilityBlock(draft({ notes: "x".repeat(4001) })).valid, false);
});

test("availability blocks reject rental assignment conflicts and allow adjacent service dates", () => {
  const parsed = validateAvailabilityBlock(draft());
  assert.equal(parsed.valid, true);
  if (!parsed.valid) return;
  const conflict = validateAvailabilityBlockConflicts(parsed.block, vehicles, [rental], []);
  assert.equal(conflict.valid, false);
  const adjacent = validateAvailabilityBlockConflicts({ ...parsed.block, start_date: "2027-01-10", end_date: "2027-01-12" }, vehicles, [rental], []);
  assert.equal(adjacent.valid, true);
  const cancelled = validateAvailabilityBlockConflicts(parsed.block, vehicles, [rental], [], undefined, new Set([10]));
  assert.equal(cancelled.valid, true);
});

test("availability blocks fail closed on overlapping invalid rental histories and allow same-day service", () => {
  const parsed = validateAvailabilityBlock(draft({ start_date: "2027-01-03", end_date: "2027-01-03" }));
  assert.equal(parsed.valid, true);
  if (!parsed.valid) return;
  const invalidRental = { ...rental, vehicle_assignments_json: "[broken" };
  assert.equal(validateAvailabilityBlockConflicts(parsed.block, vehicles, [invalidRental], []).valid, false);
  assert.equal(validateAvailabilityBlockConflicts(parsed.block, vehicles, [], []).valid, true);
});

test("active blocks conflict per vehicle, cancelled blocks do not, and updates exclude themselves", () => {
  const parsed = validateAvailabilityBlock(draft());
  assert.equal(parsed.valid, true);
  if (!parsed.valid) return;
  const block: AvailabilityBlockRow = { ...parsed.block, identification: 21, status: "active" };
  assert.equal(validateAvailabilityBlockConflicts(parsed.block, vehicles, [], [block]).valid, false);
  assert.equal(validateAvailabilityBlockConflicts(parsed.block, vehicles, [], [block], 21).valid, true);
  assert.equal(validateAvailabilityBlockConflicts(parsed.block, vehicles, [], [{ ...block, status: "cancelled" }]).valid, true);
  assert.equal(validateAvailabilityBlockConflicts({ ...parsed.block, vehicle_identification: 3 }, vehicles, [], [block]).valid, true);
});

test("rental assignments reject active block overlap while allowing adjacent and cancelled blocks", () => {
  const block: AvailabilityBlockRow = { identification: 31, vehicle_identification: 2, block_type: "maintenance", start_date: "2027-01-05", end_date: "2027-01-08", title: "", notes: "", status: "active" };
  const overlapsBlock = [{ vehicle_identification: 2, start_date: "2027-01-07", end_date: "2027-01-09" }] as any;
  assert.equal(validateRentalAssignmentsAgainstAvailabilityBlocks(overlapsBlock, [block]).valid, false);
  const adjacent = [{ vehicle_identification: 2, start_date: "2027-01-08", end_date: "2027-01-10" }] as any;
  assert.equal(validateRentalAssignmentsAgainstAvailabilityBlocks(adjacent, [block]).valid, true);
  const sameDay = [{ vehicle_identification: 2, start_date: "2027-01-05", end_date: "2027-01-05" }] as any;
  assert.equal(validateRentalAssignmentsAgainstAvailabilityBlocks(sameDay, [{ ...block, start_date: "2027-01-05", end_date: "2027-01-05" }]).valid, false);
  assert.equal(validateRentalAssignmentsAgainstAvailabilityBlocks(overlapsBlock, [{ ...block, status: "cancelled" }]).valid, true);
});
