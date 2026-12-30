import test from "node:test";
import assert from "node:assert/strict";
import { calculateDashboardFinancials, dashboardRentalValue, type DashboardTransaction, type RentalSwitchPriceTerm } from "../src/dashboardFinancials";
import { insuranceBreakdownForDateRange, monthlyInsuranceBreakdown } from "../src/insurancePlanning";
import { dateInTimeZone } from "../src/businessDate";
import { validateVehicleAssignments } from "../src/rentalAssignments";
import { timeBasedVehicleDepreciationCents } from "../src/vehicleDepreciation";
import type { Car, Expense, FleetAvailabilityBlock, Rental } from "../src/model";

test("business date follows Vancouver calendar day across the UTC boundary", () => {
  // B.C. remains on UTC-7 after its final spring-forward in 2026.
  assert.equal(dateInTimeZone(new Date("2026-12-25T07:30:00.000Z")), "2026-12-25");
  assert.equal(dateInTimeZone(new Date("2026-12-25T08:30:00.000Z")), "2026-12-25");
});

test("dashboard fleet and vehicle reports use the same time-based declining-balance depreciation", () => {
  const declining = { ...car(1), purchase_date: "2024-01-01", purchase_price: 30000, depreciation_model: "declining_balance" as const,
    annual_decline_rate: 0.2, residual_value: 5000 };
  const cars = [declining, car(2)];
  const fleet = calc({ cars, rentals: [], period: "2026-01", today: "2026-01-31" });
  const singleVehicle = calc({ cars, rentals: [], period: "2026-01", today: "2026-01-31", vehicleFilter: "1" });
  const expected = timeBasedVehicleDepreciationCents(declining, "2026-01-01", "2026-02-01");
  assert.equal(fleet.depreciationCents, expected);
  assert.equal(singleVehicle.depreciationCents, expected);
  assert.equal(fleet.vehicleEconomics.reduce((sum, row) => sum + (row.car.identification === 1 ? expected || 0 : row.depreciationCents), 0), fleet.depreciationCents);
});

const car = (identification = 1): Car => ({
  identification, name: `Car ${identification}`, make_model: "Test", trim: "", province: "", postal_code: "", year: 2024,
  purchase_date: "2024-01-01", purchase_price: 30000, current_value: 25000, odometer_km: 0, depreciation_per_km: 0,
  depreciation_model: "mileage", annual_decline_rate: 0, residual_value: 0, personal_insurance_monthly: 0,
  commercial_insurance_daily: 0, loan_original_amount: 10000, loan_annual_interest_rate: 0, loan_term_months: 0,
  loan_start_date: null, loan_current_balance: 7000, loan_balance_effective_date: null, loan_monthly_payment: 500,
  loan_total_interest: 0, notes: "",
});
const rental = (overrides: Partial<Rental> = {}): Rental => ({
  identification: 1, rental_type: "short_term", vehicle_identification: 1, booking_source: "Direct", renter: "Customer",
  start_date: "2026-12-15", end_date: "2027-01-14", start_km: 0, end_km: 0, manually_entered_total_kilometres: 0,
  commercial_insurance_used: 0, daily_rate: 60, direct_total_income: 1800, extra_km_rate: 0, included_km_per_day: 0,
  extra_km_revenue: 0, turo_gross_income: 0, turo_discount: 0, turo_fee: 0, turo_provincial_sales_tax: 0,
  turo_goods_services_tax: 0, on_trip_charging_fee: 0, post_trip_charging_fee: 0, ticket_fee: 0, late_fee: 0,
  add_on_fee: 0, drop_off_fee: 0, other_platform_fee: 0, damage_fee: 0, admin_fee: 0, cleaning_fee: 0,
  other_revenue: 0, deposit_collected: 0, deposit_returned: 0, notes: "", ...overrides,
});
const expense = (overrides: Partial<Expense> = {}): Expense => ({
  identification: 1, vehicle_identification: 1, rental_identification: null, date: "2026-12-20", incurred_date: "2026-12-20",
  category: "Repairs", description: "", amount: 100, treatment: "operating", recurring_monthly: 0, receipt_path: "", notes: "", ...overrides,
});
const tx = (type: string, amount_cents: number, source_type: "rental" | "expense" | "insurance", source_id: number, extra: Partial<DashboardTransaction> = {}): DashboardTransaction => ({
  transaction_date: "2026-12-20", type, amount_cents, source_type, source_id, vehicle_identification: 1, status: "posted", ...extra,
});
const calc = (options: { rentals?: Rental[]; expenses?: Expense[]; transactions?: DashboardTransaction[]; vehicleLoanLedgers?: any;
  recognized?: { rental_identification: number; vehicle_identification: number; month: string; revenue_cents: number; posted_through_date?: string }[];
  switchPriceTerms?: RentalSwitchPriceTerm[]; otherCashFlows?: { transaction_date: string; vehicle_identification: number | null; amount_cents: number }[];
  availabilityBlocks?: FleetAvailabilityBlock[]; period?: string; today?: string; cancelled?: number[]; cars?: Car[]; vehicleFilter?: string;
  rentalValue?: (r: Rental) => number; insuranceCostForMonth?: (car: Car, month: string) => number;
  insuranceBreakdownForDateRange?: (car: Car, startDate: string, endDate: string) => ReturnType<typeof insuranceBreakdownForDateRange>;
  insurancePremiums?: { vehicle_identification: number; effective_start: string; effective_end?: string | null; coverage_type?: "regular" | "pd_protect" }[];
  rentalInstallments?: any[]; rentalBalances?: any[]; confirmedRentalReceipts?: any[]; managementBalanceConfirmations?: any[];
  ownerConfirmedInsuranceReimbursementCollections?: any[];
  insuranceRecords?: any[]; insuranceReimbursementTransactions?: any[];
} = {}) => calculateDashboardFinancials({
  cars: options.cars || [car()], rentals: options.rentals || [rental()], expenses: options.expenses || [], transactions: options.transactions || [],
  recognizedRentalRevenue: options.recognized,
  switchPriceTerms: options.switchPriceTerms,
  vehicleLoanLedgers: options.vehicleLoanLedgers,
  otherCashFlows: options.otherCashFlows,
  availabilityBlocks: options.availabilityBlocks,
  period: options.period || "2026-12", today: options.today || "2026-12-31", cancelledRentalIds: options.cancelled,
  vehicleId: options.vehicleFilter || "all",
  rentalValue: options.rentalValue || ((r) => Number(r.direct_total_income || 0)),
  insuranceCostForMonth: options.insuranceCostForMonth,
  insuranceBreakdownForDateRange: options.insuranceBreakdownForDateRange,
  insurancePremiums: options.insurancePremiums,
  rentalInstallments:options.rentalInstallments,rentalBalances:options.rentalBalances,confirmedRentalReceipts:options.confirmedRentalReceipts,managementBalanceConfirmations:options.managementBalanceConfirmations,ownerConfirmedInsuranceReimbursementCollections:options.ownerConfirmedInsuranceReimbursementCollections,
  insuranceRecords:options.insuranceRecords,insuranceReimbursementTransactions:options.insuranceReimbursementTransactions,
});

test("dashboard uses supplied short-term rental revenue without adding deposit fields", () => {
  const cases = [
    { id: 16, revenue: 175, deposit_collected: 750, deposit_returned: 720.02, on_trip_charging_fee: 9.98, post_trip_charging_fee: 5 },
    { id: 17, revenue: 715, deposit_collected: 750, deposit_returned: 600, on_trip_charging_fee: 35, post_trip_charging_fee: 20, start_km: 19531, end_km: 20371 },
    { id: 18, revenue: 1450, deposit_collected: 750, deposit_returned: 622.6, on_trip_charging_fee: 82.4, post_trip_charging_fee: 20 },
    { id: 19, revenue: 1300, deposit_collected: 500, deposit_returned: 0, on_trip_charging_fee: 0, post_trip_charging_fee: 0 },
  ];
  for (const item of cases) {
    const r = rental({
      identification: item.id,
      start_date: "2026-11-01",
      end_date: "2026-12-01",
      deposit_collected: item.deposit_collected,
      deposit_returned: item.deposit_returned,
      on_trip_charging_fee: item.on_trip_charging_fee,
      post_trip_charging_fee: item.post_trip_charging_fee,
      start_km: item.start_km || 0,
      end_km: item.end_km || 0,
    });
    const result = calc({ rentals: [r], period: "2026-11", today: "2026-12-05", rentalValue: (booking) => dashboardRentalValue(booking, () => item.revenue) });
    assert.equal(result.earnedCents, Math.round(item.revenue * 100), `rental #${item.id}`);
  }
});

test("fully returned deposits do not change short-term rental revenue", () => {
  const r = rental({ start_date: "2026-12-01", end_date: "2027-01-01", deposit_collected: 750, deposit_returned: 750, direct_total_income: 175 });
  const result = calc({ rentals: [r], rentalValue: (booking) => dashboardRentalValue(booking, () => 175) });
  assert.equal(result.earnedCents, 17_500);
});

test("explicit posted deposit retention is separate other income and is counted once", () => {
  const r = rental({ start_date: "2026-12-01", end_date: "2027-01-01", deposit_collected: 750, deposit_returned: 0, direct_total_income: 500 });
  const result = calc({
    rentals: [r],
    transactions: [tx("deposit_retained", 25_000, "rental", r.identification)],
    rentalValue: (booking) => dashboardRentalValue(booking, () => 500),
  });
  assert.equal(result.earnedCents, 50_000, "refundable deposit fields are excluded from service revenue");
  assert.equal(result.otherRentalIncomeCents, 25_000, "only the posted retention transaction is recognized separately");
  assert.equal(result.rentalCollectedCents, 0, "retention is not a second rental cash receipt");
  assert.equal(result.deposits, 0, "retention does not count as a new deposit receipt");
  assert.equal(result.earnedCents + result.otherRentalIncomeCents, 75_000);
});

test("future-dated retained deposits stay out of all-time posted P&L through today", () => {
  const r = rental({ start_date: "2026-12-01", end_date: "2027-01-01", direct_total_income: 500 });
  const result = calc({
    rentals: [r], period: "all", today: "2026-12-25",
    transactions: [
      tx("deposit_retained", 2500, "rental", r.identification, { transaction_date: "2026-12-20" }),
      tx("deposit_retained", 4000, "rental", r.identification, { transaction_date: "2026-12-28" }),
    ],
    rentalValue: () => 500,
  });
  assert.equal(result.otherRentalIncomeCents, 2500);
});

test("monthly rental value and renter-direct insurance stay outside deposit adjustments and rental revenue", () => {
  const monthly = rental({ rental_type: "monthly", start_date: "2026-12-01", end_date: "2027-01-01", accounting_review_status: "confirmed", deposit_collected: 750, deposit_returned: 0 });
  const monthlyResult = calc({ rentals: [monthly], rentalValue: (booking) => dashboardRentalValue(booking, () => 4950) });
  assert.equal(monthlyResult.earnedCents, 495_000);

  const renterDirectInsurance = rental({ identification: 19, start_date: "2026-12-01", end_date: "2027-01-01", insurance_responsibility: "renter", direct_total_income: 1300 });
  const insuranceResult = calc({ rentals: [renterDirectInsurance], rentalValue: (booking) => dashboardRentalValue(booking, () => booking.direct_total_income) });
  assert.equal(insuranceResult.earnedCents, 130_000);
});

test("November 2026 dashboard rental revenue reconciles to 2574.43 without double deposit deductions", () => {
  const bookings = [
    rental({ identification: 16, start_date: "2026-11-02", end_date: "2026-11-03", deposit_collected: 750, deposit_returned: 720.02 }),
    rental({ identification: 17, start_date: "2026-11-06", end_date: "2026-11-10", deposit_collected: 750, deposit_returned: 600 }),
    rental({ identification: 18, start_date: "2026-11-15", end_date: "2026-11-30", deposit_collected: 750, deposit_returned: 622.6 }),
    rental({ identification: 19, start_date: "2026-11-20", end_date: "2027-01-20", direct_total_income: 1300 }),
    rental({ identification: 20, rental_type: "monthly", start_date: "2026-12-01", end_date: "2027-03-01", accounting_review_status: "confirmed" }),
  ];
  const revenue = new Map([[16, 175], [17, 715], [18, 1450], [19, 1300], [20, 4950]]);
  const result = calc({ rentals: bookings, period: "2026-11", today: "2026-12-05", rentalValue: (booking) => dashboardRentalValue(booking, () => revenue.get(booking.identification) || 0) });
  assert.equal(result.earnedCents, 257_443);
});

test("revenue from a rental spanning two months is allocated only to service days in each month", () => {
  const spanning = rental({ start_date: "2026-11-20", end_date: "2026-12-20", direct_total_income: 1300, deposit_collected: 500, deposit_returned: 0 });
  const revenue = (booking: Rental) => dashboardRentalValue(booking, () => booking.direct_total_income);
  const november = calc({ rentals: [spanning], period: "2026-11", today: "2026-12-05", rentalValue: revenue });
  const december = calc({ rentals: [spanning], period: "2026-12", today: "2026-12-31", rentalValue: revenue });
  assert.equal(november.earnedCents, 47_667);
  assert.equal(december.earnedCents, 82_333);
});

test("a mid-rental vehicle switch allocates revenue to each vehicle by assigned service days", () => {
  const switched = rental({ vehicle_assignments_json: JSON.stringify([
    { vehicle_identification: 1, start_date: "2026-12-15", end_date: "2026-12-25" },
    { vehicle_identification: 2, start_date: "2026-12-25", end_date: "2027-01-14" },
  ]) });
  const result = calc({ rentals: [switched], cars: [car(1), car(2)], period: "2026-12", today: "2026-12-31" });
  assert.equal(result.earnedCents, 102_000);
  assert.equal(result.vehicleEconomics.find((row) => row.car.identification === 1)?.revenueCents, 60_000);
  assert.equal(result.vehicleEconomics.find((row) => row.car.identification === 2)?.revenueCents, 42_000);
});

test("posted recognition remains separated by vehicle when a switch has multiple same-month rows", () => {
  const switched = rental({ start_date: "2026-12-15", end_date: "2026-12-25", direct_total_income: 1800,
    vehicle_assignments_json: JSON.stringify([
      { vehicle_identification: 1, start_date: "2026-12-15", end_date: "2026-12-20" },
      { vehicle_identification: 2, start_date: "2026-12-20", end_date: "2026-12-25" },
    ]) });
  const recognized = [
    { rental_identification: 1, vehicle_identification: 1, month: "2026-12", revenue_cents: 60_000 },
    { rental_identification: 1, vehicle_identification: 2, month: "2026-12", revenue_cents: 120_000 },
  ];
  const fleet = calc({ rentals: [switched], cars: [car(1), car(2)], recognized, period: "2026-12", today: "2026-12-24" });
  const first = calc({ rentals: [switched], cars: [car(1), car(2)], recognized, period: "2026-12", today: "2026-12-24", vehicleFilter: "1" });
  const second = calc({ rentals: [switched], cars: [car(1), car(2)], recognized, period: "2026-12", today: "2026-12-24", vehicleFilter: "2" });
  assert.equal(fleet.earnedCents, 180_000);
  assert.equal(first.earnedCents, 60_000);
  assert.equal(second.earnedCents, 120_000);
});

test("vehicle cash includes receipts received during the period for future service", () => {
  const future = rental({ identification: 71, start_date: "2027-01-10", end_date: "2027-01-20", direct_total_income: 600 });
  const receipt = tx("rental_receipt", 60_000, "rental", 71, { transaction_date: "2026-12-24" });
  const result = calc({ rentals: [future], transactions: [receipt], period: "2026-12", today: "2026-12-24", vehicleFilter: "1" });
  assert.equal(result.rentalCount, 0);
  assert.equal(result.rentalCollected, 60_000);
});

test("switched rental kilometres reconcile once across assignment segments", () => {
  const switched = rental({ start_date: "2026-12-01", end_date: "2026-12-11", start_km: 1000, end_km: 2000,
    vehicle_assignments_json: JSON.stringify([
      { vehicle_identification: 1, start_date: "2026-12-01", end_date: "2026-12-05" },
      { vehicle_identification: 2, start_date: "2026-12-05", end_date: "2026-12-11" },
    ]) });
  const result = calc({ rentals: [switched], cars: [car(1), car(2)], period: "all", today: "2026-12-31" });
  assert.equal(result.rentalKm, 1000);
  assert.equal(result.vehicleEconomics.reduce((sum, row: any) => sum + row.revenueCents, 0), result.earnedCents);
});

test("fleet and vehicle economics reconcile across a swap and month boundary without reallocating vehicle costs or fleet cash", () => {
  const cars = [
    { ...car(1), depreciation_per_km: 0.15 },
    { ...car(2), depreciation_per_km: 0.25 },
  ];
  const switched = rental({
    start_date: "2026-12-15", end_date: "2027-01-14", direct_total_income: 1800,
    manually_entered_total_kilometres: 900,
    vehicle_assignments_json: JSON.stringify([
      { vehicle_identification: 1, start_date: "2026-12-15", end_date: "2026-12-25", kilometres: 300 },
      { vehicle_identification: 2, start_date: "2026-12-25", end_date: "2027-01-14", kilometres: 600 },
    ]),
  });
  const expenses = [
    expense({ identification: 1, vehicle_identification: 1, date: "2026-12-20", incurred_date: "2026-12-20", amount: 75 }),
    expense({ identification: 2, vehicle_identification: 2, date: "2027-01-03", incurred_date: "2027-01-03", amount: 125 }),
    expense({ identification: 3, vehicle_identification: null, date: "2026-12-21", incurred_date: "2026-12-21", amount: 50 }),
  ];
  const revenue = (booking: Rental) => dashboardRentalValue(booking, () => booking.direct_total_income);

  for (const period of ["2026-12", "2027-01"]) {
    const fleet = calc({ rentals: [switched], cars, expenses, period, today: "2027-01-31", rentalValue: revenue });
    const vehicleResults = cars.map((vehicle) => calc({
      rentals: [switched], cars, expenses, period, today: "2027-01-31", vehicleFilter: String(vehicle.identification), rentalValue: revenue,
    }));
    assert.equal(vehicleResults.reduce((sum, result) => sum + result.earnedCents, 0), fleet.earnedCents);
    assert.equal(vehicleResults.reduce((sum, result) => sum + result.rentalKm, 0), fleet.rentalKm);
    assert.equal(vehicleResults.reduce((sum, result) => sum + result.depreciationCents, 0), fleet.depreciationCents);
    assert.equal(vehicleResults.reduce((sum, result) => sum + result.operatingExpenseCents, 0), fleet.operatingExpenseCents - (period === "2026-12" ? 5_000 : 0));
    assert.ok(vehicleResults.every((result) => result.rentalCollectedCents === 0 && result.netCashFlowCents === null));
  }
});

test("dashboard flags segment mileage totals that disagree with the rental total without changing recorded readings", () => {
  const switched = rental({ start_date: "2026-12-01", end_date: "2026-12-11", manually_entered_total_kilometres: 1000,
    vehicle_assignments_json: JSON.stringify([
      { vehicle_identification: 1, start_date: "2026-12-01", end_date: "2026-12-05", kilometres: 400 },
      { vehicle_identification: 2, start_date: "2026-12-05", end_date: "2026-12-11", kilometres: 650 },
    ]) });
  const result = calc({ rentals: [switched], cars: [car(1), car(2)], period: "all" });
  assert.equal(result.rentalKm, 1050);
  assert.equal(result.assignmentMileageReviewRows.length, 1);
  assert.equal(result.assignmentMileageReviewRows[0].rental_identification, switched.identification);
  assert.equal(result.assignmentMileageReviewRows[0].source_kilometres, 1000);
  assert.equal(result.assignmentMileageReviewRows[0].assigned_kilometres, 1050);
  assert.equal(result.assignmentMileageReviewRows[0].discrepancy_kilometres, 50);
  assert.equal(result.assignmentMileageReviewRows[0].has_estimated_mileage, false);
});

test("invalid assignment timelines are surfaced and excluded instead of falling back to the base vehicle", () => {
  const switched = rental({ vehicle_assignments_json: JSON.stringify([
    { vehicle_identification: 1, start_date: "2026-12-15", end_date: "2026-12-20" },
    { vehicle_identification: 2, start_date: "2026-12-21", end_date: "2027-01-14" },
  ]) });
  const result = calc({ rentals: [switched], cars: [car(1), car(2)] });
  assert.equal(result.assignmentReviewRows.length, 1);
  assert.equal(result.earnedCents, 0);
  assert.equal(result.unallocatedAssignmentRevenueCents, 180_000);
});

test("vehicle assignments reject overlap, gaps, invalid vehicles, and impossible dates", () => {
  const base = rental({ start_date: "2026-12-01", end_date: "2026-12-11" });
  const vehicles = new Set([1, 2]);
  assert.equal(validateVehicleAssignments(base, [{ vehicle_identification: 1, start_date: "2026-12-01", end_date: "2026-12-06" }, { vehicle_identification: 2, start_date: "2026-12-05", end_date: "2026-12-11" }], vehicles).valid, false);
  assert.equal(validateVehicleAssignments(base, [{ vehicle_identification: 1, start_date: "2026-12-01", end_date: "2026-12-05" }, { vehicle_identification: 2, start_date: "2026-12-06", end_date: "2026-12-11" }], vehicles).valid, false);
  assert.equal(validateVehicleAssignments(base, [{ vehicle_identification: 99, start_date: "2026-12-01", end_date: "2026-12-11" }], vehicles).valid, false);
  assert.equal(validateVehicleAssignments(base, "not-json", vehicles).valid, false);
  assert.equal(validateVehicleAssignments(base, [{ vehicle_identification: 1, start_date: "2026-02-31", end_date: "2026-03-11" }], vehicles).valid, false);
});

test("recognizes only service days in each month, including active rentals", () => {
  const december = calc({ period: "2026-12", today: "2026-12-31" });
  assert.equal(december.bookedCents, 102_000);
  assert.equal(december.earnedCents, 102_000);
  const january = calc({ period: "2027-01", today: "2027-01-07" });
  assert.equal(january.bookedCents, 78_000);
  assert.equal(january.earnedCents, 42_000);
});

test("same-day rental remains a one-day booking and earns on its service date", () => {
  const result = calc({ rentals: [rental({ start_date: "2026-12-20", end_date: "2026-12-20", direct_total_income: 100 })], today: "2026-12-20" });
  assert.equal(result.bookedRentalDays, 1);
  assert.equal(result.earnedCents, 10_000);
  assert.equal(result.activeCount, 1);
});

test("posted rental recognition is authoritative when current contract terms have later adjustments", () => {
  const result = calc({ rentals: [rental({ direct_total_income: 3000 })], recognized: [
    { rental_identification: 1, vehicle_identification: 1, month: "2026-12", revenue_cents: 99_000 },
  ] });
  assert.equal(result.earnedCents, 99_000);
  assert.equal(result.activeRentalRows[0].earnedCents, 99_000);
  assert.equal(result.activeRentalRows[0].remainingCents, 201_000);
});

test("active and completed rentals share one revenue allocation without future earnings", () => {
  const active = calc({ today: "2026-12-20" });
  assert.equal(active.activeCount, 1);
  assert.equal(active.earnedCents, 36_000);
  const completed = calc({ today: "2027-02-01", period: "2027-01" });
  assert.equal(completed.activeCount, 0);
  assert.equal(completed.earnedCents, 78_000);
});

test("cash receipts, partial payments, refunds, deposits, and receivables stay distinct", () => {
  const r = rental({ deposit_collected: 300, direct_total_income: 1800 });
  const result = calc({ rentals: [r], transactions: [
    tx("rental_receipt", 50_000, "rental", 1), tx("rental_refund", 5_000, "rental", 1),
    tx("deposit_receipt", 30_000, "rental", 1),
  ] });
  assert.equal(result.rentalCollected, 45_000);
  assert.equal(result.deposits, 30_000);
  assert.equal(result.outstandingCents, 135_000);
  assert.equal(result.earnedUnpaidCents, 57_000);
});

test("unpaid, fully paid, cancelled and extended records reconcile from booking terms", () => {
  const unpaid = calc({ transactions: [] });
  assert.equal(unpaid.rentalCollected, 0);
  assert.equal(unpaid.outstandingCents, 180_000);
  const paid = calc({ transactions: [tx("rental_receipt", 180_000, "rental", 1)] });
  assert.equal(paid.outstandingCents, 0);
  const cancelled = calc({ cancelled: [1] });
  assert.equal(cancelled.bookedCents, 0);
  assert.equal(cancelled.earnedCents, 0);
  const extended = calc({ rentals: [rental({ end_date: "2027-01-31", direct_total_income: 2820 })], period: "2027-01", today: "2027-01-31" });
  assert.equal(extended.bookedCents, 180_000);
  assert.equal(extended.earnedCents, 180_000);
});

test("multiple vehicles calculate utilization over available fleet-days", () => {
  const secondCar = car(2);
  const secondBooking = rental({ identification: 2, vehicle_identification: 2, start_date: "2026-12-01", end_date: "2026-12-11", direct_total_income: 600 });
  const result = calc({ cars: [car(), secondCar], rentals: [rental(), secondBooking], today: "2026-12-31" });
  assert.equal(result.bookedRentalDays, 27);
  assert.equal(result.vehicleDays, 62);
  assert.equal(result.utilization, 27 / 62);
});

test("utilization excludes active availability-block days without double-counting booked dates", () => {
  const block = (identification: number, start_date: string, end_date: string, status: "active" | "cancelled" = "active"): FleetAvailabilityBlock => ({
    identification, vehicle_identification: 1, block_type: "maintenance", start_date, end_date, title: "Service", notes: "", status,
  });
  const result = calc({ period: "2026-12", today: "2026-12-31", rentals: [rental({ start_date: "2026-12-01", end_date: "2026-12-11" })], availabilityBlocks: [
    block(1, "2026-12-05", "2026-12-08"), block(2, "2026-12-15", "2026-12-18"), block(3, "2026-12-20", "2026-12-25", "cancelled"),
  ] });
  assert.equal(result.vehicleDays, 31);
  assert.equal(result.blockedVehicleDays, 3);
  assert.equal(result.availableVehicleDays, 28);
  assert.equal(result.occupiedRentalDays, 10);
  assert.equal(result.utilization, 10 / 28);
});

test("confirmed future revenue follows selected periods and assignment service days", () => {
  const switched = rental({ identification: 40, start_date: "2026-12-15", end_date: "2027-01-14", direct_total_income: 1800,
    accounting_review_status: "confirmed", vehicle_assignments_json: JSON.stringify([
      { vehicle_identification: 1, start_date: "2026-12-15", end_date: "2026-12-25" },
      { vehicle_identification: 2, start_date: "2026-12-25", end_date: "2027-01-14" },
    ]) });
  const sameDay = rental({ identification: 41, start_date: "2026-12-21", end_date: "2026-12-21", direct_total_income: 100, accounting_review_status: "confirmed" });
  const rentals = [switched, sameDay];
  const december = calc({ rentals, cars: [car(1), car(2)], period: "2026-12", today: "2026-12-20" });
  const january = calc({ rentals: [switched], cars: [car(1), car(2)], period: "2027-01", today: "2026-12-20" });
  const allFuture = calc({ rentals: [switched], cars: [car(1), car(2)], period: "all", today: "2026-12-20" });
  const firstVehicle = calc({ rentals: [switched], cars: [car(1), car(2)], period: "all", today: "2026-12-20", vehicleFilter: "1" });
  const secondVehicle = calc({ rentals: [switched], cars: [car(1), car(2)], period: "all", today: "2026-12-20", vehicleFilter: "2" });
  assert.equal(december.confirmedFutureRevenueCents, 76_000);
  assert.equal(january.confirmedFutureRevenueCents, 78_000);
  assert.equal(allFuture.confirmedFutureRevenueCents, 144_000);
  assert.equal(december.forecastRevenueCents, 144_000);
  assert.equal(firstVehicle.confirmedFutureRevenueCents, 24_000);
  assert.equal(secondVehicle.confirmedFutureRevenueCents, 120_000);
  assert.equal(firstVehicle.confirmedFutureRevenueCents + secondVehicle.confirmedFutureRevenueCents, allFuture.confirmedFutureRevenueCents);
  assert.equal(firstVehicle.forecastRevenueCents + secondVehicle.forecastRevenueCents, allFuture.forecastRevenueCents);
  const datedPlan={rental_identification:40,due_date:"2027-01-01",amount_cents:180_000,paid_cents:0,status:"scheduled"};
  const fleetCollections=calc({rentals:[switched],cars:[car(1),car(2)],today:"2026-12-20",period:"all",rentalInstallments:[datedPlan]});
  const firstCollections=calc({rentals:[switched],cars:[car(1),car(2)],today:"2026-12-20",period:"all",vehicleFilter:"1",rentalInstallments:[datedPlan]});
  const secondCollections=calc({rentals:[switched],cars:[car(1),car(2)],today:"2026-12-20",period:"all",vehicleFilter:"2",rentalInstallments:[datedPlan]});
  assert.equal(fleetCollections.forecastDatedRentalCollectionsCents,180_000);
  assert.equal(firstCollections.forecastDatedRentalCollectionsCents,60_000);
  assert.equal(secondCollections.forecastDatedRentalCollectionsCents,120_000);
});

test("synthetic monthly vehicle switch reports preserve a full calendar-month rental installment", () => {
  const switched = rental({ identification: 44, rental_type: "monthly", vehicle_identification: 1,
    start_date: "2025-12-01", end_date: "2026-03-01", monthly_rate: 1600, direct_total_income: 0,
    contract_amount_cents: 480000, revenue_allocation_method: "calendar_month", accounting_review_status: "confirmed", vehicle_assignments_json: JSON.stringify([
      { vehicle_identification: 1, start_date: "2025-12-01", end_date: "2025-12-18" },
      { vehicle_identification: 4, start_date: "2025-12-18", end_date: "2026-03-01" },
    ]) });
  const january = calc({ rentals: [switched], cars: [car(1), car(4)], period: "2026-01", today: "2025-11-27",
    vehicleFilter: "4", rentalValue: (item) => Number(item.contract_amount_cents || 0) / 100 });
  const decemberOldVehicle = calc({ rentals: [switched], cars: [car(1), car(4)], period: "2025-12", today: "2025-11-27",
    vehicleFilter: "1", rentalValue: (item) => Number(item.contract_amount_cents || 0) / 100 });
  const decemberReplacement = calc({ rentals: [switched], cars: [car(1), car(4)], period: "2025-12", today: "2025-11-27",
    vehicleFilter: "4", rentalValue: (item) => Number(item.contract_amount_cents || 0) / 100 });
  assert.equal(january.bookedCents, 160000);
  assert.equal(january.confirmedFutureRevenueCents, 160000);
  assert.equal(decemberOldVehicle.bookedCents, 87742);
  assert.equal(decemberReplacement.bookedCents, 72258);
});

test("confirmed but unreconciled rental receipts clear renter-facing balances without creating cash",()=>{
  const booking=rental({identification:52,start_date:"2026-12-22",end_date:"2027-01-05",direct_total_income:1610,accounting_review_status:"confirmed"});
  const result=calc({rentals:[booking],period:"2026-12",today:"2026-12-25",confirmedRentalReceipts:[
    {reconciliation_identification:9,rental_identification:52,confirmation_type:"payment_amount",payment_type:"rental_receipt",amount_cents:161000,status:"confirmed_unreconciled",applies_to_reconciliation_identification:null},
  ]});
  assert.equal(result.activeRentalRows[0].confirmedCents,161000);
  assert.equal(result.activeRentalRows[0].collectedCents,0,"a confirmation is not posted cash");
  assert.equal(result.activeRentalRows[0].outstandingCents,0,"confirmed payment must not appear unpaid to the renter");
  assert.equal(result.outstandingCents,0);
  assert.equal(result.rentalCollectedCents,0);
});

test("30-day forecast includes configured vehicle insurance once across a month boundary and by owner vehicle", () => {
  const firstCar = { ...car(1), loan_first_payment_date: "2026-12-25", loan_lender: "Test lender" };
  const secondCar = { ...car(2), loan_first_payment_date: "2026-12-25", loan_lender: "Test lender" };
  const expenses = [
    expense({ identification: 1, vehicle_identification: 1, amount: 310, category: "Insurance", recurring_monthly: 1 }),
    expense({ identification: 2, vehicle_identification: 1, amount: 100, category: "Repairs", recurring_monthly: 1 }),
    expense({ identification: 3, vehicle_identification: 2, amount: 620, category: "Insurance premium", recurring_monthly: 1 }),
  ];
  const insuranceCostForMonth = (vehicle: Car) => vehicle.identification === 1 ? 310 : 620;
  const options = { cars: [firstCar, secondCar], rentals: [], expenses, period: "2026-12", today: "2026-12-20",
    insuranceCostForMonth: (vehicle: Car) => insuranceCostForMonth(vehicle) };
  const fleet = calc(options);
  const firstVehicle = calc({ ...options, vehicleFilter: "1" });
  const secondVehicle = calc({ ...options, vehicleFilter: "2" });

  assert.equal(fleet.forecastExpenseCents, 99_677, "the 30-day rolling window prorates recurring repairs across its calendar-month boundary");
  assert.equal(firstVehicle.forecastExpenseCents, 39_677, "vehicle 1 keeps its $300 forecast insurance and prorated recurring repairs");
  assert.equal(secondVehicle.forecastExpenseCents, 60_000, "vehicle 2 keeps its $600 forecast insurance");
  assert.equal(firstVehicle.forecastExpenseCents + secondVehicle.forecastExpenseCents, fleet.forecastExpenseCents);
  assert.equal(fleet.forecastOperatingProfitCents, -99_677, "forecast operating profit includes prorated recurring costs and insurance");
  assert.equal(fleet.forecastCashFlowCents, null, "earned service revenue is not presented as forecast cash receipts");
});

test("dashboard P&L uses complete insurance breakdown and renter coverage without duplicating expense rows", () => {
  const vehicle = car(1);
  const premiums = [
    { vehicle_identification: 1, coverage_type: "regular" as const, effective_start: "2026-12-01", effective_end: null, actual_monthly_premium_cents: 10_000 },
    { vehicle_identification: 1, coverage_type: "pd_protect" as const, effective_start: "2026-12-01", effective_end: null,
      actual_monthly_premium_cents: 7_805, monthly_installment_cents: 7_805 },
  ];
  const coverage = [{ vehicle_identification: 1, period_start: "2026-12-01", period_end: "2026-12-31", responsibility: "renter", amount_cents: 10_000 }];
  const expenses = [expense({ identification: 70, vehicle_identification: 1, category: "Insurance", amount: 100, recurring_monthly: 1 })];
  const result = calc({ cars: [vehicle], rentals: [], expenses, period: "2026-12", today: "2026-12-31", insurancePremiums: premiums,
    insuranceBreakdownForDateRange: (selectedCar, startDate, endDate) => insuranceBreakdownForDateRange({ car: selectedCar, startDate, endDate, premiums, records: coverage, expenses }) });

  assert.equal(result.expenseGroupsCents.insurance, 17_805, "regular and PD Protect gross costs are both included once");
  assert.equal(result.insuranceReimbursementsCents, 10_000, "renter coverage is shown as a contractual credit, not cash");
  assert.equal(result.operatingExpenseCents, 7_805, "owner insurance cost remains after coverage");
  assert.equal(result.vehicleEconomics[0].netOperatingResultCents, -7_805, "vehicle result uses net insurance cost");
});

test("recurring insurance is counted once in vehicle economics and recorded renter coverage stays in all-time P&L", () => {
  const recurring = expense({ identification: 71, vehicle_identification: 1, category: "Insurance", amount: 100,
    recurring_monthly: 1, recurring_start_date: "2026-12-01", recurring_end_date: "2026-12-31" });
  const oneTime = expense({ identification: 72, vehicle_identification: 1, category: "Insurance", amount: 25, date: "2026-12-20", incurred_date: "2026-12-20" });
  const coverage = [{ vehicle_identification: 1, period_start: "2026-12-01", period_end: "2026-12-31", responsibility: "renter", amount_cents: 10_000 }];
  const expenses = [recurring, oneTime];
  const selectedPeriod = calc({ cars: [car(1)], rentals: [], expenses, period: "2026-12", today: "2026-12-31",
    insuranceBreakdownForDateRange: (selectedCar, startDate, endDate) => insuranceBreakdownForDateRange({ car: selectedCar, startDate, endDate, records: coverage, expenses }) });
  assert.equal(selectedPeriod.operatingExpensesGrossCents, 20_305, "recurring and one-time recorded insurance plus PD Protect planning fallback are each included once");
  assert.equal(selectedPeriod.vehicleEconomics[0].netOperatingResultCents, -10_305, "vehicle result applies renter coverage once and does not duplicate the insurance records");

  const allTime = calc({ cars: [car(1)], rentals: [], expenses, period: "all", today: "2026-12-31",
    insuranceBreakdownForDateRange: (selectedCar, startDate, endDate) => insuranceBreakdownForDateRange({ car: selectedCar, startDate, endDate, records: coverage, expenses }) });
  assert.equal(allTime.operatingExpensesGrossCents, 12_500, "all-time costs use recorded recurring and one-time insurance without retroactively adding planning defaults");
  assert.equal(allTime.insuranceReimbursementsCents, 10_000, "all-time contractual coverage offsets only recorded regular insurance costs");
});

test("forecast operating expense excludes debt and capital records and respects recurring start/end dates", () => {
  const expenses = [
    expense({ identification: 31, category: "Finance payment — principal", treatment: "loan_principal", amount: 500, recurring_monthly: 1 }),
    expense({ identification: 32, category: "Finance payment — interest", treatment: "operating", amount: 80, recurring_monthly: 1 }),
    expense({ identification: 33, category: "Vehicle purchase", treatment: "capital", amount: 900, recurring_monthly: 1 }),
    expense({ identification: 34, category: "Repairs", amount: 200, recurring_monthly: 1, date: "2026-04-01", recurring_start_date: null, recurring_end_date: null }),
    expense({ identification: 35, category: "Repairs", amount: 300, recurring_monthly: 1, date: "2027-02-01", recurring_start_date: null, recurring_end_date: null }),
    expense({ identification: 36, category: "Repairs", amount: 50, recurring_monthly: 1, date: "2026-03-01", recurring_start_date: "2026-03-01", recurring_end_date: "2026-03-31" }),
  ];
  const result = calc({ expenses, rentals: [], today: "2026-12-24" });
  assert.equal(result.forecastExpenseCents, 19_355, "the recurring repair is prorated across the 30-day window");
  assert.equal(result.forecastLoanPaymentCents, 50_000);
  assert.equal(result.forecastCashFlowCents, null);
});

test("dated contractual loan installments remain visible when loan balances are unknown", () => {
  const cars = [
    { ...car(1), loan_monthly_payment: 661, loan_first_payment_date: "2026-05-05", loan_balance_effective_date: "2026-11-30" },
    { ...car(2), loan_monthly_payment: 644.48, loan_first_payment_date: "2026-12-18", loan_current_balance: 0 },
    { ...car(3), loan_monthly_payment: 653.54, loan_first_payment_date: "2027-01-16", loan_current_balance: 0 },
    { ...car(4), loan_monthly_payment: 643.69, loan_first_payment_date: "2027-01-17", loan_current_balance: 0 },
  ];
  const result = calc({ cars, rentals: [], today: "2026-12-24" });
  assert.equal(result.forecastLoanPaymentCents, 260_271);
  assert.equal(result.forecastLoanPaymentUncertainCents, 260_271);
  assert.equal(result.forecastLoanPaymentBalanceUncertainCents, 260_271);
  assert.equal(result.forecastLoanPaymentDateUncertainCents, 0);
  assert.equal(result.forecastInterestUncertainVehicleCount, 4);
  assert.equal(result.forecastProfitAfterInterestCents, null);
  assert.equal(result.forecastLoanPaymentSchedule.length, 4);
  const undated = calc({ cars: [{ ...car(6), loan_monthly_payment: 275, loan_current_balance: 1_000 }], rentals: [], today: "2026-12-24" });
  assert.equal(undated.forecastLoanPaymentCents, 27_500);
  assert.equal(undated.forecastLoanPaymentBalanceUncertainCents, 27_500);
  assert.equal(undated.forecastLoanPaymentDateUncertainCents, 27_500);
  assert.equal(undated.forecastUndatedObligationsCents, 27_500, "a loan with no supported due date remains visible among undated obligations");
  assert.deepEqual(undated.forecastLoanPaymentSchedule, [{ vehicle_identification: 6, date: "", amount_cents: 27_500, balance_unverified: true, date_unverified: true }]);
  const paidOff = calc({ cars: [{ ...car(5), loan_monthly_payment: 500, loan_current_balance: 0, loan_balance_effective_date: "2026-12-24" }], rentals: [], today: "2026-12-24" });
  assert.deepEqual(paidOff.forecastLoanPaymentSchedule, []);
});

test("contract schedules provide a provisional interest and principal estimate without recording scheduled payments",()=>{
  const cars=[
    {...car(1),loan_original_amount:52726.42,loan_annual_interest_rate:4.74,loan_term_months:96,loan_start_date:"2026-04-05",loan_first_payment_date:"2026-05-05",loan_current_balance:50240,loan_balance_effective_date:"2026-11-30",loan_monthly_payment:661,loan_interest_method:"daily_actual_actual"},
    {...car(2),loan_original_amount:50318.42,loan_annual_interest_rate:5.31,loan_term_months:96,loan_start_date:"2026-12-18",loan_first_payment_date:"2026-12-18",loan_current_balance:0,loan_monthly_payment:644.48,loan_interest_method:"Daily simple interest, actual/365 or 366; interest first, then principal"},
    {...car(3),loan_original_amount:50913.72,loan_annual_interest_rate:5.37,loan_term_months:96,loan_start_date:"2026-12-17",loan_first_payment_date:"2027-01-16",loan_current_balance:0,loan_monthly_payment:653.54,loan_interest_method:"fixed_monthly_in_arrears"},
    {...car(4),loan_original_amount:50219.15,loan_annual_interest_rate:5.33,loan_term_months:96,loan_start_date:"2026-12-18",loan_first_payment_date:"2027-01-17",loan_current_balance:0,loan_monthly_payment:643.69,loan_interest_method:"daily_actual_365"},
  ];
  const result=calc({cars,rentals:[],expenses:[],today:"2026-12-25",period:"2027-01"});
  assert.equal(result.forecastLoanPaymentCents,260271);
  assert.equal(result.forecastInterestCents,87449,"interest uses Grey's Nov 30 balance through the Dec 5 schedule date, then the next-period estimate");
  assert.equal(result.forecastEstimatedPrincipalCents,172822);
  assert.equal(result.forecastInterestUncertainVehicleCount,4,"all four balances are estimates rather than lender-confirmed figures");
  assert.equal(result.forecastInterestUnavailableVehicleCount,0,"original principal, rate, term and payment dates support provisional interest estimates");
  assert.equal(result.forecastProfitAfterInterestCents,-87449);
  assert.equal(result.principalPaidCents,0,"the projected principal component is not recorded as a paid transaction");
  assert.equal(result.forecastLoanBalanceEstimates.reduce((sum:any,row:any)=>sum+row.estimated_interest_cents,0),87449);
  assert.equal(result.forecastLoanBalanceEstimates[0].starting_balance_cents,4961162,"Grey is projected from its November 30 balance through the dated December installment");
  assert.equal(result.forecastLoanBalanceEstimates[0].source_balance_effective_date,"2026-11-30");
  assert.equal(result.forecastLoanBalanceEstimates[0].balance_uncertain,true,"the stored legacy balance is not lender-reconciled");
  assert.match(result.forecastLoanBalanceEstimates[1].schedule_assumption_note,/First due date matches the loan start date/);
});

test("dated rental collection forecast excludes prepaid and confirmed receipt amounts",()=>{
  const result=calc({cars:[car(1)],rentals:[],expenses:[],today:"2026-12-25",period:"2027-01",
    rentalInstallments:[
      {rental_identification:20,due_date:"2027-01-01",amount_cents:165000,paid_cents:165000,status:"paid"},
      {rental_identification:21,due_date:"2027-01-01",amount_cents:290000,paid_cents:0,status:"scheduled"},
      {rental_identification:22,due_date:"2027-01-03",amount_cents:100000,paid_cents:0,status:"scheduled"},
    ],
    rentalBalances:[{rental_identification:20,remaining_balance_cents:0,contract_amount_cents:495000,installment_count:3}],
    confirmedRentalReceipts:[{reconciliation_identification:1,rental_identification:21,amount_cents:290000,status:"confirmed_unreconciled",clearing_status:"awaiting_bank"}],
  });
  assert.equal(result.forecastDatedRentalCollectionsCents,100000,"only the unpaid due amount without a confirmed receipt is projected for collection");
  assert.equal(result.forecastConfirmedReceiptsAwaitingBankCents,290000);
  assert.equal(result.forecastDatedCashFlowCents,100000-result.forecastDatedLoanPaymentsCents);
});

test("overdue unpaid renter installments remain visible as overdue and undated collections",()=>{
  const result=calc({cars:[car(1)],rentals:[],expenses:[],today:"2026-12-25",period:"2027-01",
    rentalInstallments:[{rental_identification:8,due_date:"2026-12-01",amount_cents:12345,paid_cents:0,status:"overdue"}],
  });
  assert.equal(result.forecastOverdueRentalCollectionsCents,12345);
  assert.equal(result.forecastUndatedCollectionsCents,12345);
});

test("rolling revenue forecast separates confirmed bookings from conditional unconfirmed bookings",()=>{
  const result=calc({cars:[car(1)],today:"2026-12-20",rentals:[
    rental({identification:1,start_date:"2026-12-25",end_date:"2026-12-30",direct_total_income:300,accounting_review_status:"confirmed"}),
    rental({identification:2,start_date:"2026-12-25",end_date:"2026-12-30",direct_total_income:200,accounting_review_status:"pending"}),
  ]});
  assert.equal(result.forecastRevenueCents,30000);
  assert.equal(result.forecastUnconfirmedRevenueCents,20000);
});

test("undated insurance reimbursement forecast subtracts paid amounts and preserves explicit business reimbursement balances",()=>{
  const result=calc({cars:[car(1)],rentals:[],expenses:[],today:"2026-12-25",period:"2027-01",
    insuranceRecords:[
      {identification:1,vehicle_identification:1,responsibility:"company",reimbursement_expected_cents:50000,legacy_reimbursement_cents:5000},
      {identification:2,vehicle_identification:1,responsibility:"renter",reimbursement_expected_cents:35301,legacy_reimbursement_cents:0},
      {identification:3,vehicle_identification:1,responsibility:"renter",reimbursement_expected_cents:53703,legacy_reimbursement_cents:0},
    ],
    insuranceReimbursementTransactions:[
      {insurance_identification:1,amount_cents:20000,status:"posted"},
      {insurance_identification:1,amount_cents:10000,status:"void"},
      {insurance_identification:2,amount_cents:35301,status:"posted"},
    ],
  });
  assert.equal(result.forecastOutstandingInsuranceReimbursementsCents,78703,"posted receipts are deducted while the explicit $537.03 owner-confirmed reimbursement remains collectible");
  assert.equal(result.forecastUndatedCollectionsCents,78703,"unpaid explicit reimbursement remains separate from actual cash");
  assert.ok(result.insurancePolicyReviewNotes.some(note=>/payer arrangement must be reconciled/i.test(note)));
});

test("a management balance snapshot replaces same-rental installment forecast balances",()=>{
  const result=calc({cars:[car(1)],rentals:[],expenses:[],today:"2026-12-25",period:"2027-01",
    rentalInstallments:[{rental_identification:19,due_date:"2027-01-05",amount_cents:100000,paid_cents:0,status:"scheduled"}],
    managementBalanceConfirmations:[{identification:3,rental_identification:19,confirmation_type:"balance_due",payment_type:"rental_receipt",amount_cents:79631,status:"confirmed_unreconciled"}],
    confirmedRentalReceipts:[{reconciliation_identification:4,rental_identification:19,confirmation_type:"payment_amount",payment_type:"rental_receipt",amount_cents:25000,status:"confirmed_unreconciled",applies_to_reconciliation_identification:3}],
  });
  assert.equal(result.forecastDatedRentalCollectionsCents,0);
  assert.equal(result.forecastManagementBalanceRemainingCents,54631);
  assert.equal(result.forecastUndatedCollectionsCents,54631,"the snapshot's residual is included once as undated");
});

test("a resolved old management snapshot does not hide a later agreed installment",()=>{
  const result=calc({cars:[car(1)],rentals:[],expenses:[],today:"2026-12-25",period:"2027-01",
    rentalInstallments:[{rental_identification:19,due_date:"2027-01-05",amount_cents:30000,paid_cents:0,status:"scheduled"}],
    managementBalanceConfirmations:[{identification:3,rental_identification:19,confirmation_type:"balance_due",payment_type:"rental_receipt",amount_cents:79631,status:"resolved"}],
  });
  assert.equal(result.forecastDatedRentalCollectionsCents,30000);
  assert.equal(result.forecastUndatedCollectionsCents,0);
});

test("management-balance receipts are not also allocated against a different rental installment",()=>{
  const result=calc({cars:[car(1)],rentals:[],expenses:[],today:"2026-12-25",period:"2027-01",
    rentalInstallments:[{rental_identification:8,due_date:"2027-01-05",amount_cents:100000,paid_cents:0,status:"scheduled"}],
    managementBalanceConfirmations:[{identification:3,rental_identification:19,confirmation_type:"balance_due",payment_type:"rental_receipt",amount_cents:79631,status:"confirmed_unreconciled"}],
    confirmedRentalReceipts:[{reconciliation_identification:4,rental_identification:19,confirmation_type:"payment_amount",payment_type:"rental_receipt",amount_cents:25000,status:"confirmed_unreconciled",applies_to_reconciliation_identification:3}],
  });
  assert.equal(result.forecastDatedRentalCollectionsCents,100000);
  assert.equal(result.forecastManagementBalanceRemainingCents,54631);
  assert.equal(result.forecastUndatedCollectionsCents,54631);
});

test("resolved linked receipts continue reducing an undated management balance forecast",()=>{
  const result=calc({cars:[car(1)],rentals:[],expenses:[],today:"2026-12-25",period:"2027-01",
    managementBalanceConfirmations:[{identification:3,rental_identification:19,confirmation_type:"balance_due",payment_type:"rental_receipt",amount_cents:79631,status:"confirmed_unreconciled"}],
    confirmedRentalReceipts:[{reconciliation_identification:4,rental_identification:19,confirmation_type:"payment_amount",payment_type:"rental_receipt",amount_cents:25000,status:"resolved",applies_to_reconciliation_identification:3}],
  });
  assert.equal(result.forecastManagementBalanceRemainingCents,54631);
  assert.equal(result.forecastUndatedCollectionsCents,54631);
});

test("switched rental cash and receivables are counted once at fleet level", () => {
  const switched = rental({ identification: 44, start_date: "2026-12-15", end_date: "2027-01-14", direct_total_income: 1800,
    accounting_review_status: "confirmed", vehicle_assignments_json: JSON.stringify([
      { vehicle_identification: 1, start_date: "2026-12-15", end_date: "2026-12-25" },
      { vehicle_identification: 2, start_date: "2026-12-25", end_date: "2027-01-14" },
    ]) });
  const result = calc({ rentals: [switched], cars: [car(1), car(2)], today: "2026-12-20", period: "all",
    transactions: [tx("rental_receipt", 50_000, "rental", switched.identification)] });

  assert.equal(result.outstandingCents, 130_000);
  assert.equal(result.earnedUnpaidCents, 0);
  assert.equal(result.futureCents, 130_000);
  assert.equal(result.activeCount, 1);
  assert.equal(result.activeRentalRows.length, 1);
  assert.equal(result.activeRentalRows[0].totalCents, 180_000);
  assert.equal(result.activeRentalRows[0].collectedCents, 50_000);
  assert.equal(result.activeRentalRows[0].outstandingCents, 130_000);
  assert.equal(result.activeRentalRows[0].vehicleLabel, "Car 1, Car 2");
});

test("vehicle-filtered switched rentals show analytical segment cash and contract receivables", () => {
  const switched = rental({ identification: 45, start_date: "2026-12-15", end_date: "2027-01-14", direct_total_income: 1800,
    accounting_review_status: "confirmed", vehicle_assignments_json: JSON.stringify([
      { vehicle_identification: 1, start_date: "2026-12-15", end_date: "2026-12-25" },
      { vehicle_identification: 2, start_date: "2026-12-25", end_date: "2027-01-14" },
    ]) });
  const result = calc({ rentals: [switched], cars: [car(1), car(2)], today: "2026-12-20", period: "all", vehicleFilter: "1",
    transactions: [tx("rental_receipt", 50_000, "rental", switched.identification)] });

  assert.equal(result.activeCount, 1);
  assert.equal(result.activeRentalRows.length, 1);
  assert.equal(result.activeRentalRows[0].totalCents, 60_000);
  assert.equal(result.activeRentalRows[0].collectedCents, 16_667);
  assert.equal(result.activeRentalRows[0].outstandingCents, 43_333);
  assert.equal(result.rentalCollected, 16_667);
  assert.equal(result.outstandingCents, 43_333);
  assert.equal(result.earnedUnpaidCents, 0);
  assert.equal(result.futureCents, 43_333);
  assert.equal(result.netCashFlowCents, null);
});

test("posted switch subtotals drive vehicle revenue and cash allocations when terms exist", () => {
  const switched = rental({ identification: 46, start_date: "2026-12-15", end_date: "2027-01-14", direct_total_income: 1800,
    accounting_review_status: "confirmed", vehicle_assignments_json: JSON.stringify([
      { vehicle_identification: 1, start_date: "2026-12-15", end_date: "2026-12-25" },
      { vehicle_identification: 2, start_date: "2026-12-25", end_date: "2027-01-14" },
    ]) });
  const switchPriceTerms = [{ rental_identification: switched.identification, switch_date: "2026-12-25", original_vehicle_identification: 1,
    replacement_vehicle_identification: 2, original_segment_subtotal_cents: 60_000, replacement_segment_subtotal_cents: 120_000 }];
  const transactions = [tx("rental_receipt", 180_000, "rental", switched.identification)];
  const firstVehicle = calc({ rentals: [switched], cars: [car(1), car(2)], switchPriceTerms, transactions, period: "all", today: "2026-12-20", vehicleFilter: "1" });
  const secondVehicle = calc({ rentals: [switched], cars: [car(1), car(2)], switchPriceTerms, transactions, period: "all", today: "2026-12-20", vehicleFilter: "2" });
  assert.equal(firstVehicle.bookedCents, 60_000);
  assert.equal(secondVehicle.bookedCents, 120_000);
  assert.equal(firstVehicle.rentalCollectedCents, 60_000);
  assert.equal(secondVehicle.rentalCollectedCents, 120_000);
  assert.equal(firstVehicle.bookedCents + secondVehicle.bookedCents, 180_000);
  assert.equal(firstVehicle.rentalCollectedCents + secondVehicle.rentalCollectedCents, 180_000);
});

test("all-time earned revenue estimates missing vehicle and cross-month postings", () => {
  const switched = rental({ identification: 47, start_date: "2026-12-15", end_date: "2027-01-14", direct_total_income: 1800,
    vehicle_assignments_json: JSON.stringify([
      { vehicle_identification: 1, start_date: "2026-12-15", end_date: "2026-12-25" },
      { vehicle_identification: 2, start_date: "2026-12-25", end_date: "2027-01-14" },
    ]) });
  const recognized = [{ rental_identification: switched.identification, vehicle_identification: 1, month: "2026-12", revenue_cents: 60_000,
    posted_through_date: "2026-12-24" }];
  const result = calc({ rentals: [switched], cars: [car(1), car(2)], recognized, period: "all", today: "2027-01-10" });
  assert.equal(result.earnedCents, 162_000, "posted December vehicle revenue and estimated unposted vehicle/month portions are combined");
});

test("future-dated posted recognition is excluded at the Vancouver-local reporting cutoff", () => {
  const booking = rental({ identification: 48, start_date: "2026-12-15", end_date: "2027-01-14", direct_total_income: 1800,
    vehicle_assignments_json: JSON.stringify([{ vehicle_identification: 1, start_date: "2026-12-15", end_date: "2027-01-14" }]) });
  const result = calc({ rentals: [booking], cars: [car(1)], period: "2026-12", today: "2026-12-24",
    recognized: [{ rental_identification: booking.identification, vehicle_identification: 1, month: "2026-12", revenue_cents: 180_000, posted_through_date: "2026-12-25" }] });
  assert.equal(result.earnedCents, 60_000);
});

test("capital improvement cash stays with its recorded vehicle after the rental switches vehicles", () => {
  const switched = rental({ identification: 46, start_date: "2027-01-25", end_date: "2027-02-05", direct_total_income: 1200,
    vehicle_assignments_json: JSON.stringify([
      { vehicle_identification: 1, start_date: "2027-01-25", end_date: "2027-02-01" },
      { vehicle_identification: 2, start_date: "2027-02-01", end_date: "2027-02-05" },
    ]) });
  const improvement = expense({ identification: 46, vehicle_identification: 1, date: "2027-02-03", incurred_date: "2027-02-03",
    category: "Vehicle improvement", amount: 50, treatment: "capital" });
  const payment = tx("expense_payment", 5_000, "expense", improvement.identification, {
    transaction_date: "2027-02-03", vehicle_identification: 1,
    expense_category: "Vehicle improvement", expense_treatment: "capital",
  });
  const options = { rentals: [switched], expenses: [improvement], transactions: [payment], cars: [car(1), car(2)], period: "2027-02", today: "2027-02-28" };
  const fleet = calc(options);
  const originalVehicle = calc({ ...options, vehicleFilter: "1" });
  const rentalVehicle = calc({ ...options, vehicleFilter: "2" });

  assert.equal(fleet.capitalPaidCents, 5_000);
  assert.equal(originalVehicle.capitalPaidCents, 5_000);
  assert.equal(rentalVehicle.capitalPaidCents, 0);
  assert.equal(fleet.operatingExpenseCents, 0, "capital improvements stay outside operating profit");
  assert.equal(fleet.netCashFlowCents, -5_000, "the actual capital payment is included once in fleet cash flow");
});

test("confirmed future revenue excludes canceled and unconfirmed bookings", () => {
  const confirmedShort = rental({ identification: 50, start_date: "2027-01-01", end_date: "2027-01-11", direct_total_income: 1000, accounting_review_status: "confirmed" });
  const unconfirmedShort = rental({ identification: 51, start_date: "2027-01-01", end_date: "2027-01-11", direct_total_income: 2000, accounting_review_status: "unassigned" });
  const canceled = rental({ identification: 52, start_date: "2027-01-01", end_date: "2027-01-11", direct_total_income: 3000, accounting_review_status: "confirmed" });
  const unconfirmedMonthly = rental({ identification: 53, rental_type: "monthly", start_date: "2027-01-01", end_date: "2027-02-01", direct_total_income: 4000, accounting_review_status: "unassigned" });
  const result = calc({ rentals: [confirmedShort, unconfirmedShort, canceled, unconfirmedMonthly], cancelled: [52], period: "2027-01", today: "2026-12-20" });
  assert.equal(result.confirmedFutureRevenueCents, 100_000);
});

test("principal reduces cash flow but not operating profit; incurred and payment dates differ", () => {
  const expenses = [
    expense({ amount: 100, incurred_date: "2026-12-15", treatment: "operating" }),
    expense({ identification: 2, amount: 200, category: "Finance payment — principal", treatment: "loan_principal" }),
    expense({ identification: 3, amount: 30, category: "Finance payment — interest", treatment: "operating" }),
    expense({ identification: 4, amount: 90, date: "2026-11-30", incurred_date: "2026-12-20", treatment: "operating" }),
  ];
  const transactions = [
    tx("expense_payment", 20_000, "expense", 2, { expense_category: "Finance payment — principal", expense_treatment: "loan_principal" }),
    tx("expense_payment", 3_000, "expense", 3, { expense_category: "Finance payment — interest", expense_treatment: "operating" }),
  ];
  const result = calc({ expenses, transactions });
  assert.equal(result.principalPaidCents, 20_000);
  assert.equal(result.operatingExpenseCents, 19_000);
  assert.equal(result.interestExpenseCents, 3_000);
  assert.equal(result.operatingProfitCents, 83_000, "operating profit excludes financing interest");
  assert.equal(result.netCashFlowCents, -23_000);
});

test("effective-dated PD Protect replaces its matching monthly estimate in accrued P&L without booking scheduled cash", () => {
  const syntheticCar = car(1);
  const premium = {
    vehicle_identification: 1,
    effective_start: "2026-12-18",
    effective_end: "2030-12-17",
    coverage_type: "pd_protect" as const,
    actual_monthly_premium_cents: 0,
    total_policy_cost_cents: 286_200,
    financing_term_months: 48,
    total_cost_of_credit_cents: 72_287,
    monthly_installment_cents: 7_521,
  };
  const scheduledEstimate = expense({
    category: "Insurance — PD Protect replacement insurance",
    date: "2026-12-18",
    incurred_date: "2026-12-18",
    amount: 75.21,
    recurring_monthly: 1,
    recurring_start_date: "2026-12-18",
    treatment: "operating",
  });
  const result = calc({
    rentals: [],
    cars: [syntheticCar],
    expenses: [scheduledEstimate],
    period: "2026-12",
    today: "2026-12-31",
    insurancePremiums: [premium],
    insuranceBreakdownForDateRange: (vehicle, startDate, endDate) => insuranceBreakdownForDateRange({
      car: vehicle,
      startDate,
      endDate,
      premiums: [premium],
      expenses: [scheduledEstimate],
    }),
  });
  assert.equal(result.expenseGroupsCents.insurance, 40_755, "the planning fallback applies before the policy effective date, then policy premium accrual replaces it");
  assert.equal(result.interestExpenseCents, 680, "policy financing cost is separate from insurance premium expense");
  assert.equal(result.operatingExpenseCents, 40_755);
  assert.equal(result.forecastInsuranceScheduledCashCents, 7_278, "the 30-day forecast prorates the scheduled installment by January calendar days");
  assert.equal(result.operatingPaidCents, 0, "without a payment transaction, the installment is not actual paid cash");
});

test("a recurring insurance amount is retained before a matching effective policy and replaced only during coverage overlap", () => {
  const recurring = expense({
    category: "Insurance — fixed",
    date: "2026-01-01",
    incurred_date: "2026-01-01",
    amount: 100,
    recurring_monthly: 1,
    recurring_start_date: "2026-01-01",
    recurring_end_date: "2026-12-31",
  });
  const separateRecurring = expense({
    identification: 2,
    category: "Insurance — fixed",
    description: "Separate coverage premium",
    date: "2026-01-01",
    incurred_date: "2026-01-01",
    amount: 50,
    recurring_monthly: 1,
    recurring_start_date: "2026-01-01",
    recurring_end_date: "2026-12-31",
  });
  const premium = {
    vehicle_identification: 1,
    effective_start: "2026-12-18",
    effective_end: "2026-12-31",
    coverage_type: "regular" as const,
    actual_monthly_premium_cents: 10_000,
  };
  const result = calc({
    rentals: [],
    cars: [car(1)],
    expenses: [recurring, separateRecurring],
    period: "all",
    today: "2026-12-31",
    insurancePremiums: [premium],
    insuranceBreakdownForDateRange: (vehicle, startDate, endDate) => insuranceBreakdownForDateRange({
      car: vehicle,
      startDate,
      endDate,
      premiums: [premium],
      expenses: [recurring, separateRecurring],
    }),
  });
  assert.equal(result.expenseGroupsCents.insurance, 180_000, "the matching $100 monthly charge is replaced once and distinct $50 coverage remains");
  assert.equal(result.operatingExpensesGrossCents, 180_000);
});

test("empty rental period still reports incurred expenses and finance cash payments", () => {
  const result = calc({ rentals: [], expenses: [expense({ amount: 80 })], transactions: [tx("expense_payment", 8_000, "expense", 1)], period: "2026-12" });
  assert.equal(result.earnedCents, 0);
  assert.equal(result.operatingExpenseCents, 8_000);
  assert.equal(result.netOperatingResultCents, -8_000);
  assert.equal(result.operatingPaidCents, 8_000);
  assert.equal(result.netCashFlowCents, -8_000);
});

test("shareholder funding is not reported as business cash and insurance reimbursements offset expenses", () => {
  const result = calc({ rentals: [], expenses: [
    expense({ amount: 100 }),
    expense({ identification: 2, amount: 25, category: "Reimbursement — insurance received", treatment: "insurance_reimbursement" }),
  ], transactions: [
    tx("expense_payment", 10_000, "expense", 1, { funding_source: "shareholder" }),
  ] });
  assert.equal(result.operatingExpenseCents, 7_500);
  assert.equal(result.otherRentalIncomeCents, 0);
  assert.equal(result.operatingPaidCents, 0);
  assert.equal(result.netCashFlowCents, 0);
});

test("unpaid legacy finance expenses stay out of profit and posted cash flow", () => {
  const result = calc({ rentals: [], expenses: [expense({ category: "Finance payment — full payment", amount: 500, treatment: "operating" })] });
  assert.equal(result.unclassifiedFinanceCents, 50_000);
  assert.equal(result.operatingExpenseCents, 0);
  assert.equal(result.otherFinancingPaidCents, 0);
  assert.equal(result.netOperatingResultCents, 0);
  assert.equal(result.netCashFlowCents, 0);
});

test("identical recurring insurance rows stay in the dashboard and vehicle totals pending duplicate review", () => {
  const duplicateRows = [
    expense({ identification: 1, category: "Insurance — fixed", description: "Monthly policy", amount: 337.82, recurring_monthly: 1, recurring_start_date: "2026-12-01", recurring_end_date: null }),
    expense({ identification: 2, category: "Insurance — fixed", description: "Monthly policy", amount: 337.82, recurring_monthly: 1, recurring_start_date: "2026-12-01", recurring_end_date: null }),
  ];
  const report = monthlyInsuranceBreakdown({ car: car(), month: "2026-12", expenses: duplicateRows });
  const dashboard = calc({ rentals: [], expenses: duplicateRows });
  assert.equal(report.regularGross, 675.64);
  assert.equal(dashboard.expenseGroupsCents.insurance, 67_564);
  assert.equal(dashboard.operatingExpenseCents, 67_564);
  assert.ok(dashboard.insurancePolicyReviewNotes.some((note) => /remain in totals/i.test(note)));
});

test("two identical insurance expenses with separate posted payments remain in P&L and cash", () => {
  const expenses = [
    expense({ identification: 1, category: "Insurance — fixed", description: "Monthly policy", amount: 337.82, recurring_monthly: 1, recurring_start_date: "2026-12-01", recurring_end_date: null }),
    expense({ identification: 2, category: "Insurance — fixed", description: "Monthly policy", amount: 337.82, recurring_monthly: 1, recurring_start_date: "2026-12-01", recurring_end_date: null }),
  ];
  const payments = [tx("expense_payment", 33_782, "expense", 1, { expense_category: "Insurance — fixed", expense_treatment: "operating" }), tx("expense_payment", 33_782, "expense", 2, { expense_category: "Insurance — fixed", expense_treatment: "operating" })];
  const result = calc({ rentals: [], expenses, transactions: payments });
  assert.equal(result.operatingExpenseCents, 67_564);
  assert.equal(result.operatingPaidCents, 67_564);
  assert.equal(result.netCashFlowCents, -67_564);
});

test("insurance duplicate warning only applies to records overlapping the selected period", () => {
  const oldDuplicateRows = [
    expense({ identification: 10, category: "Insurance — fixed", description: "Old policy", amount: 300, recurring_monthly: 1, recurring_start_date: "2026-01-01", recurring_end_date: "2026-10-31" }),
    expense({ identification: 11, category: "Insurance — fixed", description: "Old policy", amount: 300, recurring_monthly: 1, recurring_start_date: "2026-01-01", recurring_end_date: "2026-10-31" }),
  ];
  const result = calc({ rentals: [], expenses: oldDuplicateRows, period: "2026-12" });
  assert.equal(result.expenseGroupsCents.insurance, 0);
  assert.equal(result.insurancePolicyReviewNotes.some((note) => /identical source details/i.test(note)), false);
});

test("explicit insurance reimbursement balance is forecast even when payer classification conflicts", () => {
  const result = calc({ insuranceRecords: [{ identification: 2, vehicle_identification: 1, responsibility: "renter",
    reimbursement_expected_cents: 53_703, legacy_reimbursement_cents: 0 }], insuranceReimbursementTransactions: [] });
  assert.equal(result.forecastOutstandingInsuranceReimbursementsCents, 53_703);
  assert.equal(result.forecastUndatedCollectionsCents, 53_703);
  assert.ok(result.insurancePolicyReviewNotes.some(note => /payer arrangement must be reconciled/i.test(note)));
});

test("owner-confirmed insurance obligation overrides linked expectation without becoming actual cash or posted AR", () => {
  const result = calc({ insuranceRecords: [{ identification: 2, vehicle_identification: 1, responsibility: "renter",
    reimbursement_expected_cents: 53_703, legacy_reimbursement_cents: 0 }], insuranceReimbursementTransactions: [],
    ownerConfirmedInsuranceReimbursementCollections: [{ identification: 7, insurance_identification: 2, rental_identification: 9,
      vehicle_identification: 1, amount_cents: 53_703, paid_amount_cents: 20_000, remaining_amount_cents: 33_703 }] });
  assert.equal(result.forecastOwnerConfirmedInsuranceReimbursementCents, 33_703);
  assert.equal(result.forecastOutstandingInsuranceReimbursementsCents, 33_703, "the linked insurance expected balance is not forecast a second time");
  assert.equal(result.forecastUndatedCollectionsCents, 33_703);
  assert.equal(result.netCashFlowCents, 0, "forecast obligation is not an actual cash receipt");
  assert.equal(result.insuranceReceipts, 0, "forecast obligation is not an actual insurance receipt");
});

test("fully confirmed-unreconciled owner obligation suppresses legacy forecast without creating cash", () => {
  const result = calc({ insuranceRecords: [{ identification: 2, vehicle_identification: 1, responsibility: "renter",
    reimbursement_expected_cents: 53_703, legacy_reimbursement_cents: 0 }], insuranceReimbursementTransactions: [],
    ownerConfirmedInsuranceReimbursementCollections: [{ identification: 7, insurance_identification: 2, rental_identification: 9,
      vehicle_identification: 1, amount_cents: 53_703, paid_amount_cents: 53_703, remaining_amount_cents: 0 }] });
  assert.equal(result.forecastOwnerConfirmedInsuranceReimbursementCents, 0);
  assert.equal(result.forecastOutstandingInsuranceReimbursementsCents, 0, "zero balance remains authoritative over the old expected amount");
  assert.equal(result.forecastUndatedCollectionsCents, 0);
  assert.equal(result.netCashFlowCents, 0);
  assert.equal(result.insuranceReceipts, 0, "confirmed-unreconciled payment is not treated as posted cash");
});

test("vehicle economics uses statement balances or clearly labelled estimates and never counts schedule dates as payments", () => {
  const financed = (id: number, balance: number, firstDate: string | null, lender: string) => ({
    ...car(id), loan_original_amount: 50_000, loan_current_balance: balance,
    loan_balance_effective_date: null, loan_first_payment_date: firstDate, loan_monthly_payment: 650, loan_lender: lender,
  });
  const id3 = financed(3, 0, "2027-01-16", "RBC");
  const id4 = financed(4, 0, "2027-01-17", "TD Auto Finance");
  const id1 = { ...financed(1, 49_000, null, "Scotiabank"), loan_balance_effective_date: "2026-11-30" };
  const id2 = { ...financed(2, 0, null, ""), loan_start_date: "2026-12-18", loan_agreement_reference: "" };
  const ledger = (id: number, transactions: any[] = [], reconciliations: any[] = []) => ({
    transactions, reconciliations, legacy_expenses: [], documents: [], revisions: [],
  });
  const result = calc({ cars: [id1, id2, id3, id4], rentals: [], expenses: [], transactions: [], today: "2026-12-23", period: "2026-12",
    vehicleLoanLedgers: {
      1: ledger(1), 2: ledger(2, [
        { identification: 20, vehicle_identification: 2, transaction_date: "2026-12-19", transaction_type: "scheduled_payment", principal_cents: 100, interest_cents: 0, fees_cents: 0, expense_identification: null, status: "pending" },
        { identification: 21, vehicle_identification: 2, transaction_date: "2026-12-20", transaction_type: "scheduled_payment", principal_cents: 100, interest_cents: 0, fees_cents: 0, expense_identification: null, status: "void" },
      ]), 3: ledger(3), 4: ledger(4),
    } as any });
  const row = (id: number) => result.vehicleEconomics.find((item) => item.car.identification === id)!;
  assert.equal(row(3).loanBalanceCents, 5_000_000);
  assert.equal(row(3).postedPrincipalPaidCents, 0);
  assert.equal(row(3).inferredPrincipalReductionCents, 0);
  assert.match(row(3).loanBalanceSource, /estimate/);
  assert.match(row(3).loanBalanceSource, /no posted principal transactions or statement/);
  assert.equal(row(4).loanBalanceCents, 5_000_000);
  assert.equal(row(4).postedPrincipalPaidCents, 0);
  assert.equal(row(1).loanBalanceCents, 4_900_000);
  assert.match(row(1).loanBalanceSource, /unverified legacy balance as of 2026-11-30/);
  assert.equal(row(1).postedPrincipalPaidCents, 0);
  assert.equal(row(1).inferredPrincipalReductionCents, 100_000, "statement balance reduction is not proof of posted payments");
  const reconciled = calc({ cars: [id1], rentals: [], expenses: [], transactions: [], today: "2026-12-23", period: "2026-12",
    vehicleLoanLedgers: { 1: ledger(1, [], [{ identification: 1, vehicle_identification: 1, effective_date: "2026-11-30", balance_cents: 4_900_000, source_reference: "Statement 2026-11", notes: "" }]) } as any });
  assert.match(reconciled.vehicleEconomics[0].loanBalanceSource, /statement-reconciled balance as of 2026-11-30/);
  assert.equal(row(2).loanBalanceCents, null, "a lone legacy loan_start_date placeholder does not identify a loan or support a balance");
  assert.equal(row(2).postedPrincipalPaidCents, null);
  assert.equal(row(2).inferredPrincipalReductionCents, null);
  assert.equal(result.principalPaidCents, 0);
  assert.equal(result.forecastLoanPaymentCents, 260_000, "all four dated monthly installments in the forecast window are scheduled");
  const identifiedWithoutBalance = { ...car(7), loan_original_amount: 0, loan_current_balance: 0, loan_balance_effective_date: null,
    loan_lender: "Synthetic lender", loan_first_payment_date: "2026-12-18" } as Car;
  const unknown = calc({ cars: [identifiedWithoutBalance], rentals: [], expenses: [], transactions: [], period: "2026-12", today: "2026-12-23" });
  assert.equal(unknown.vehicleEconomics[0].loanBalanceCents, null,
    "a loan identity without original principal or dated statement is not treated as a zero balance");
});

test("posted loan activity establishes loan identity, adjusts estimate and counts principal and interest once", () => {
  const financed = { ...car(3), loan_original_amount: 50_000, loan_current_balance: 0, loan_lender: "", loan_agreement_reference: "", loan_first_payment_date: null, loan_start_date: "2026-01-01" };
  const expenseRow = expense({ identification: 20, category: "Finance payment — interest", treatment: "operating", amount: 10 });
  const result = calc({ cars: [financed], rentals: [], expenses: [expenseRow], transactions: [], today: "2026-12-23", period: "2026-12",
    vehicleLoanLedgers: { 3: { transactions: [{ identification: 1, vehicle_identification: 3, transaction_date: "2026-12-20", transaction_type: "scheduled_payment", principal_cents: 20_000, interest_cents: 3_000, fees_cents: 0, expense_identification: 20, funding_source: "business_account", status: "posted" }], reconciliations: [], legacy_expenses: [], documents: [], revisions: [] } } as any });
  assert.equal(result.vehicleEconomics[0].loanBalanceCents, 4_980_000);
  assert.equal(result.vehicleEconomics[0].postedPrincipalPaidCents, 20_000);
  assert.equal(result.vehicleEconomics[0].inferredPrincipalReductionCents, 0);
  assert.match(result.vehicleEconomics[0].loanBalanceSource, /posted principal; no statement/);
  assert.equal(result.principalPaidCents, 20_000);
  assert.equal(result.interestPaidCents, 3_000);
  assert.equal(result.interestExpenseCents, 3_000, "linked interest expense and posted ledger interest are not double-counted");
  assert.equal(result.businessPrincipalPaidCents, 20_000);
  assert.equal(result.businessInterestPaidCents, 3_000);
  assert.equal(result.netCashFlowCents, -23_000);
});

test("shareholder and unknown loan funding do not reduce business cash and remain visible", () => {
  const makeLedger = (funding_source: string) => ({ transactions: [{ identification: 1, vehicle_identification: 1,
    transaction_date: "2026-12-20", transaction_type: "scheduled_payment", principal_cents: 20_000,
    interest_cents: 3_000, fees_cents: 0, expense_identification: null, funding_source, status: "posted" }],
    reconciliations: [], legacy_expenses: [], documents: [], revisions: [] });
  const shareholder = calc({ cars: [{ ...car(), loan_lender: "Test" }], rentals: [], expenses: [], transactions: [], vehicleLoanLedgers: { 1: makeLedger("shareholder") } });
  assert.equal(shareholder.shareholderFinancingPaidCents, 23_000);
  assert.equal(shareholder.netCashFlowCents, 0);
  const unknown = calc({ cars: [{ ...car(), loan_lender: "Test" }], rentals: [], expenses: [], transactions: [], vehicleLoanLedgers: { 1: makeLedger("unknown") } });
  assert.equal(unknown.unclassifiedLoanFundingCents, 23_000);
  assert.equal(unknown.netCashFlowCents, 0);
});

test("mixed funding across partial payments of a linked loan expense stays unclassified", () => {
  const mixedPayments = [
    tx("expense_payment", 5_000, "expense", 7, { expense_category: "Finance payment — full payment", expense_treatment: "review", funding_source: "business_account" }),
    tx("expense_payment", 5_000, "expense", 7, { expense_category: "Finance payment — full payment", expense_treatment: "review", funding_source: "shareholder_loan" }),
  ];
  const result = calc({ cars: [{ ...car(), loan_lender: "Test" }], rentals: [], expenses: [], transactions: mixedPayments,
    vehicleLoanLedgers: { 1: { transactions: [{ identification: 1, vehicle_identification: 1, transaction_date: "2026-12-20", transaction_type: "scheduled_payment", principal_cents: 8_000, interest_cents: 2_000, fees_cents: 0, expense_identification: 7, funding_source: "unknown", status: "posted" }], reconciliations: [], legacy_expenses: [], documents: [], revisions: [] } } as any });
  assert.equal(result.businessPrincipalPaidCents, 0);
  assert.equal(result.businessInterestPaidCents, 0);
  assert.equal(result.shareholderFinancingPaidCents, 0);
  assert.equal(result.unclassifiedLoanFundingCents, 10_000, "mixed funding is not assigned wholesale to either source");
  assert.equal(result.businessOtherFinancingPaidCents, 5_000, "known business-funded cash remains included even while the loan split is unclassified");
  assert.equal(result.netCashFlowCents, -5_000);
});

test("linked shareholder loan payment enum is normalized to shareholder funding", () => {
  const result = calc({ cars: [{ ...car(), loan_lender: "Test" }], rentals: [], expenses: [],
    transactions: [tx("expense_payment", 10_000, "expense", 9, { expense_category: "Finance payment — full payment", expense_treatment: "review", funding_source: "shareholder_contribution" })],
    vehicleLoanLedgers: { 1: { transactions: [{ identification: 1, vehicle_identification: 1, transaction_date: "2026-12-20", transaction_type: "scheduled_payment", principal_cents: 8_000, interest_cents: 2_000, fees_cents: 0, expense_identification: 9, funding_source: "unknown", status: "posted" }], reconciliations: [], legacy_expenses: [], documents: [], revisions: [] } } as any });
  assert.equal(result.shareholderFinancingPaidCents, 10_000);
  assert.equal(result.unclassifiedLoanFundingCents, 0);
  assert.equal(result.netCashFlowCents, 0);
});

test("a linked finance payment amount mismatch remains unclassified", () => {
  const result = calc({ cars: [{ ...car(), loan_lender: "Test" }], rentals: [], expenses: [],
    transactions: [tx("expense_payment", 5_000, "expense", 9, { expense_category: "Finance payment — full payment", expense_treatment: "review", funding_source: "business_account" })],
    vehicleLoanLedgers: { 1: { transactions: [{ identification: 1, vehicle_identification: 1, transaction_date: "2026-12-20", transaction_type: "scheduled_payment", principal_cents: 8_000, interest_cents: 2_000, fees_cents: 0, expense_identification: 9, funding_source: "unknown", status: "posted" }], reconciliations: [], legacy_expenses: [], documents: [], revisions: [] } } as any });
  assert.equal(result.businessPrincipalPaidCents, 0);
  assert.equal(result.unclassifiedLoanFundingCents, 10_000);
  assert.equal(result.businessOtherFinancingPaidCents, 5_000, "actual mismatched payment remains visible on its cash date as unclassified financing");
  assert.equal(result.netCashFlowCents, -5_000, "cash follows the posted payment amount rather than the unreconciled loan split");
});

test("linked expense payments spanning periods are recognized on payment dates and are not forced into the loan transaction split", () => {
  const expenseId = 17;
  const txDec = tx("expense_payment", 5_000, "expense", expenseId, { transaction_date: "2026-12-31", expense_category: "Finance payment — full payment", expense_treatment: "review", funding_source: "business_account" });
  const txJan = tx("expense_payment", 5_000, "expense", expenseId, { transaction_date: "2027-01-02", expense_category: "Finance payment — full payment", expense_treatment: "review", funding_source: "business_account" });
  const loan = { identification: 1, vehicle_identification: 1, transaction_date: "2027-01-02", transaction_type: "scheduled_payment", principal_cents: 8_000, interest_cents: 2_000, fees_cents: 0, expense_identification: expenseId, funding_source: "unknown", status: "posted" };
  const ledger = { transactions: [loan], reconciliations: [], legacy_expenses: [], documents: [], revisions: [] };
  const december = calc({ cars: [{ ...car(), loan_lender: "Test" }], rentals: [], expenses: [], transactions: [txDec, txJan], period: "2026-12", today: "2027-01-31", vehicleLoanLedgers: { 1: ledger } as any });
  const january = calc({ cars: [{ ...car(), loan_lender: "Test" }], rentals: [], expenses: [], transactions: [txDec, txJan], period: "2027-01", today: "2027-01-31", vehicleLoanLedgers: { 1: ledger } as any });
  assert.equal(december.businessOtherFinancingPaidCents, 5_000, "December cash remains on its recorded payment date");
  assert.equal(december.businessPrincipalPaidCents, 0);
  assert.equal(december.interestExpenseCents, 0);
  assert.equal(january.businessOtherFinancingPaidCents, 5_000, "the January payment is not pulled into December or double-counted");
  assert.equal(january.businessPrincipalPaidCents, 0, "mismatched cross-period links do not assert a principal allocation");
  assert.equal(january.businessInterestPaidCents, 0);
  assert.equal(january.unclassifiedLoanFundingCents, 10_000, "the loan split remains explicitly unclassified when payment dates do not reconcile");
  assert.equal(january.interestExpenseCents, 2_000, "loan ledger interest stays in its own posted transaction period");
});

test("forecast operating profit excludes financing while uncertain after-interest result stays unavailable", () => {
  const financed = { ...car(3), loan_original_amount: 50_000, loan_current_balance: 0,
    loan_lender: "RBC", loan_first_payment_date: "2026-12-25", loan_monthly_payment: 650, loan_annual_interest_rate: 12 };
  const result = calc({ cars: [financed], rentals: [], expenses: [], transactions: [], today: "2026-12-23", period: "2026-12" });
  assert.equal(result.forecastLoanPaymentCents, 65_000);
  assert.equal(result.forecastInterestCents, 0, "interest is not estimated without a loan start date and term");
  assert.equal(result.forecastInterestUnavailableVehicleCount, 1);
  assert.equal(result.forecastOperatingProfitCents, 0, "operating profit is before financing costs");
  assert.equal(result.forecastNetProfitAfterInterestCents, null, "unverified principal balance makes forecast interest uncertain");
  assert.equal(result.forecastCashFlowCents, null, "cash forecast remains unavailable without scheduled receipt dates");
});

test("nonzero posted interest reduces the after-interest result once while principal stays outside profit", () => {
  const financed = { ...car(3), loan_original_amount: 50_000, loan_current_balance: 0, loan_lender: "RBC" };
  const interestExpense = expense({ identification: 2, vehicle_identification: 3, category: "Finance payment — interest", treatment: "operating", amount: 30 });
  const result = calc({ cars: [financed], rentals: [rental({ vehicle_identification: 3, start_date: "2026-12-20", end_date: "2026-12-21", direct_total_income: 1000 })],
    expenses: [expense({ identification: 1, vehicle_identification: 3, amount: 100 }), interestExpense], transactions: [], today: "2026-12-20", period: "2026-12",
    vehicleLoanLedgers: { 3: { transactions: [{ identification: 10, vehicle_identification: 3, transaction_date: "2026-12-20", transaction_type: "scheduled_payment", principal_cents: 20_000, interest_cents: 3_000, fees_cents: 0, expense_identification: 2, funding_source: "business_account", status: "posted" }], reconciliations: [], legacy_expenses: [], documents: [], revisions: [] } } as any });
  assert.equal(result.operatingProfitBeforeInterestCents, 90_000);
  assert.equal(result.interestExpenseCents, 3_000, "linked accrued interest and posted loan interest are included once");
  assert.equal(result.operatingProfitCents, 90_000, "operating profit excludes financing interest");
  assert.equal(result.netOperatingResultCents, 87_000);
  assert.equal(result.principalPaidCents, 20_000);
  assert.equal(result.businessPrincipalPaidCents, 20_000);
  assert.equal(result.netOperatingResultCents, result.operatingProfitBeforeInterestCents - result.interestExpenseCents, "principal is not an accounting expense");
});

test("month-end contractual dates retain their anchor day when forecasting monthly due dates", () => {
  const financed = { ...car(3), loan_original_amount: 50_000, loan_current_balance: 0,
    loan_lender: "Test lender", loan_first_payment_date: "2026-01-31", loan_monthly_payment: 600 };
  const result = calc({ cars: [financed], rentals: [], expenses: [], transactions: [], today: "2026-01-30", period: "2026-01" });
  assert.equal(result.forecastLoanPaymentCents, 120_000, "the forecast includes Jan 31 and the clamped Feb 28 installment");
});

test("a split loan transaction clears its linked legacy full-payment warning", () => {
  const legacy = expense({ identification: 7, category: "Finance payment — full payment", treatment: "review", amount: 100 });
  const payment = tx("expense_payment", 10_000, "expense", 7, { expense_category: legacy.category, expense_treatment: "review" });
  const result = calc({ cars: [{ ...car(1), loan_lender: "Test lender" }], rentals: [], expenses: [legacy], transactions: [payment], today: "2026-12-23", period: "2026-12",
    vehicleLoanLedgers: { 1: { transactions: [{ identification: 10, vehicle_identification: 1, transaction_date: "2026-12-20", transaction_type: "scheduled_payment", principal_cents: 8_000, interest_cents: 2_000, fees_cents: 0, expense_identification: 7, status: "posted" }], reconciliations: [], legacy_expenses: [], documents: [], revisions: [] } } as any });
  assert.equal(result.unclassifiedFinanceCents, 0);
  assert.equal(result.principalPaidCents, 8_000);
  assert.equal(result.interestExpenseCents, 2_000);
  assert.equal(result.businessPrincipalPaidCents, 8_000, "linked expense payment uses the recorded loan split");
  assert.equal(result.businessInterestPaidCents, 2_000);
  assert.equal(result.businessOtherFinancingPaidCents, 0);
  assert.equal(result.netCashFlowCents, -10_000, "linked full-payment expense is counted once, split by principal and interest");
});

test("other posted cash movements are included once as signed cash flow", () => {
  const result = calc({ rentals: [], otherCashFlows: [
    { transaction_date: "2026-12-20", vehicle_identification: null, amount_cents: 100_000 },
    { transaction_date: "2026-11-20", vehicle_identification: null, amount_cents: -25_000 },
  ] });
  assert.equal(result.otherCashFlowCents, 100_000);
  assert.equal(result.netCashFlowCents, 100_000);
});
