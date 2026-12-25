import type { Car, Expense, FleetAvailabilityBlock, Rental, VehicleFinancingLedger } from "./model";
import { isInsuranceExpense, rentalAssignmentSegments } from "./financialCalculations";
import { assignmentDays } from "./rentalAssignments";
import { unavailableVehicleDays } from "./availabilityAccounting";
import { hasPotentiallyDuplicateInsuranceExpenseRecords } from "./insurancePlanning";
import { timeBasedVehicleDepreciationCents } from "./vehicleDepreciation";

export type DashboardTransaction = {
  transaction_date: string;
  type: string;
  amount_cents: number;
  source_type: "rental" | "expense" | "insurance";
  source_id: number;
  vehicle_identification: number | null;
  status: string;
  funding_source?: string;
  expense_category?: string;
  expense_treatment?: string;
};
export type RecognizedRentalRevenue = { rental_identification: number; vehicle_identification: number; month: string; revenue_cents: number; posted_through_date?: string };
export type RentalSwitchPriceTerm = {
  rental_identification: number;
  switch_date: string;
  original_vehicle_identification: number;
  replacement_vehicle_identification: number;
  original_segment_subtotal_cents: number;
  replacement_segment_subtotal_cents: number;
};

const dayMs = 86_400_000;
const utc = (date: string) => Date.parse(`${date}T00:00:00Z`);
const dateAt = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const dayCount = (start: string, endExclusive: string) =>
  Math.max(0, Math.floor((utc(endExclusive) - utc(start)) / dayMs));
const overlapDays = (aStart: string, aEnd: string, bStart: string, bEnd: string) =>
  aStart === aEnd
    ? (aStart >= bStart && aStart < bEnd ? 1 : 0)
    : dayCount(aStart > bStart ? aStart : bStart, aEnd < bEnd ? aEnd : bEnd);
const periodFor = (period: string, today: string, allThroughToday: boolean) => {
  if (period !== "all") {
    const [year, month] = period.split("-").map(Number);
    const start = `${period}-01`;
    const end = dateAt(Date.UTC(year, month, 1));
    return { start, end, dayLimit: today < end ? dateAt(utc(today) + dayMs) : end };
  }
  const start = "0001-01-01";
  const end = allThroughToday ? dateAt(utc(today) + dayMs) : dateAt(Date.UTC(new Date(today).getUTCFullYear(), new Date(today).getUTCMonth() + 1, 1));
  return { start, end, dayLimit: end };
};
const cents = (value: unknown) => Number.isFinite(Number(value)) ? Math.round(Number(value)) : 0;
const dollarsToCents = (value: unknown) => Number.isFinite(Number(value)) ? Math.round(Number(value) * 100) : 0;
const rentalDays = (rental: Rental) => Math.max(1, dayCount(rental.start_date, rental.end_date));
const distance = (rental: Rental) => Number(rental.manually_entered_total_kilometres) > 0
  ? Number(rental.manually_entered_total_kilometres)
  : Math.max(0, Number(rental.end_km || 0) - Number(rental.start_km || 0));
const isPrincipal = (expense: Expense) => expense.treatment === "loan_principal" || /principal/i.test(expense.category || "");
const isInterest = (expense: Expense) => /interest/i.test(expense.category || "") && /finance|loan/i.test(expense.category || "");
const isCapital = (expense: Expense) => expense.treatment === "capital";
const isReimbursement = (expense: Expense) => expense.treatment === "insurance_reimbursement" || /reimbursement.*insurance/i.test(expense.category || "");
const isFinance = (expense: Expense) => /finance|loan/i.test(expense.category || "") || expense.treatment === "loan_principal";
const isUnsplitFinance = (expense: Expense) => isFinance(expense) && !isPrincipal(expense) && !isInterest(expense);
const isUnsplitFinanceTransaction = (transaction: DashboardTransaction) => /finance|loan/i.test(transaction.expense_category || "") && !/principal|interest/i.test(transaction.expense_category || "") && transaction.expense_treatment !== "loan_principal";
const isCancelled = (rental: Rental, cancelled: Set<number>) => cancelled.has(rental.identification);
const monthlyPaymentDates = (car: Car, start: string, end: string) => {
  const firstDate = String(car.loan_first_payment_date || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(firstDate) || String(car.loan_payment_frequency || "Monthly").toLowerCase() !== "monthly") return [];
  const first = new Date(`${firstDate}T00:00:00Z`);
  const dueDay = first.getUTCDate();
  const dates: string[] = [];
  const firstMonth = first.getUTCFullYear() * 12 + first.getUTCMonth();
  const startDate = new Date(`${start}T00:00:00Z`);
  const startMonth = startDate.getUTCFullYear() * 12 + startDate.getUTCMonth();
  const initialOffset = Math.max(0, startMonth - firstMonth - 1);
  for (let index = 0; index < 36; index++) {
    const offset = initialOffset + index;
    const absoluteMonth = first.getUTCFullYear() * 12 + first.getUTCMonth() + offset;
    const year = Math.floor(absoluteMonth / 12);
    const month = absoluteMonth % 12;
    const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    const date = `${year}-${String(month + 1).padStart(2, "0")}-${String(Math.min(dueDay, lastDay)).padStart(2, "0")}`;
    if (date < firstDate) continue;
    if (date >= start && date < end) dates.push(date);
    if (date >= end) break;
  }
  return dates;
};
const normalizeFundingSource = (value: string | undefined) => value === "business_account" ? "business_account"
  : value === "shareholder" || value === "shareholder_loan" || value === "shareholder_contribution" ? "shareholder" : "unknown";

/**
 * The supplied rental revenue is calculated from the booking terms and excludes
 * refundable deposits. A deposit is other income only after an explicit posted
 * deposit-retained transaction, which is reported separately by transaction date.
 */
export function dashboardRentalValue(rental: Rental, rentalRevenue: (rental: Rental) => number) {
  const value = Number(rentalRevenue(rental) || 0);
  return Number.isFinite(value) ? Math.max(0, value) : 0;
}

export function calculateDashboardFinancials(input: {
  cars: Car[];
  rentals: Rental[];
  expenses: Expense[];
  transactions: DashboardTransaction[];
  vehicleLoanLedgers?: Record<number, VehicleFinancingLedger>;
  recognizedRentalRevenue?: RecognizedRentalRevenue[];
  switchPriceTerms?: RentalSwitchPriceTerm[];
  otherCashFlows?: { transaction_date: string; vehicle_identification: number | null; amount_cents: number }[];
  availabilityBlocks?: FleetAvailabilityBlock[];
  cancelledRentalIds?: number[];
  period: string;
  today: string;
  allThroughToday?: boolean;
  vehicleId?: string;
  rentalValue: (rental: Rental) => number;
  insuranceCostForMonth?: (car: Car, month: string) => number;
  insuranceBreakdownForDateRange?: (car: Car, startDate: string, endDate: string) => { gross: number; renterCovered: number; netBusiness: number; pdProtectFinancingCost?: number; pdProtectScheduledCash?: number; policyBackedGross?: number; policyBackedRenterCovered?: number; policyBackedFinancingCost?: number; provisional?: boolean; reviewNotes?: string[] };
  insurancePremiums?: { vehicle_identification: number; effective_start: string; effective_end?: string | null; coverage_type?: "regular" | "pd_protect"; actual_monthly_premium_cents?: number | null; monthly_installment_cents?: number | null; total_policy_cost_cents?: number | null; financing_term_months?: number | null }[];
}) {
  const bounds = periodFor(input.period, input.today, Boolean(input.allThroughToday));
  const todayExclusive = dateAt(utc(input.today) + dayMs);
  const selectedCars = input.vehicleId && input.vehicleId !== "all"
    ? input.cars.filter((car) => String(car.identification) === input.vehicleId)
    : input.cars;
  const isSingleVehicleView = Boolean(input.vehicleId && input.vehicleId !== "all");
  const loanLedgers = input.vehicleLoanLedgers || {};
  const carIds = new Set(selectedCars.map((car) => car.identification));
  const allVehicleIds = new Set(input.cars.map((car) => car.identification));
  const cancelled = new Set(input.cancelledRentalIds || []);
  const assignmentReviewRows: { rental_identification: number; reason: string; unallocated_revenue_cents: number }[] = [];
  const assignmentMileageReviewRows: { rental_identification: number; source_kilometres: number; assigned_kilometres: number; discrepancy_kilometres: number; has_estimated_mileage: boolean }[] = [];
  const switchTerms = input.switchPriceTerms || [];
  const expandedRentals = input.rentals.flatMap((r) => {
    const totalCents = Math.max(0, dollarsToCents(input.rentalValue(r)));
    const result = rentalAssignmentSegments(r, allVehicleIds, totalCents);
    if (result.validationError) {
      assignmentReviewRows.push({ rental_identification: r.identification, reason: result.validationError, unallocated_revenue_cents: result.unallocatedRevenueCents });
      return [];
    }
    if (result.mileageDiscrepancyKilometres != null && Math.abs(result.mileageDiscrepancyKilometres) > 0.01 && result.segments.some((segment) => carIds.has(segment.vehicle_identification))) {
      assignmentMileageReviewRows.push({ rental_identification: r.identification, source_kilometres: result.sourceKilometres,
        assigned_kilometres: result.assignedKilometres, discrepancy_kilometres: result.mileageDiscrepancyKilometres,
        has_estimated_mileage: result.hasEstimatedMileage });
    }
    const terms = switchTerms.filter((term) => term.rental_identification === r.identification)
      .sort((a, b) => a.switch_date.localeCompare(b.switch_date));
    const explicitSegmentValues = result.segments.map((segment) => {
      const endingTerm = terms.find((term) => term.switch_date === segment.end_date && term.original_vehicle_identification === segment.vehicle_identification);
      const startingTerm = terms.filter((term) => term.switch_date === segment.start_date && term.replacement_vehicle_identification === segment.vehicle_identification).at(-1);
      const centsValue = endingTerm?.original_segment_subtotal_cents ?? startingTerm?.replacement_segment_subtotal_cents;
      return Number.isSafeInteger(Number(centsValue)) && Number(centsValue) >= 0 ? Number(centsValue) : null;
    });
    const knownSwitchValue = explicitSegmentValues.reduce<number>((sum, amount) => sum + (amount ?? 0), 0);
    const hasSwitchPricing = explicitSegmentValues.some((amount) => amount != null);
    const remainingSegments = explicitSegmentValues.map((amount, index) => amount == null ? index : -1).filter((index) => index >= 0);
    const remainingDays = remainingSegments.reduce((sum, index) => sum + assignmentDays(result.segments[index].assignment), 0);
    const switchPricingReconciles = hasSwitchPricing && knownSwitchValue <= totalCents && (remainingSegments.length > 0 || knownSwitchValue === totalCents);
    let remainingAllocated = 0;
    const exactSegmentValues = explicitSegmentValues.map((amount, index) => {
      if (!switchPricingReconciles) return result.segments[index].allocatedRevenueCents;
      if (amount != null) return amount;
      if (remainingDays <= 0) return result.segments[index].allocatedRevenueCents;
      const isLastRemaining = remainingSegments.at(-1) === index;
      const residual = Math.max(0, totalCents - knownSwitchValue);
      const value = isLastRemaining ? residual - remainingAllocated : Math.round(residual * assignmentDays(result.segments[index].assignment) / remainingDays);
      remainingAllocated += value;
      return value;
    });
    return result.segments.map((segment, index) => {
      return { ...segment, __split_vehicle_assignment: result.segments.length > 1,
        __assigned_revenue_cents: exactSegmentValues[index], __switch_pricing_confirmed: switchPricingReconciles && explicitSegmentValues[index] != null, __assigned_km: segment.assignedKilometres,
        __mileage_estimated: segment.mileageEstimated } as Rental & { __split_vehicle_assignment: boolean; __assigned_revenue_cents: number; __assigned_km: number; __mileage_estimated: boolean };
    });
  });
  const eligibleExpandedRentals = expandedRentals.filter((r) => !isCancelled(r, cancelled) && !(r.rental_type === "monthly" && r.accounting_review_status !== "confirmed"));
  const rentals = eligibleExpandedRentals.filter((r) => carIds.has(r.vehicle_identification));
  const expenses = input.expenses.filter((e) => input.vehicleId && input.vehicleId !== "all"
    ? e.vehicle_identification != null && carIds.has(e.vehicle_identification)
    : e.vehicle_identification == null || carIds.has(e.vehicle_identification));
  const transactions = input.transactions.filter((t) => t.status === "posted" && (input.vehicleId && input.vehicleId !== "all"
    ? t.vehicle_identification != null && carIds.has(t.vehicle_identification)
    : t.vehicle_identification == null || carIds.has(t.vehicle_identification)));
  const intersectDays = (r: Rental, endCap: string) => overlapDays(r.start_date, r.end_date, bounds.start, bounds.end < endCap ? bounds.end : endCap);
  const overlapFor = (r: Rental) => input.period === "all" ? rentalDays(r) : intersectDays(r, bounds.end);
  const earnedDays = (r: Rental) => intersectDays(r, bounds.dayLimit);
  const totalFor = (r: Rental) => "__assigned_revenue_cents" in r ? (r as any).__assigned_revenue_cents : Math.max(0, dollarsToCents(input.rentalValue(r)));
  const distanceFor = (r: Rental) => "__assigned_km" in r ? (r as any).__assigned_km : distance(r);
  const allocated = (r: Rental, days: number) => Math.round(totalFor(r) * Math.min(1, days / rentalDays(r)));
  const recognizedRows = (input.recognizedRentalRevenue || []).filter((row) => !row.posted_through_date || row.posted_through_date <= input.today);
  const recognizedByKey = new Map<string, number>();
  for (const row of recognizedRows) {
    const rentalMonthKey = `${row.rental_identification}|${row.month}`;
    const key = `${rentalMonthKey}|${row.vehicle_identification}`;
    recognizedByKey.set(key, (recognizedByKey.get(key) || 0) + cents(row.revenue_cents));
  }
  const recognizedFor = (r: Rental, month: string) => recognizedByKey.get(`${r.identification}|${month}|${r.vehicle_identification}`);
  const earnedForPeriod = (r: Rental) => {
    if (input.period !== "all") {
      const rentalMonthKey = `${r.identification}|${input.period}`;
      const posted = recognizedFor(r, input.period);
      if (posted != null) return posted;
      return allocated(r, earnedDays(r));
    }
    const serviceStartMonth = r.start_date.slice(0, 7);
    const cutoff = input.period === "all" ? todayExclusive : bounds.dayLimit;
    const serviceEnd = dateAt(Math.min(utc(r.end_date), utc(cutoff)));
    let earnedCents = 0;
    for (let cursor = serviceStartMonth; cursor <= serviceEnd.slice(0, 7);) {
      const posted = recognizedFor(r, cursor);
      const [year, month] = cursor.split("-").map(Number);
      const monthStart = `${cursor}-01`;
      const nextMonth = dateAt(Date.UTC(year, month, 1));
      const monthEnd = nextMonth < serviceEnd ? nextMonth : serviceEnd;
      const serviceDays = overlapDays(r.start_date, r.end_date, monthStart, monthEnd);
      earnedCents += posted != null ? posted : allocated(r, serviceDays);
      cursor = nextMonth.slice(0, 7);
    }
    return earnedCents;
  };
  const estimatedEarnedForPeriod = (r: Rental) => {
    if (input.period !== "all") {
      if (recognizedFor(r, input.period) != null) return 0;
      return allocated(r, earnedDays(r));
    }
    const cutoff = input.allThroughToday ? bounds.dayLimit : todayExclusive;
    const serviceEnd = dateAt(Math.min(utc(r.end_date), utc(cutoff)));
    let estimatedCents = 0;
    for (let cursor = r.start_date.slice(0, 7); cursor <= serviceEnd.slice(0, 7);) {
      const [year, month] = cursor.split("-").map(Number);
      const nextMonth = dateAt(Date.UTC(year, month, 1));
      const monthEnd = nextMonth < serviceEnd ? nextMonth : serviceEnd;
      if (recognizedFor(r, cursor) == null)
        estimatedCents += allocated(r, overlapDays(r.start_date, r.end_date, `${cursor}-01`, monthEnd));
      cursor = nextMonth.slice(0, 7);
    }
    return estimatedCents;
  };
  const earnedAsOf = (r: Rental, cutoffExclusive: string) => {
    const serviceEnd = dateAt(Math.min(utc(r.end_date), utc(cutoffExclusive)));
    const elapsed = overlapDays(r.start_date, r.end_date, r.start_date, serviceEnd);
    let earnedCents = 0;
    let foundApplicableMonth = false;
    for (let cursor = r.start_date.slice(0, 7); cursor <= serviceEnd.slice(0, 7);) {
      const [year, month] = cursor.split("-").map(Number);
      const monthStart = `${cursor}-01`;
      const monthEnd = dateAt(Date.UTC(year, month, 1));
      const days = overlapDays(r.start_date, r.end_date, monthStart, monthEnd < serviceEnd ? monthEnd : serviceEnd);
      if (days > 0) {
        foundApplicableMonth = true;
        const posted = recognizedFor(r, cursor);
        if (posted != null) earnedCents += posted;
        else earnedCents += allocated(r, days);
      }
      cursor = monthEnd.slice(0, 7);
    }
    return foundApplicableMonth ? earnedCents : allocated(r, elapsed);
  };
  const earnedToDate = (r: Rental) => earnedAsOf(r, todayExclusive);

  const relevantRentals = rentals.filter((r) => overlapFor(r) > 0);
  const relevantBookingCount = new Set(relevantRentals.map((r) => r.identification)).size;
  const bookedCents = relevantRentals.reduce((sum, r) => sum + allocated(r, overlapFor(r)), 0);
  const confirmedBookedCents = relevantRentals.filter((r) => r.accounting_review_status === "confirmed")
    .reduce((sum, r) => sum + allocated(r, overlapFor(r)), 0);
  const earnedCents = rentals.reduce((sum, r) => sum + earnedForPeriod(r), 0);
  const estimatedEarnedCents = rentals.reduce((sum, r) => sum + estimatedEarnedForPeriod(r), 0);
  const activeRentals = rentals.filter((r) => r.start_date <= input.today && (r.end_date > input.today || r.start_date === r.end_date && r.start_date === input.today));
  const segmentsByRentalId = new Map<number, Rental[]>();
  for (const r of eligibleExpandedRentals) segmentsByRentalId.set(r.identification, [...(segmentsByRentalId.get(r.identification) || []), r]);
  const segmentKey = (r: Rental) => `${r.identification}|${r.vehicle_identification}|${r.start_date}|${r.end_date}`;
  const inPeriod = (date: string) => date >= bounds.start && date < bounds.end;
  const reportingCutoffExclusive = bounds.dayLimit < todayExclusive ? bounds.dayLimit : todayExclusive;
  const cashInPeriod = (date: string) => date >= bounds.start && date < (bounds.end < todayExclusive ? bounds.end : todayExclusive);
  const rentalCollections = new Map<number, number>();
  const collectionsBySegmentAsOf = new Map<string, number>();
  const periodCollectionsBySegment = new Map<string, number>();
  const outstandingBySegment = new Map<string, number>();
  const earnedUnpaidBySegment = new Map<string, number>();
  let rentalCashUnallocatedAsOfCents = 0;
  let rentalCashUnallocatedPeriodCents = 0;
  let analyticallyAllocatedRentalCashCents = 0;
  const allocateRentalCash = (rentalId: number, amount: number) => {
    const segments = segmentsByRentalId.get(rentalId) || [];
    if (!segments.length) return null;
    const weights = segments.map((segment) => Math.max(0, totalFor(segment)));
    const weightTotal = weights.reduce((sum, weight) => sum + weight, 0);
    const fallbackTotal = weightTotal || segments.reduce((sum, segment) => sum + rentalDays(segment), 0);
    if (fallbackTotal <= 0) return null;
    let allocatedSoFar = 0;
    return segments.map((segment, index) => {
      const weight = weightTotal ? weights[index] : rentalDays(segment);
      const portion = index === segments.length - 1 ? amount - allocatedSoFar : Math.round(amount * weight / fallbackTotal);
      allocatedSoFar += portion;
      return { segment, amount: portion };
    });
  };
  for (const transaction of input.transactions) {
    if (transaction.source_type !== "rental" || !["rental_receipt", "rental_refund"].includes(transaction.type)) continue;
    if (transaction.status !== "posted") continue;
    const sign = transaction.type === "rental_refund" ? -1 : 1;
    const amount = sign * cents(transaction.amount_cents);
    if (transaction.transaction_date < reportingCutoffExclusive) {
      rentalCollections.set(transaction.source_id, (rentalCollections.get(transaction.source_id) || 0) + amount);
    }
    const allocations = allocateRentalCash(transaction.source_id, amount);
    const isPeriodTransaction = cashInPeriod(transaction.transaction_date);
    if (!allocations) {
      if (transaction.transaction_date < reportingCutoffExclusive) rentalCashUnallocatedAsOfCents += amount;
      if (isPeriodTransaction) rentalCashUnallocatedPeriodCents += amount;
      continue;
    }
    const segments = segmentsByRentalId.get(transaction.source_id) || [];
    if (segments.length > 1) analyticallyAllocatedRentalCashCents += isPeriodTransaction ? amount : 0;
    for (const allocation of allocations) {
      const key = segmentKey(allocation.segment);
      if (transaction.transaction_date < reportingCutoffExclusive) collectionsBySegmentAsOf.set(key, (collectionsBySegmentAsOf.get(key) || 0) + allocation.amount);
      if (isPeriodTransaction) periodCollectionsBySegment.set(key, (periodCollectionsBySegment.get(key) || 0) + allocation.amount);
    }
  }
  for (const [rentalId, segments] of segmentsByRentalId) {
    const totalCents = segments.reduce((sum, segment) => sum + totalFor(segment), 0);
    const collectedCents = rentalCollections.get(rentalId) || 0;
    const outstandingCents = Math.max(0, totalCents - collectedCents);
    const earnedCents = segments.reduce((sum, segment) => sum + earnedAsOf(segment, reportingCutoffExclusive), 0);
    const earnedUnpaidCents = Math.max(0, earnedCents - collectedCents);
    const weights = segments.map((segment) => Math.max(0, totalFor(segment)));
    const weightTotal = weights.reduce((sum, weight) => sum + weight, 0) || segments.reduce((sum, segment) => sum + rentalDays(segment), 0);
    let outstandingAllocated = 0;
    let unpaidAllocated = 0;
    segments.forEach((segment, index) => {
      const weight = weights.reduce((sum, value) => sum + value, 0) ? weights[index] : rentalDays(segment);
      const outstandingShare = index === segments.length - 1 ? outstandingCents - outstandingAllocated : Math.round(outstandingCents * weight / weightTotal);
      const unpaidShare = index === segments.length - 1 ? earnedUnpaidCents - unpaidAllocated : Math.round(earnedUnpaidCents * weight / weightTotal);
      outstandingAllocated += outstandingShare;
      unpaidAllocated += unpaidShare;
      const key = segmentKey(segment);
      outstandingBySegment.set(key, outstandingShare);
      earnedUnpaidBySegment.set(key, unpaidShare);
    });
  }
  const collectedForSegmentAsOf = (r: Rental) => collectionsBySegmentAsOf.get(segmentKey(r)) || 0;
  const outstandingForSegment = (r: Rental) => outstandingBySegment.get(segmentKey(r)) || 0;
  const earnedUnpaidForSegment = (r: Rental) => earnedUnpaidBySegment.get(segmentKey(r)) || 0;
  const relevantRentalIds = new Set(relevantRentals.map((r) => r.identification));
  const activeRentalIds = new Set(activeRentals.map((r) => r.identification));
  const relevantBaseRentals = input.rentals.filter((r) => relevantRentalIds.has(r.identification));
  const activeBaseRentals = input.rentals.filter((r) => activeRentalIds.has(r.identification));
  const earnedToDateForRental = (r: Rental) => (segmentsByRentalId.get(r.identification) || [])
    .reduce((sum, segment) => sum + earnedToDate(segment), 0);
  const displayVehicleName = (vehicleId: number) => input.cars.find((car) => car.identification === vehicleId)?.name || input.cars.find((car) => car.identification === vehicleId)?.make_model || `Vehicle ${vehicleId}`;
  const activeRows = isSingleVehicleView
    ? activeRentals.map((r, index) => {
      const earned = earnedToDate(r);
      const collected = collectedForSegmentAsOf(r);
      return {
        rental: r, rowKey: `${r.identification}-${r.vehicle_identification}-${index}`,
        vehicleLabel: displayVehicleName(r.vehicle_identification), totalCents: totalFor(r),
        earnedCents: earned, remainingCents: Math.max(0, totalFor(r) - earned),
        collectedCents: collected, outstandingCents: outstandingForSegment(r),
        daysElapsed: overlapDays(r.start_date, r.end_date, r.start_date, dateAt(Math.min(utc(input.today) + dayMs, utc(r.end_date)))),
        daysRemaining: Math.max(0, dayCount(dateAt(utc(input.today) + dayMs), r.end_date)),
      };
    })
    : activeBaseRentals.map((baseRental) => {
      const segments = segmentsByRentalId.get(baseRental.identification) || [];
      const vehicleIds = [...new Set(segments.map((segment) => segment.vehicle_identification))];
      const vehicleNames = vehicleIds.map(displayVehicleName);
      const totalCents = dollarsToCents(input.rentalValue(baseRental));
      const earned = earnedToDateForRental(baseRental);
      const collected = segments.reduce((sum, segment) => sum + collectedForSegmentAsOf(segment), 0);
      const outstanding = segments.reduce((sum, segment) => sum + outstandingForSegment(segment), 0);
      const nextDay = dateAt(utc(input.today) + dayMs);
      return {
        rental: { ...baseRental, vehicle_identification: vehicleIds.length === 1 ? vehicleIds[0] : null },
        rowKey: `rental-${baseRental.identification}`,
        vehicleLabel: vehicleNames.join(", ") || displayVehicleName(baseRental.vehicle_identification),
        totalCents, earnedCents: earned, remainingCents: Math.max(0, totalCents - earned),
        collectedCents: collected, outstandingCents: outstanding,
        daysElapsed: overlapDays(baseRental.start_date, baseRental.end_date, baseRental.start_date, dateAt(Math.min(utc(input.today) + dayMs, utc(baseRental.end_date)))),
        daysRemaining: Math.max(0, dayCount(nextDay > baseRental.start_date ? nextDay : baseRental.start_date, baseRental.end_date)),
      };
    });
  const outstandingCents = relevantRentals.reduce((sum, segment) => sum + outstandingForSegment(segment), 0);
  const earnedUnpaidCents = relevantRentals.reduce((sum, segment) => sum + earnedUnpaidForSegment(segment), 0);
  const futureCents = Math.max(0, outstandingCents - earnedUnpaidCents);

  const expenseAmount = (e: Expense) => dollarsToCents(Math.abs(Number(e.amount || 0)));
  const txPeriod = transactions.filter((t) => inPeriod(t.transaction_date));
  const rentalCollectedCents = txPeriod.filter((t) => t.source_type === "rental" && ["rental_receipt", "rental_refund"].includes(t.type))
    .reduce((sum, t) => sum + (t.type === "rental_refund" ? -1 : 1) * cents(t.amount_cents), 0);
  const depositsCents = txPeriod.filter((t) => t.source_type === "rental" && ["deposit_receipt", "deposit_refund"].includes(t.type))
    .reduce((sum, t) => sum + (t.type === "deposit_refund" ? -1 : 1) * cents(t.amount_cents), 0);
  const insuranceReceipts = txPeriod.filter((t) => t.source_type === "insurance")
    .reduce((sum, t) => sum + cents(t.amount_cents), 0);
  const actualExpensePayments = txPeriod.filter((t) => t.source_type === "expense" && (t.funding_source || "business_account") === "business_account");
  const postedExpensePayments = txPeriod.filter((t) => t.source_type === "expense");
  const allPostedExpensePayments = transactions.filter((t) => t.source_type === "expense" && t.transaction_date <= input.today);
  const expenseIdsWithPostedPayments = new Set(transactions.filter((t) => t.source_type === "expense").map((t) => t.source_id));
  const postedLoanTransactions = selectedCars.flatMap((car) => (loanLedgers[car.identification]?.transactions || [])
    .filter((tx) => tx.status === "posted" && tx.transaction_date <= input.today));
  const periodLoanTransactions = postedLoanTransactions.filter((tx) => inPeriod(tx.transaction_date));
  const linkedLoanExpenseIds = new Set(postedLoanTransactions.map((tx) => tx.expense_identification).filter((id): id is number => id != null));
  // Expense rows without a posted payment or posted loan transaction are not cash evidence.
  const principalExpensePayment = (t: DashboardTransaction) => t.expense_treatment === "loan_principal" || /principal/i.test(t.expense_category || "");
  const interestExpensePayment = (t: DashboardTransaction) => /interest/i.test(t.expense_category || "") && /finance|loan/i.test(t.expense_category || "");
  const linkedExpensePaymentIds = new Set(allPostedExpensePayments.map((t) => t.source_id).filter((id) => linkedLoanExpenseIds.has(id)));
  const linkedFundingSources = new Map<number, Set<string>>();
  const linkedPaymentTotals = new Map<number, number>();
  const linkedPaymentDates = new Map<number, Set<string>>();
  for (const payment of allPostedExpensePayments.filter((t) => linkedLoanExpenseIds.has(t.source_id))) {
    const sources = linkedFundingSources.get(payment.source_id) || new Set<string>();
    sources.add(normalizeFundingSource(payment.funding_source || "business_account"));
    linkedFundingSources.set(payment.source_id, sources);
    linkedPaymentTotals.set(payment.source_id, (linkedPaymentTotals.get(payment.source_id) || 0) + cents(payment.amount_cents));
    const dates = linkedPaymentDates.get(payment.source_id) || new Set<string>();
    dates.add(payment.transaction_date);
    linkedPaymentDates.set(payment.source_id, dates);
  }
  const linkedExpenseFunding = new Map([...linkedFundingSources].map(([expenseId, sources]) => [expenseId, sources.size === 1 ? [...sources][0] : "mixed"]));
  const linkedLoanTotals = new Map(postedLoanTransactions.filter((tx) => tx.expense_identification != null).map((tx) => [tx.expense_identification!, cents(tx.principal_cents) + cents(tx.interest_cents) + cents(tx.fees_cents)]));
  const fullyReconciledLinkedExpenseIds = new Set(postedLoanTransactions.filter((tx) => {
    if (tx.expense_identification == null || !linkedExpensePaymentIds.has(tx.expense_identification)) return false;
    const dates = linkedPaymentDates.get(tx.expense_identification) || new Set<string>();
    return linkedPaymentTotals.get(tx.expense_identification) === linkedLoanTotals.get(tx.expense_identification)
      && dates.size === 1 && dates.has(tx.transaction_date)
      && linkedExpenseFunding.get(tx.expense_identification) !== "mixed";
  }).map((tx) => tx.expense_identification!));
  const reconciledLinkedFunding = (tx: VehicleFinancingLedger["transactions"][number]) => {
    if (tx.expense_identification == null) return tx.funding_source || "unknown";
    if (!linkedExpensePaymentIds.has(tx.expense_identification)) return tx.funding_source || "unknown";
    if (linkedPaymentTotals.get(tx.expense_identification) !== linkedLoanTotals.get(tx.expense_identification)) return "unreconciled";
    const paymentDates = linkedPaymentDates.get(tx.expense_identification) || new Set<string>();
    if (paymentDates.size !== 1 || !paymentDates.has(tx.transaction_date)) return "unreconciled";
    return linkedExpenseFunding.get(tx.expense_identification) || "unknown";
  };
  const principalPaid = postedExpensePayments.filter(principalExpensePayment).filter((t) => !fullyReconciledLinkedExpenseIds.has(t.source_id))
    .reduce((sum, t) => sum + cents(t.amount_cents), 0) + periodLoanTransactions.reduce((sum, tx) => sum + Math.max(0, cents(tx.principal_cents)), 0);
  const interestPaid = postedExpensePayments.filter(interestExpensePayment).filter((t) => !fullyReconciledLinkedExpenseIds.has(t.source_id))
    .reduce((sum, t) => sum + cents(t.amount_cents), 0) + periodLoanTransactions.reduce((sum, tx) => sum + Math.max(0, cents(tx.interest_cents)), 0);
  const otherFinancingPaid = postedExpensePayments.filter(isUnsplitFinanceTransaction).filter((t) => !fullyReconciledLinkedExpenseIds.has(t.source_id))
    .reduce((sum, t) => sum + cents(t.amount_cents), 0) + periodLoanTransactions.reduce((sum, tx) => sum + Math.max(0, cents(tx.fees_cents)), 0);
  const loanTransactionsWithBusinessFunding = periodLoanTransactions.filter((tx) => reconciledLinkedFunding(tx) === "business_account");
  const businessPrincipalPaid = actualExpensePayments.filter((t) => principalExpensePayment(t) && !fullyReconciledLinkedExpenseIds.has(t.source_id)).reduce((sum, t) => sum + cents(t.amount_cents), 0)
    + loanTransactionsWithBusinessFunding.reduce((sum, tx) => sum + Math.max(0, cents(tx.principal_cents)), 0);
  const businessInterestPaid = actualExpensePayments.filter((t) => interestExpensePayment(t) && !fullyReconciledLinkedExpenseIds.has(t.source_id)).reduce((sum, t) => sum + cents(t.amount_cents), 0)
    + loanTransactionsWithBusinessFunding.reduce((sum, tx) => sum + Math.max(0, cents(tx.interest_cents)), 0);
  const businessOtherFinancingPaid = actualExpensePayments.filter((t) => isUnsplitFinanceTransaction(t) && !fullyReconciledLinkedExpenseIds.has(t.source_id)).reduce((sum, t) => sum + cents(t.amount_cents), 0)
    + loanTransactionsWithBusinessFunding.reduce((sum, tx) => sum + Math.max(0, cents(tx.fees_cents)), 0);
  const shareholderFinancingPaid = periodLoanTransactions.filter((tx) => reconciledLinkedFunding(tx) === "shareholder")
    .reduce((sum, tx) => sum + Math.max(0, cents(tx.principal_cents) + cents(tx.interest_cents) + cents(tx.fees_cents)), 0);
  const unclassifiedLoanFundingCents = periodLoanTransactions.filter((tx) => !["business_account", "shareholder"].includes(reconciledLinkedFunding(tx)))
    .reduce((sum, tx) => sum + Math.max(0, cents(tx.principal_cents) + cents(tx.interest_cents) + cents(tx.fees_cents)), 0);
  const operatingPaid = actualExpensePayments.filter((t) => t.expense_treatment !== "loan_principal" && t.expense_treatment !== "insurance_reimbursement" && !/principal/i.test(t.expense_category || "") && t.expense_treatment !== "capital" && !(/finance|loan/i.test(t.expense_category || "")))
    .reduce((sum, t) => sum + cents(t.amount_cents), 0);
  const capitalPaid = actualExpensePayments.filter((t) => t.expense_treatment === "capital").reduce((sum, t) => sum + cents(t.amount_cents), 0);
  const otherCashFlowCents = (input.otherCashFlows || []).filter((t) => inPeriod(t.transaction_date) && (input.vehicleId && input.vehicleId !== "all"
    ? t.vehicle_identification != null && carIds.has(t.vehicle_identification)
    : t.vehicle_identification == null || carIds.has(t.vehicle_identification))).reduce((sum, t) => sum + cents(t.amount_cents), 0);

  const accrued = expenses.filter((e) => inPeriod(e.incurred_date || e.date));
  const periodInsurance = new Map<number, { grossCents: number; renterCoveredCents: number; financingCents: number }>();
  const insurancePolicyReviewNotes = new Set<string>();
  const periodStart = bounds.start;
  const periodEnd = dateAt(utc(bounds.dayLimit) - dayMs);
  const insuranceExpenses = expenses.filter((expense) => isInsuranceExpense(expense) && (expense.recurring_monthly
    ? (expense.recurring_start_date || expense.date) <= periodEnd && (!expense.recurring_end_date || expense.recurring_end_date >= periodStart)
    : inPeriod(expense.incurred_date || expense.date)));
  if (hasPotentiallyDuplicateInsuranceExpenseRecords(insuranceExpenses)) insurancePolicyReviewNotes.add("Insurance records in the selected period share identical source details. All rows remain in totals until duplicate status is confirmed.");
  if (input.insuranceBreakdownForDateRange) for (const car of selectedCars) {
    let grossCents = 0, renterCoveredCents = 0, financingCents = 0;
    const recordPolicyMonth = (startDate: string, endDate: string) => {
      const breakdown = input.insuranceBreakdownForDateRange!(car, startDate, endDate);
      // The all-time P&L is historical actual/recorded insurance. Planning defaults
      // belong in a selected-period estimate and forecasts, not invented past costs.
      const allTimeActual = input.period === "all";
      grossCents += dollarsToCents(Number(allTimeActual ? (breakdown as any).policyBackedGross || 0 : breakdown.gross || 0));
      renterCoveredCents += dollarsToCents(Number(allTimeActual ? (breakdown as any).recordedRenterCovered || 0 : breakdown.renterCovered || 0));
      financingCents += dollarsToCents(Number(allTimeActual ? (breakdown as any).policyBackedFinancingCost || 0 : breakdown.pdProtectFinancingCost || 0));
      if (breakdown.provisional) insurancePolicyReviewNotes.add("A vehicle-specific insurance premium is provisional and remains an estimate pending policy verification.");
      for (const note of breakdown.reviewNotes || []) insurancePolicyReviewNotes.add(note);
    };
    if (input.period === "all") {
      const firstPolicyDate = (input.insurancePremiums || []).filter((row) => Number(row.vehicle_identification) === car.identification)
        .map((row) => row.effective_start).sort()[0];
      const startDate = firstPolicyDate && (!car.purchase_date || firstPolicyDate < car.purchase_date) ? firstPolicyDate : car.purchase_date || input.today;
      for (let cursor = `${startDate.slice(0, 7)}-01`; cursor < bounds.dayLimit;) {
        const [year, month] = cursor.slice(0, 7).split("-").map(Number);
        const nextMonth = dateAt(Date.UTC(year, month, 1));
        const endDate = dateAt(Math.min(utc(nextMonth) - dayMs, utc(bounds.dayLimit) - dayMs));
        if (endDate >= cursor) recordPolicyMonth(cursor, endDate);
        cursor = nextMonth;
      }
    } else if (bounds.dayLimit > bounds.start) {
      recordPolicyMonth(bounds.start, dateAt(utc(bounds.dayLimit) - dayMs));
    }
    periodInsurance.set(car.identification, { grossCents, renterCoveredCents, financingCents });
  }
  const recurringInsuranceByVehicle = new Map<number | null, number>();
  for (const expense of insuranceExpenses.filter((row) => Boolean(row.recurring_monthly))) {
    const vehicleId = expense.vehicle_identification == null ? null : Number(expense.vehicle_identification);
    const pdProtect = /pd\s*protect/i.test(`${expense.category || ""} ${expense.description || ""} ${expense.notes || ""}`);
    const coverageType = pdProtect ? "pd_protect" : "regular";
    const monthlyAmountCents = dollarsToCents(Math.abs(Number(expense.amount || 0)));
    const recurrenceStart = expense.recurring_start_date || expense.date;
    const recurrenceEndExclusive = expense.recurring_end_date
      ? dateAt(utc(expense.recurring_end_date) + dayMs)
      : bounds.dayLimit;
    const start = recurrenceStart > bounds.start ? recurrenceStart : bounds.start;
    const end = recurrenceEndExclusive < bounds.dayLimit ? recurrenceEndExclusive : bounds.dayLimit;
    let accruedCents = 0;
    for (let date = start; date < end; date = dateAt(utc(date) + dayMs)) {
      const [year, month] = date.slice(0, 7).split("-").map(Number);
      const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
      const matchingPolicy = vehicleId != null && (input.insurancePremiums || []).some((premium) => {
        if (Number(premium.vehicle_identification) !== vehicleId || (premium.coverage_type || "regular") !== coverageType
          || premium.effective_start > date || (premium.effective_end && premium.effective_end < date)) return false;
        const policyAmounts = [premium.actual_monthly_premium_cents, premium.monthly_installment_cents];
        if (premium.coverage_type === "pd_protect" && Number(premium.financing_term_months) > 0 && premium.total_policy_cost_cents != null)
          policyAmounts.push(Math.round(Number(premium.total_policy_cost_cents) / Number(premium.financing_term_months)));
        return policyAmounts.some((amount) => Number.isSafeInteger(Number(amount)) && Number(amount) === monthlyAmountCents);
      });
      if (!matchingPolicy) accruedCents += monthlyAmountCents / daysInMonth;
    }
    recurringInsuranceByVehicle.set(vehicleId, (recurringInsuranceByVehicle.get(vehicleId) || 0) + Math.round(accruedCents));
  }
  const recurringInsuranceCents = input.insuranceBreakdownForDateRange && input.period !== "all"
    ? 0
    : [...recurringInsuranceByVehicle.values()].reduce((sum, amount) => sum + amount, 0);
  const operatingAccrued = accrued.filter((e) => !isPrincipal(e) && !isCapital(e) && !isReimbursement(e) && !isInterest(e) && !isUnsplitFinance(e)
    && !(isInsuranceExpense(e) && (Boolean(e.recurring_monthly) || Boolean(input.insuranceBreakdownForDateRange && input.period !== "all"))));
  const policyGrossCents = [...periodInsurance.values()].reduce((sum, item) => sum + item.grossCents, 0);
  const policyCoveredCents = [...periodInsurance.values()].reduce((sum, item) => sum + item.renterCoveredCents, 0);
  const policyFinancingCents = [...periodInsurance.values()].reduce((sum, item) => sum + item.financingCents, 0);
  const operatingExpensesGrossCents = operatingAccrued.reduce((sum, e) => sum + expenseAmount(e), 0) + recurringInsuranceCents + policyGrossCents;
  const unclassifiedFinanceCents = accrued.filter((e) => isUnsplitFinance(e) && !linkedLoanExpenseIds.has(e.identification)).reduce((sum, e) => sum + expenseAmount(e), 0);
  const insuranceReimbursementsCents = accrued.filter(isReimbursement).reduce((sum, e) => sum + expenseAmount(e), 0) + policyCoveredCents;
  const operatingExpenseCents = operatingExpensesGrossCents - insuranceReimbursementsCents;
  const interestExpenseCents = accrued.filter((e) => isInterest(e) && !linkedLoanExpenseIds.has(e.identification)).reduce((sum, e) => sum + expenseAmount(e), 0)
    + policyFinancingCents
    + periodLoanTransactions.reduce((sum, tx) => sum + Math.max(0, cents(tx.interest_cents)), 0);
  const retainedDepositIncomeCents = txPeriod.filter((t) => t.transaction_date <= input.today && t.source_type === "rental" && t.type === "deposit_retained").reduce((sum, t) => sum + cents(t.amount_cents), 0);
  const otherRentalIncomeCents = retainedDepositIncomeCents;
  const expenseGroupsCents = {
    insurance: operatingAccrued.filter((e) => /insurance/i.test(e.category || "")).reduce((s, e) => s + expenseAmount(e), 0) + recurringInsuranceCents + policyGrossCents,
    maintenance: operatingAccrued.filter((e) => /repair|maintenance|tire/i.test(e.category || "")).reduce((s, e) => s + expenseAmount(e), 0),
    cleaning: operatingAccrued.filter((e) => /clean/i.test(e.category || "")).reduce((s, e) => s + expenseAmount(e), 0),
    charging: operatingAccrued.filter((e) => /charg/i.test(e.category || "")).reduce((s, e) => s + expenseAmount(e), 0),
    licensing: operatingAccrued.filter((e) => /licen|registration/i.test(e.category || "")).reduce((s, e) => s + expenseAmount(e), 0),
  };
  const rentalKm = relevantRentals.reduce((sum, r) => sum + distanceFor(r) * Math.min(1, overlapFor(r) / rentalDays(r)), 0);
  const estimatedRentalKm = relevantRentals.filter((r) => Boolean((r as any).__mileage_estimated)).reduce((sum, r) => sum + distanceFor(r) * Math.min(1, overlapFor(r) / rentalDays(r)), 0);
  const periodDays = dayCount(bounds.start, bounds.dayLimit);
  const activeRentalDays = activeRentals.reduce((sum, r) => sum + overlapDays(r.start_date, r.end_date, bounds.start, bounds.dayLimit), 0);
  const occupiedRentalDays = rentals.reduce((sum, r) => sum + overlapDays(r.start_date, r.end_date, bounds.start, bounds.dayLimit), 0);
  const bookedRentalDays = relevantRentals.reduce((sum, r) => sum + overlapFor(r), 0);
  const completedRentalDays = relevantRentals.filter((r) => r.end_date < input.today || r.end_date === input.today && r.start_date !== r.end_date)
    .reduce((sum, r) => sum + overlapDays(r.start_date, r.end_date, bounds.start, bounds.end < input.today ? bounds.end : input.today), 0);
  const vehicleDays = selectedCars.reduce((sum, car) => {
    const start = car.purchase_date && car.purchase_date > bounds.start ? car.purchase_date : bounds.start;
    return sum + dayCount(start, bounds.dayLimit);
  }, 0);
  const vehicleAvailableFrom = new Map(selectedCars.filter((car) => Boolean(car.purchase_date)).map((car) => [car.identification, car.purchase_date!]));
  const blockedVehicleDays = unavailableVehicleDays({ vehicleIds: carIds, start: bounds.start, end: bounds.dayLimit,
    blocks: input.availabilityBlocks || [], rentals, vehicleAvailableFrom });
  const availableVehicleDays = Math.max(0, vehicleDays - blockedVehicleDays);
  const utilization = availableVehicleDays ? Math.min(1, occupiedRentalDays / availableVehicleDays) : 0;

  const depreciationForCar = (car: Car) => {
    if (car.depreciation_model === "declining_balance") {
      return timeBasedVehicleDepreciationCents(car, bounds.start, bounds.dayLimit) ?? 0;
    }
    const km = relevantRentals.filter((r) => r.vehicle_identification === car.identification)
      .reduce((s, r) => s + distanceFor(r) * Math.min(1, overlapFor(r) / rentalDays(r)), 0);
    return dollarsToCents(km * Number(car.depreciation_per_km || 0));
  };
  const depreciationCents = selectedCars.reduce((sum, car) => sum + depreciationForCar(car), 0);

  const forecastStart = dateAt(utc(input.today) + dayMs);
  const forecastEnd = dateAt(utc(forecastStart) + 30 * dayMs);
  const futureRentals = rentals.filter((r) => r.end_date > forecastStart && r.start_date < forecastEnd);
  const forecastRevenueCents = futureRentals.reduce((sum, r) => {
    const days = overlapDays(r.start_date, r.end_date, forecastStart, forecastEnd);
    const futureStart = r.start_date > forecastStart ? r.start_date : forecastStart;
    const remainingServiceDays = dayCount(futureStart, r.end_date);
    const remainingValue = Math.max(0, totalFor(r) - earnedToDate(r));
    return sum + (remainingServiceDays ? Math.round(remainingValue * Math.min(1, days / remainingServiceDays)) : 0);
  }, 0);
  const futureWindowStart = input.period === "all"
    ? forecastStart
    : bounds.start > forecastStart ? bounds.start : forecastStart;
  const confirmedFutureRevenueCents = rentals
    .filter((r) => r.accounting_review_status === "confirmed")
    .reduce((sum, r) => {
      const days = r.start_date === r.end_date
        ? (r.start_date >= futureWindowStart && (input.period === "all" || r.start_date < bounds.end) ? 1 : 0)
        : dayCount(
          r.start_date > futureWindowStart ? r.start_date : futureWindowStart,
          input.period === "all" || r.end_date < bounds.end ? r.end_date : bounds.end,
        );
      if (days <= 0) return sum;
      const serviceDays = rentalDays(r);
      const amount = days >= serviceDays ? totalFor(r) : Math.round(totalFor(r) * days / serviceDays);
      return sum + amount;
    }, 0);
  const forecastRecurringCents = expenses.filter((e) => {
    const recurringStart = e.recurring_start_date || e.date;
    return Boolean(e.recurring_monthly)
      && recurringStart < forecastEnd
      && (!e.recurring_end_date || e.recurring_end_date >= forecastStart)
      && !isFinance(e) && !isCapital(e) && !isReimbursement(e)
      && !(input.insuranceCostForMonth && e.vehicle_identification != null && isInsuranceExpense(e));
  })
    .reduce((sum, e) => sum + expenseAmount(e), 0);
  let forecastInsuranceCents = 0;
  let forecastInsuranceGrossCents = 0;
  let forecastInsuranceRenterCoveredCents = 0;
  let forecastInsuranceFinancingCents = 0;
  let forecastInsuranceScheduledCashCents = 0;
  if (input.insuranceBreakdownForDateRange) {
    const windowEndInclusive = dateAt(utc(forecastEnd) - dayMs);
    for (const car of selectedCars) {
      const breakdown = input.insuranceBreakdownForDateRange(car, forecastStart, windowEndInclusive);
      forecastInsuranceGrossCents += dollarsToCents(breakdown.gross);
      forecastInsuranceRenterCoveredCents += dollarsToCents(breakdown.renterCovered);
      forecastInsuranceFinancingCents += dollarsToCents(breakdown.pdProtectFinancingCost || 0);
      forecastInsuranceScheduledCashCents += dollarsToCents(breakdown.pdProtectScheduledCash || 0);
      forecastInsuranceCents += dollarsToCents(breakdown.netBusiness);
    }
  } else if (input.insuranceCostForMonth) {
    for (const car of selectedCars) {
      for (let cursor = forecastStart; cursor < forecastEnd;) {
        const month = cursor.slice(0, 7);
        const [year, monthNumber] = month.split("-").map(Number);
        const monthStart = `${month}-01`;
        const monthEnd = dateAt(Date.UTC(year, monthNumber, 1));
        const daysInMonth = dayCount(monthStart, monthEnd);
        const daysInForecast = overlapDays(forecastStart, forecastEnd, monthStart, monthEnd);
        const estimated = Math.round(dollarsToCents(input.insuranceCostForMonth(car, month)) * daysInForecast / daysInMonth);
        forecastInsuranceCents += estimated;
        forecastInsuranceGrossCents += estimated;
        cursor = monthEnd;
      }
    }
  }
  const loanBalanceForCar = (car: Car) => {
    const ledger = loanLedgers[car.identification];
    const reconciliation = [...(ledger?.reconciliations || [])].filter((row) => row.effective_date <= input.today).sort((a, b) => b.effective_date.localeCompare(a.effective_date))[0];
    const carStatementDate = car.loan_balance_effective_date && car.loan_balance_effective_date <= input.today ? car.loan_balance_effective_date : null;
    const legacyBalance = carStatementDate ? { date: carStatementDate, balance: dollarsToCents(car.loan_current_balance), source: "unverified legacy balance" } : null;
    const reconciledBalance = reconciliation ? { date: reconciliation.effective_date, balance: Math.max(0, cents(reconciliation.balance_cents)), source: "statement-reconciled balance" } : null;
    const balanceBasis = reconciledBalance && (!legacyBalance || reconciledBalance.date >= legacyBalance.date) ? reconciledBalance : legacyBalance;
    const principalSinceBasis = postedLoanTransactions.filter((tx) => tx.vehicle_identification === car.identification && (!balanceBasis || tx.transaction_date > balanceBasis.date))
      .reduce((sum, tx) => sum + Math.max(0, cents(tx.principal_cents)), 0);
    const original = Math.max(0, dollarsToCents(car.loan_original_amount));
    const unverifiedCurrentBalance = Math.max(0, dollarsToCents(car.loan_current_balance));
    const hasPostedLoanTransaction = postedLoanTransactions.some((tx) => tx.vehicle_identification === car.identification);
    const hasFinancingIdentity = Boolean(car.loan_lender?.trim() || car.loan_agreement_reference?.trim() || car.loan_first_payment_date || balanceBasis || unverifiedCurrentBalance > 0 || original > 0 && hasPostedLoanTransaction);
    if (!balanceBasis && !hasFinancingIdentity) return { balance: null, postedPrincipalPaid: null, inferredPrincipalReduction: null, source: "no balance record or identified loan" };
    const postedExpensePrincipal = transactions.filter((tx) => tx.source_type === "expense" && tx.transaction_date <= input.today
      && (tx.expense_treatment === "loan_principal" || /principal/i.test(tx.expense_category || "")) && !linkedLoanExpenseIds.has(tx.source_id));
    const expensePrincipalSinceStatement = postedExpensePrincipal.filter((tx) => tx.vehicle_identification === car.identification && (!balanceBasis || tx.transaction_date > balanceBasis.date))
      .reduce((sum, tx) => sum + Math.max(0, cents(tx.amount_cents)), 0);
    const postedPrincipalPaid = postedLoanTransactions.filter((tx) => tx.vehicle_identification === car.identification).reduce((sum, tx) => sum + Math.max(0, cents(tx.principal_cents)), 0)
      + postedExpensePrincipal.filter((tx) => tx.vehicle_identification === car.identification).reduce((sum, tx) => sum + Math.max(0, cents(tx.amount_cents)), 0);
    if (!balanceBasis && unverifiedCurrentBalance <= 0 && original <= 0)
      return { balance: null, balanceKnown: false, postedPrincipalPaid, inferredPrincipalReduction: null, source: "Loan identified; original principal and dated balance missing" };
    const balance = Math.max(0, (balanceBasis?.balance ?? (unverifiedCurrentBalance > 0 ? unverifiedCurrentBalance : original)) - principalSinceBasis - expensePrincipalSinceStatement);
    const inferredPrincipalReduction = Math.max(0, original - balance - postedPrincipalPaid);
    const hasPostedAfterBasis = Boolean(balanceBasis && postedLoanTransactions.some((tx) => tx.vehicle_identification === car.identification && tx.transaction_date > balanceBasis.date)
      || balanceBasis && postedExpensePrincipal.some((tx) => tx.vehicle_identification === car.identification && tx.transaction_date > balanceBasis.date));
    const source = balanceBasis ? `${hasPostedAfterBasis ? "Estimate based on" : ""} ${balanceBasis.source} as of ${balanceBasis.date}${hasPostedAfterBasis ? " less posted principal" : ""}`.trim() : unverifiedCurrentBalance > 0
      ? "Unverified legacy balance without effective date"
      : postedPrincipalPaid > 0
      ? "Estimate from original principal less posted principal; no statement on file"
      : "Original principal estimate; no posted principal transactions or statement on file";
    return { balance, balanceKnown: Boolean(balanceBasis || unverifiedCurrentBalance > 0), postedPrincipalPaid, inferredPrincipalReduction, source };
  };
  const scheduledLoans = selectedCars.map((car) => {
    const amount = Math.max(0, Math.round(Number(car.loan_monthly_payment || 0) * 100));
    const balanceRecord = loanBalanceForCar(car);
    const ledgerHasReconciliation = (loanLedgers[car.identification]?.reconciliations || []).some((row) => row.effective_date <= input.today);
    const hasBalanceEvidence = Boolean(car.loan_balance_effective_date && car.loan_balance_effective_date <= input.today) || ledgerHasReconciliation || balanceRecord.postedPrincipalPaid != null;
    const balanceUnknown = !balanceRecord.balanceKnown;
    const paidOff = hasBalanceEvidence && balanceRecord.balance === 0;
    const hasMonthlySchedule = Boolean(car.loan_first_payment_date) && String(car.loan_payment_frequency || "Monthly").toLowerCase() === "monthly";
    const dates = monthlyPaymentDates(car, forecastStart, forecastEnd);
    const count = dates.length || (hasMonthlySchedule ? 0 : 1);
    const scheduledCents = amount && !paidOff ? amount * count : 0;
    const dateUnknown = scheduledCents > 0 && dates.length === 0;
    const schedule = dates.map((date) => ({ vehicle_identification: car.identification, date, amount_cents: amount, balance_unverified: balanceUnknown, date_unverified: false }));
    if (dateUnknown) schedule.push({ vehicle_identification: car.identification, date: "", amount_cents: amount, balance_unverified: balanceUnknown, date_unverified: true });
    return { car, amountCents: scheduledCents, uncertainCents: balanceUnknown || dateUnknown ? scheduledCents : 0,
      balanceUncertainCents: balanceUnknown ? scheduledCents : 0, dateUncertainCents: dateUnknown ? scheduledCents : 0,
      balanceCents: balanceRecord.balance, schedule };
  });
  const scheduledLoanCents = scheduledLoans.reduce((sum, item) => sum + item.amountCents, 0);
  const forecastLoanPaymentUncertainCents = scheduledLoans.reduce((sum, item) => sum + item.uncertainCents, 0);
  const forecastLoanPaymentBalanceUncertainCents = scheduledLoans.reduce((sum, item) => sum + item.balanceUncertainCents, 0);
  const forecastLoanPaymentDateUncertainCents = scheduledLoans.reduce((sum, item) => sum + item.dateUncertainCents, 0);
  const forecastInterestCents = scheduledLoans.reduce((sum, item) => {
    const balance = Math.max(0, item.balanceCents || 0) / 100;
    const interest = Math.round(balance * Math.max(0, Number(item.car.loan_annual_interest_rate || 0)) / 1200 * 100);
    return sum + (item.amountCents ? Math.min(Math.round(Number(item.car.loan_monthly_payment || 0) * 100), interest) : 0);
  }, 0);
  const forecastInterestUncertainVehicleCount = scheduledLoans.filter((item) => item.amountCents > 0 && item.uncertainCents > 0).length;
  const activeRevenueEarnedCents = activeRentals.reduce((sum, r) => sum + earnedForPeriod(r), 0);
  const rentalCollected = isSingleVehicleView
    ? [...periodCollectionsBySegment.entries()].reduce((sum, [key, amount]) => {
      const vehicleId = Number(key.split("|")[1]);
      return carIds.has(vehicleId) ? sum + amount : sum;
    }, 0)
    : rentalCollectedCents;
  const deposits = isSingleVehicleView ? null : depositsCents;
  const netCashFlowCents = isSingleVehicleView ? null : rentalCollectedCents + insuranceReceipts + depositsCents + otherCashFlowCents - operatingPaid - businessInterestPaid - businessPrincipalPaid - businessOtherFinancingPaid - capitalPaid;

  return {
    bounds, activeRows, activeCount: activeRentalIds.size, assignmentReviewRows, assignmentMileageReviewRows,
    unallocatedAssignmentRevenueCents: assignmentReviewRows.reduce((sum, row) => sum + row.unallocated_revenue_cents, 0),
    bookedCents, confirmedBookedCents, earnedCents, estimatedEarnedCents, postedEarnedCents: Math.max(0, earnedCents - estimatedEarnedCents), rentalCollectedCents: rentalCollected,
    outstandingCents, earnedUnpaidCents, futureCents,
    activeRevenueEarnedCents, activeRemainingCents: activeRows.reduce((s, r) => s + r.remainingCents, 0),
    activeRentalDays, occupiedRentalDays, bookedRentalDays, completedRentalDays, periodDays, vehicleDays, blockedVehicleDays, availableVehicleDays, utilization,
    rentalKm, estimatedRentalKm, rentalCount: relevantBookingCount,
    averageRevenuePerBookingCents: relevantBookingCount ? Math.round(bookedCents / relevantBookingCount) : 0,
    averageKmPerBooking: relevantBookingCount ? rentalKm / relevantBookingCount : 0,
    averageKmPerRentalDay: bookedRentalDays ? rentalKm / bookedRentalDays : 0,
    averageRevenuePerRentalDayCents: bookedRentalDays ? Math.round(bookedCents / bookedRentalDays) : 0,
    operatingExpenseCents, operatingExpensesGrossCents, insuranceReimbursementsCents, expenseGroupsCents, interestExpenseCents, unclassifiedFinanceCents, otherRentalIncomeCents,
    insurancePolicyReviewNotes: [...insurancePolicyReviewNotes],
    // Operating profit excludes financing interest. The separate net result
    // below deducts interest and depreciation, matching forecast definitions.
    operatingProfitBeforeInterestCents: earnedCents + otherRentalIncomeCents - operatingExpenseCents,
    operatingProfitCents: earnedCents + otherRentalIncomeCents - operatingExpenseCents,
    depreciationCents,
    netOperatingResultCents: earnedCents + otherRentalIncomeCents - operatingExpenseCents - interestExpenseCents - depreciationCents,
    rentalCollected, deposits, insuranceReceipts,
    operatingPaidCents: operatingPaid, interestPaidCents: interestPaid, principalPaidCents: principalPaid,
    otherFinancingPaidCents: otherFinancingPaid, businessInterestPaidCents: businessInterestPaid,
    businessPrincipalPaidCents: businessPrincipalPaid, businessOtherFinancingPaidCents: businessOtherFinancingPaid,
    shareholderFinancingPaidCents: shareholderFinancingPaid, unclassifiedLoanFundingCents,
    capitalPaidCents: capitalPaid,
    otherCashFlowCents,
    netCashFlowCents,
    analyticallyAllocatedRentalCashCents,
    rentalCashUnallocatedPeriodCents,
    rentalCashUnallocatedAsOfCents,
    forecastRevenueCents, forecastExpenseCents: forecastRecurringCents + forecastInsuranceCents,
    forecastInsuranceGrossCents,
    forecastInsuranceRenterCoveredCents,
    forecastInsuranceNetCents: forecastInsuranceCents,
    forecastInsuranceFinancingCents,
    forecastInsuranceScheduledCashCents,
    confirmedFutureRevenueCents,
    forecastLoanPaymentCents: scheduledLoanCents, forecastInterestCents,
    forecastLoanPaymentUncertainCents,
    forecastLoanPaymentBalanceUncertainCents,
    forecastLoanPaymentDateUncertainCents,
    forecastLoanPaymentSchedule: scheduledLoans.flatMap((item) => item.schedule),
    forecastOperatingProfitCents: forecastRevenueCents - forecastRecurringCents - forecastInsuranceCents,
    forecastInterestUncertainVehicleCount,
    forecastProfitAfterInterestCents: forecastInterestUncertainVehicleCount ? null : forecastRevenueCents - forecastRecurringCents - forecastInsuranceCents - forecastInterestCents - forecastInsuranceFinancingCents,
    forecastNetProfitAfterInterestCents: forecastInterestUncertainVehicleCount ? null : forecastRevenueCents - forecastRecurringCents - forecastInsuranceCents - forecastInterestCents - forecastInsuranceFinancingCents,
    // Contracted service revenue is not a cash receipt. Payment due/collection
    // dates and reliable actual expense/loan payment schedules are not available
    // on this calculation input, so a cash forecast would imply unsupported receipts.
    forecastCashFlowCents: null,
    vehicleEconomics: selectedCars.map((car) => {
      const carRentals = rentals.filter((r) => r.vehicle_identification === car.identification);
      const carExpenses = accrued.filter((e) => e.vehicle_identification === car.identification);
      const revenueCents = carRentals.reduce((s, r) => s + earnedForPeriod(r), 0);
      const monthlyRevenueCents = carRentals.filter((r) => r.rental_type === "monthly").reduce((s, r) => s + earnedForPeriod(r), 0);
      const shortTermRevenueCents = carRentals.filter((r) => r.rental_type !== "monthly").reduce((s, r) => s + earnedForPeriod(r), 0);
      const policyInsurance = periodInsurance.get(car.identification) || { grossCents: 0, renterCoveredCents: 0, financingCents: 0 };
      const carRecurringInsuranceCents = input.insuranceBreakdownForDateRange && input.period !== "all"
        ? 0
        : recurringInsuranceByVehicle.get(car.identification) || 0;
      const expensesCents = carExpenses.filter((e) => !(isInsuranceExpense(e) && (Boolean(e.recurring_monthly) || Boolean(input.insuranceBreakdownForDateRange && input.period !== "all"))) && !isPrincipal(e) && !isCapital(e) && !isReimbursement(e) && !isInterest(e) && !isUnsplitFinance(e)).reduce((s, e) => s + expenseAmount(e), 0)
        + carRecurringInsuranceCents + policyInsurance.grossCents - policyInsurance.renterCoveredCents;
      const reimbursementsCents = carExpenses.filter(isReimbursement).reduce((s, e) => s + expenseAmount(e), 0);
      const carPostedLoanTransactions = periodLoanTransactions.filter((tx) => tx.vehicle_identification === car.identification);
      const interestCents = carExpenses.filter((e) => isInterest(e) && !linkedLoanExpenseIds.has(e.identification)).reduce((s, e) => s + expenseAmount(e), 0)
        + carPostedLoanTransactions.reduce((sum, tx) => sum + Math.max(0, cents(tx.interest_cents)), 0) + policyInsurance.financingCents;
      const depreciation = depreciationForCar(car);
      const loan = loanBalanceForCar(car);
      const unreconciledLegacyFinanceCents = carExpenses.filter((e) => isFinance(e) && !expenseIdsWithPostedPayments.has(e.identification) && !linkedLoanExpenseIds.has(e.identification)).reduce((sum, e) => sum + expenseAmount(e), 0);
      return {
        car, loanBalanceCents: loan.balance, loanBalanceSource: loan.source,
        postedPrincipalPaidCents: loan.postedPrincipalPaid, inferredPrincipalReductionCents: loan.inferredPrincipalReduction, unreconciledLegacyFinanceCents,
        vehicleValueCents: dollarsToCents(car.current_value), revenueCents, monthlyRevenueCents, shortTermRevenueCents, depreciationCents: depreciation,
        netOperatingResultCents: revenueCents - expensesCents + reimbursementsCents - interestCents - depreciation,
      };
    }),
    activeRentalRows: activeRows,
    cashRows: txPeriod,
    totalContractCents: relevantRentals.reduce((s, r) => s + totalFor(r), 0),
  };
}
