import { calculateShortTermPrice } from "./rentalModels";

export type JournalLine = {
  accountCode: string;
  debitCents: number;
  creditCents: number;
  vehicleId?: number | null;
  rentalId?: number | null;
  expenseId?: number | null;
};

export type RentalPaymentStatus =
  | "unpaid"
  | "partially_paid"
  | "paid"
  | "overpaid"
  | "refunded"
  | "partially_refunded";

export const moneyToCents = (amount: number) => {
  if (!Number.isFinite(amount)) throw new Error("Amount must be a finite number");
  return Math.round((amount + Number.EPSILON) * 100);
};

export const centsToMoney = (cents: number) => cents / 100;

export const calculateRentalContractCents = (rental: {
  booking_source?: string;
  start_date: string;
  end_date: string;
  daily_rate?: number;
  weekly_rate?: number;
  use_weekly_package?: boolean | number;
  weekly_discount_percent?: number;
  direct_total_income?: number;
  extra_km_rate?: number;
  included_km_per_day?: number;
  start_km?: number;
  end_km?: number;
  manually_entered_total_kilometres?: number;
  extra_km_revenue?: number;
  turo_gross_income?: number;
  turo_fee?: number;
  turo_provincial_sales_tax?: number;
  turo_goods_services_tax?: number;
  on_trip_charging_fee?: number;
  post_trip_charging_fee?: number;
  late_fee?: number;
  add_on_fee?: number;
  drop_off_fee?: number;
  damage_fee?: number;
  admin_fee?: number;
  cleaning_fee?: number;
  other_revenue?: number;
}) => {
  const start = utcDay(rental.start_date);
  const end = utcDay(rental.end_date);
  if (!Number.isFinite(start) || !Number.isFinite(end)) throw new Error("Enter valid rental dates");
  const days = Math.max(1, (end - start) / 86400000);
  const distance = Number(rental.manually_entered_total_kilometres) > 0
    ? Number(rental.manually_entered_total_kilometres)
    : Math.max(0, Number(rental.end_km || 0) - Number(rental.start_km || 0));
  const extraDistanceRevenue = Math.max(0, distance - Number(rental.included_km_per_day || 0) * days) * Number(rental.extra_km_rate || 0);
  if (Number(rental.turo_gross_income || 0) > 0) {
    return moneyToCents(Math.max(0,
      Number(rental.turo_gross_income || 0) - Number(rental.turo_fee || 0) -
      Number(rental.turo_provincial_sales_tax || 0) - Number(rental.turo_goods_services_tax || 0) -
      Number(rental.on_trip_charging_fee || 0) - Number(rental.post_trip_charging_fee || 0),
    ));
  }
  const base = Number(rental.direct_total_income || 0) > 0
    ? Number(rental.direct_total_income)
    : calculateShortTermPrice({
        startDate: rental.start_date,
        endDate: rental.end_date,
        dailyRate: Number(rental.daily_rate || 0),
        weeklyRate: Number(rental.weekly_rate || 0),
        useWeeklyPackage: Boolean(rental.use_weekly_package),
        weeklyDiscountPercent: Number(rental.weekly_discount_percent || 0),
      });
  const feeIncome = [rental.late_fee, rental.add_on_fee, rental.drop_off_fee, rental.damage_fee, rental.admin_fee, rental.cleaning_fee]
    .reduce<number>((sum, amount) => sum + Number(amount || 0), 0);
  return moneyToCents(Math.max(0,
    base + Number(rental.extra_km_revenue || 0) + extraDistanceRevenue +
    Number(rental.other_revenue || 0) + feeIncome,
  ));
};

export const rentalPaymentStatus = (
  contractCents: number,
  receivedCents: number,
  refundedCents: number,
): RentalPaymentStatus => {
  const netReceived = receivedCents - refundedCents;
  if (netReceived <= 0 && refundedCents > 0) return "refunded";
  if (refundedCents > 0 && netReceived < contractCents) return "partially_refunded";
  if (netReceived === 0) return "unpaid";
  if (netReceived < contractCents) return "partially_paid";
  if (netReceived === contractCents) return "paid";
  return "overpaid";
};

const utcDay = (date: string) => Date.parse(`${date}T00:00:00.000Z`);
const monthKeyFromDay = (day: number) => {
  const date = new Date(day * 86400000);
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
};

/** Allocate a fixed contract evenly across service days, rounding cumulative cents by month. */
export const allocateFixedRentalContractByMonth = (
  totalCents: number,
  startDate: string,
  endDate: string,
  throughDate?: string,
) => {
  if (!Number.isSafeInteger(totalCents) || totalCents < 0)
    throw new Error("Contract total must be non-negative whole cents");
  const validDay = (value: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return Number.NaN;
    const milliseconds = utcDay(value);
    return Number.isFinite(milliseconds) && new Date(milliseconds).toISOString().slice(0, 10) === value
      ? milliseconds / 86400000 : Number.NaN;
  };
  const startDay = validDay(startDate);
  const rawEndDay = validDay(endDate);
  const endDay = Math.max(startDay + 1, rawEndDay);
  const throughDay = throughDate == null ? endDay : validDay(throughDate) + 1;
  if (!Number.isFinite(startDay) || !Number.isFinite(rawEndDay) || throughDate != null && !Number.isFinite(throughDay))
    throw new Error("Rental service dates must be valid calendar dates");

  const totalServiceDays = endDay - startDay;
  const earnedEndDay = Math.min(endDay, throughDay);
  const allocations = new Map<string, number>();
  let cursor = startDay;
  let cumulativeServiceDays = 0;
  let cumulativeAllocatedCents = 0;
  while (cursor < earnedEndDay) {
    const date = new Date(cursor * 86400000);
    const monthEndDay = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1) / 86400000;
    const segmentEnd = Math.min(earnedEndDay, monthEndDay);
    cumulativeServiceDays += segmentEnd - cursor;
    const cumulativeTargetCents = Math.round(totalCents * cumulativeServiceDays / totalServiceDays);
    allocations.set(monthKeyFromDay(cursor), cumulativeTargetCents - cumulativeAllocatedCents);
    cumulativeAllocatedCents = cumulativeTargetCents;
    cursor = segmentEnd;
  }
  return allocations;
};

/** Allocate the total across service-month fractions; residual cents go earliest. */
export const recognizeRentalRevenueByMonth = (
  totalCents: number,
  startDate: string,
  endDate: string,
  throughDate?: string,
) => {
  if (!Number.isSafeInteger(totalCents) || totalCents < 0)
    throw new Error("Contract total must be non-negative whole cents");
  const startMs = utcDay(startDate);
  const endMs = utcDay(endDate);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs))
    throw new Error("Rental service dates must be valid calendar dates");
  const startDay = startMs / 86400000;
  const endDay = Math.max(startDay + 1, endMs / 86400000);
  const weights = new Map<string, number>();
  const earnedWeights = new Map<string, number>();
  const throughDay = throughDate ? utcDay(throughDate) / 86400000 + 1 : endDay;
  if (throughDate && !Number.isFinite(throughDay))
    throw new Error("Revenue recognition date must be valid");
  for (let day = startDay; day < endDay;) {
    const key = monthKeyFromDay(day);
    const date = new Date(day * 86400000);
    const monthEndDay = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1) / 86400000;
    const segmentEnd = Math.min(endDay, monthEndDay);
    const daysInMonth = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
    const segmentDays = segmentEnd - day;
    weights.set(key, (weights.get(key) || 0) + segmentDays / daysInMonth);
    const earnedEnd = Math.min(segmentEnd, Math.max(day, throughDay));
    if (earnedEnd > day)
      earnedWeights.set(key, (earnedWeights.get(key) || 0) + (earnedEnd - day) / daysInMonth);
    day = segmentEnd;
  }
  const totalWeight = [...weights.values()].reduce((sum, value) => sum + value, 0);
  const shares = [...earnedWeights.entries()].map(([month, earnedWeight]) => {
    const exact = totalCents * earnedWeight / totalWeight;
    const cents = Math.floor(exact);
    return { month, cents, remainder: exact - cents };
  });
  let centsLeft = totalCents - shares.reduce((sum, share) => sum + share.cents, 0);
  if (throughDay >= endDay) {
    for (const share of [...shares].sort((a, b) => b.remainder - a.remainder || a.month.localeCompare(b.month))) {
      if (!centsLeft) break;
      share.cents += 1;
      centsLeft -= 1;
    }
  }
  const byMonth = new Map(shares.map((share) => [share.month, share.cents]));
  return byMonth;
};

export const validateJournalLines = (lines: JournalLine[]) => {
  if (lines.length < 2) throw new Error("A journal entry needs at least two lines");
  let debits = 0;
  let credits = 0;
  for (const line of lines) {
    if (!Number.isSafeInteger(line.debitCents) || !Number.isSafeInteger(line.creditCents))
      throw new Error("Journal amounts must be whole cents");
    if (line.debitCents < 0 || line.creditCents < 0)
      throw new Error("Journal amounts cannot be negative");
    if ((line.debitCents > 0) === (line.creditCents > 0))
      throw new Error("Each journal line must contain either a debit or a credit");
    debits += line.debitCents;
    credits += line.creditCents;
  }
  if (debits !== credits) throw new Error("Journal entry is out of balance");
  return { debits, credits };
};

export const reverseJournalLines = (lines: JournalLine[]): JournalLine[] =>
  lines.map((line) => ({
    ...line,
    debitCents: line.creditCents,
    creditCents: line.debitCents,
  }));

