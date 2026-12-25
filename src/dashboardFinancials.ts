import type { Car, Expense, FleetAvailabilityBlock, Rental } from "./model";
import { isInsuranceExpense, rentalAssignmentSegments } from "./financialCalculations";
import { unavailableVehicleDays } from "./availabilityAccounting";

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
export type RecognizedRentalRevenue = { rental_identification: number; vehicle_identification: number; month: string; revenue_cents: number };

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

/**
 * The supplied rental revenue is already calculated from the booking terms,
 * including any retained-deposit income net of reimbursements and mileage.
 * Keep deposits out of this adapter so those amounts are not deducted twice.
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
  recognizedRentalRevenue?: RecognizedRentalRevenue[];
  otherCashFlows?: { transaction_date: string; vehicle_identification: number | null; amount_cents: number }[];
  availabilityBlocks?: FleetAvailabilityBlock[];
  cancelledRentalIds?: number[];
  period: string;
  today: string;
  allThroughToday?: boolean;
  vehicleId?: string;
  rentalValue: (rental: Rental) => number;
  insuranceCostForMonth?: (car: Car, month: string) => number;
}) {
  const bounds = periodFor(input.period, input.today, Boolean(input.allThroughToday));
  const todayExclusive = dateAt(utc(input.today) + dayMs);
  const selectedCars = input.vehicleId && input.vehicleId !== "all"
    ? input.cars.filter((car) => String(car.identification) === input.vehicleId)
    : input.cars;
  const isSingleVehicleView = Boolean(input.vehicleId && input.vehicleId !== "all");
  const carIds = new Set(selectedCars.map((car) => car.identification));
  const allVehicleIds = new Set(input.cars.map((car) => car.identification));
  const cancelled = new Set(input.cancelledRentalIds || []);
  const assignmentReviewRows: { rental_identification: number; reason: string; unallocated_revenue_cents: number }[] = [];
  const assignmentMileageReviewRows: { rental_identification: number; source_kilometres: number; assigned_kilometres: number; discrepancy_kilometres: number; has_estimated_mileage: boolean }[] = [];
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
    return result.segments.map((segment) => {
      return { ...segment, __split_vehicle_assignment: result.segments.length > 1,
        __assigned_revenue_cents: segment.allocatedRevenueCents, __assigned_km: segment.assignedKilometres,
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
  const recognizedRows = input.recognizedRentalRevenue || [];
  const recognizedByKey = new Map<string, number>();
  const recognizedRentalMonthKeys = new Set<string>();
  for (const row of recognizedRows) {
    const rentalMonthKey = `${row.rental_identification}|${row.month}`;
    const key = `${rentalMonthKey}|${row.vehicle_identification}`;
    recognizedRentalMonthKeys.add(rentalMonthKey);
    recognizedByKey.set(key, (recognizedByKey.get(key) || 0) + cents(row.revenue_cents));
  }
  const recognizedFor = (r: Rental, month: string) => recognizedByKey.get(`${r.identification}|${month}|${r.vehicle_identification}`);
  const earnedForPeriod = (r: Rental) => {
    if (input.period !== "all") {
      const rentalMonthKey = `${r.identification}|${input.period}`;
      const posted = recognizedFor(r, input.period);
      if (posted != null) return posted;
      // If the month has any posted vehicle recognition, do not fill an absent
      // vehicle row with an estimate. That would silently mix posted and estimated values.
      return recognizedRentalMonthKeys.has(rentalMonthKey) ? 0 : allocated(r, earnedDays(r));
    }
    const serviceStartMonth = r.start_date.slice(0, 7);
    const serviceEnd = dateAt(Math.min(utc(r.end_date), utc(bounds.dayLimit)));
    let postedCents = 0;
    let hasPosted = false;
    for (let cursor = serviceStartMonth; cursor <= serviceEnd.slice(0, 7);) {
      const posted = recognizedFor(r, cursor);
      if (posted != null) { postedCents += posted; hasPosted = true; }
      const [year, month] = cursor.split("-").map(Number);
      cursor = dateAt(Date.UTC(year, month, 1)).slice(0, 7);
    }
    if (hasPosted) return postedCents;
    return allocated(r, earnedDays(r));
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
        else if (!recognizedRentalMonthKeys.has(`${r.identification}|${cursor}`)) earnedCents += allocated(r, days);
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
  const expenseIdsWithPostedPayments = new Set(transactions.filter((t) => t.source_type === "expense").map((t) => t.source_id));
  const directFinanceEntries = expenses.filter((e) => isFinance(e) && inPeriod(e.date) && !expenseIdsWithPostedPayments.has(e.identification));
  const principalPaid = actualExpensePayments.filter((t) => t.expense_treatment === "loan_principal" || /principal/i.test(t.expense_category || ""))
    .reduce((sum, t) => sum + cents(t.amount_cents), 0) + directFinanceEntries.filter(isPrincipal).reduce((sum, e) => sum + expenseAmount(e), 0);
  const interestPaid = actualExpensePayments.filter((t) => /interest/i.test(t.expense_category || "") && /finance|loan/i.test(t.expense_category || ""))
    .reduce((sum, t) => sum + cents(t.amount_cents), 0) + directFinanceEntries.filter(isInterest).reduce((sum, e) => sum + expenseAmount(e), 0);
  const otherFinancingPaid = directFinanceEntries.filter(isUnsplitFinance).reduce((sum, e) => sum + expenseAmount(e), 0)
    + actualExpensePayments.filter(isUnsplitFinanceTransaction).reduce((sum, t) => sum + cents(t.amount_cents), 0);
  const operatingPaid = actualExpensePayments.filter((t) => t.expense_treatment !== "loan_principal" && t.expense_treatment !== "insurance_reimbursement" && !/principal/i.test(t.expense_category || "") && t.expense_treatment !== "capital" && !(/finance|loan/i.test(t.expense_category || "")))
    .reduce((sum, t) => sum + cents(t.amount_cents), 0);
  const capitalPaid = actualExpensePayments.filter((t) => t.expense_treatment === "capital").reduce((sum, t) => sum + cents(t.amount_cents), 0);
  const otherCashFlowCents = (input.otherCashFlows || []).filter((t) => inPeriod(t.transaction_date) && (input.vehicleId && input.vehicleId !== "all"
    ? t.vehicle_identification != null && carIds.has(t.vehicle_identification)
    : t.vehicle_identification == null || carIds.has(t.vehicle_identification))).reduce((sum, t) => sum + cents(t.amount_cents), 0);

  const accrued = expenses.filter((e) => inPeriod(e.incurred_date || e.date));
  const unclassifiedFinanceCents = accrued.filter(isUnsplitFinance).reduce((sum, e) => sum + expenseAmount(e), 0);
  const operatingExpensesGrossCents = accrued.filter((e) => !isPrincipal(e) && !isCapital(e) && !isReimbursement(e) && !isInterest(e) && !isUnsplitFinance(e))
    .reduce((sum, e) => sum + expenseAmount(e), 0);
  const operatingAccrued = accrued.filter((e) => !isPrincipal(e) && !isCapital(e) && !isReimbursement(e) && !isInterest(e) && !isUnsplitFinance(e));
  const insuranceReimbursementsCents = accrued.filter(isReimbursement).reduce((sum, e) => sum + expenseAmount(e), 0);
  const operatingExpenseCents = operatingExpensesGrossCents - insuranceReimbursementsCents;
  const interestExpenseCents = accrued.filter(isInterest).reduce((sum, e) => sum + expenseAmount(e), 0);
  const retainedDepositIncomeCents = txPeriod.filter((t) => t.source_type === "rental" && t.type === "deposit_retained").reduce((sum, t) => sum + cents(t.amount_cents), 0);
  const otherRentalIncomeCents = retainedDepositIncomeCents;
  const expenseGroupsCents = {
    insurance: operatingAccrued.filter((e) => /insurance/i.test(e.category || "")).reduce((s, e) => s + expenseAmount(e), 0),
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
    const carStart = car.purchase_date && car.purchase_date > bounds.start ? car.purchase_date : bounds.start;
    const days = dayCount(carStart, bounds.dayLimit);
    if (car.depreciation_model === "declining_balance") {
      const base = Math.max(0, Number(car.purchase_price || 0) - Number(car.residual_value || 0));
      return Math.round(base * Math.max(0, Number(car.annual_decline_rate || 0)) * days / 365 * 100);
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
  if (input.insuranceCostForMonth) {
    for (const car of selectedCars) {
      for (let cursor = forecastStart; cursor < forecastEnd;) {
        const month = cursor.slice(0, 7);
        const [year, monthNumber] = month.split("-").map(Number);
        const monthStart = `${month}-01`;
        const monthEnd = dateAt(Date.UTC(year, monthNumber, 1));
        const daysInMonth = dayCount(monthStart, monthEnd);
        const daysInForecast = overlapDays(forecastStart, forecastEnd, monthStart, monthEnd);
        forecastInsuranceCents += Math.round(dollarsToCents(input.insuranceCostForMonth(car, month)) * daysInForecast / daysInMonth);
        cursor = monthEnd;
      }
    }
  }
  const scheduledLoanCents = selectedCars.reduce((sum, car) => sum + (Number(car.loan_current_balance || 0) > 0 ? Math.max(0, Math.round(Number(car.loan_monthly_payment || 0) * 100)) : 0), 0);
  const forecastInterestCents = selectedCars.reduce((sum, car) => {
    const balance = Math.max(0, Number(car.loan_current_balance || 0));
    const interest = Math.round(balance * Math.max(0, Number(car.loan_annual_interest_rate || 0)) / 1200 * 100);
    return sum + (balance > 0 ? Math.min(Math.round(Number(car.loan_monthly_payment || 0) * 100), interest) : 0);
  }, 0);
  const activeRevenueEarnedCents = activeRentals.reduce((sum, r) => sum + earnedForPeriod(r), 0);
  const rentalCollected = isSingleVehicleView
    ? [...periodCollectionsBySegment.entries()].reduce((sum, [key, amount]) => {
      const vehicleId = Number(key.split("|")[1]);
      return carIds.has(vehicleId) ? sum + amount : sum;
    }, 0)
    : rentalCollectedCents;
  const deposits = isSingleVehicleView ? null : depositsCents;
  const netCashFlowCents = isSingleVehicleView ? null : rentalCollectedCents + insuranceReceipts + depositsCents + otherCashFlowCents - operatingPaid - interestPaid - principalPaid - otherFinancingPaid - capitalPaid;

  return {
    bounds, activeRows, activeCount: activeRentalIds.size, assignmentReviewRows, assignmentMileageReviewRows,
    unallocatedAssignmentRevenueCents: assignmentReviewRows.reduce((sum, row) => sum + row.unallocated_revenue_cents, 0),
    bookedCents, confirmedBookedCents, earnedCents, rentalCollectedCents: rentalCollected,
    outstandingCents, earnedUnpaidCents, futureCents,
    activeRevenueEarnedCents, activeRemainingCents: activeRows.reduce((s, r) => s + r.remainingCents, 0),
    activeRentalDays, occupiedRentalDays, bookedRentalDays, completedRentalDays, periodDays, vehicleDays, blockedVehicleDays, availableVehicleDays, utilization,
    rentalKm, estimatedRentalKm, rentalCount: relevantBookingCount,
    averageRevenuePerBookingCents: relevantBookingCount ? Math.round(bookedCents / relevantBookingCount) : 0,
    averageKmPerBooking: relevantBookingCount ? rentalKm / relevantBookingCount : 0,
    averageKmPerRentalDay: bookedRentalDays ? rentalKm / bookedRentalDays : 0,
    averageRevenuePerRentalDayCents: bookedRentalDays ? Math.round(bookedCents / bookedRentalDays) : 0,
    operatingExpenseCents, operatingExpensesGrossCents, insuranceReimbursementsCents, expenseGroupsCents, interestExpenseCents, unclassifiedFinanceCents, otherRentalIncomeCents,
    operatingProfitCents: earnedCents + otherRentalIncomeCents - operatingExpenseCents - interestExpenseCents,
    depreciationCents,
    netOperatingResultCents: earnedCents + otherRentalIncomeCents - operatingExpenseCents - interestExpenseCents - depreciationCents,
    rentalCollected, deposits, insuranceReceipts,
    operatingPaidCents: operatingPaid, interestPaidCents: interestPaid, principalPaidCents: principalPaid,
    otherFinancingPaidCents: otherFinancingPaid,
    capitalPaidCents: capitalPaid,
    otherCashFlowCents,
    netCashFlowCents,
    analyticallyAllocatedRentalCashCents,
    rentalCashUnallocatedPeriodCents,
    rentalCashUnallocatedAsOfCents,
    forecastRevenueCents, forecastExpenseCents: forecastRecurringCents + forecastInsuranceCents,
    confirmedFutureRevenueCents,
    forecastLoanPaymentCents: scheduledLoanCents, forecastInterestCents,
    forecastOperatingProfitCents: forecastRevenueCents - forecastRecurringCents - forecastInsuranceCents,
    forecastProfitAfterInterestCents: forecastRevenueCents - forecastRecurringCents - forecastInsuranceCents - forecastInterestCents,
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
      const expensesCents = carExpenses.filter((e) => !isPrincipal(e) && !isCapital(e) && !isReimbursement(e) && !isInterest(e) && !isUnsplitFinance(e)).reduce((s, e) => s + expenseAmount(e), 0);
      const reimbursementsCents = carExpenses.filter(isReimbursement).reduce((s, e) => s + expenseAmount(e), 0);
      const interestCents = carExpenses.filter(isInterest).reduce((s, e) => s + expenseAmount(e), 0);
      const depreciation = depreciationForCar(car);
      return {
        car, loanBalanceCents: dollarsToCents(car.loan_current_balance),
        principalRepaidCents: Math.max(0, dollarsToCents(car.loan_original_amount) - dollarsToCents(car.loan_current_balance)),
        vehicleValueCents: dollarsToCents(car.current_value), revenueCents, monthlyRevenueCents, shortTermRevenueCents,
        operatingProfitCents: revenueCents - expensesCents + reimbursementsCents - interestCents - depreciation,
      };
    }),
    activeRentalRows: activeRows,
    cashRows: txPeriod,
    totalContractCents: relevantRentals.reduce((s, r) => s + totalFor(r), 0),
  };
}
