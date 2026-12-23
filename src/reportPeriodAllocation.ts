const DAY_MS = 86_400_000;

const dayIndex = (date: string) => Math.floor(Date.parse(`${date}T00:00:00.000Z`) / DAY_MS);

/** Allocate a value to one calendar month by cumulative service-day boundaries.
 * Rounding cumulative totals (then subtracting) keeps monthly slices additive.
 */
export function allocateAmountToMonthByServiceDays(
  amount: number,
  startDate: string,
  endDate: string,
  month: string,
  unitsPerValue = 100,
): number {
  if (!Number.isFinite(amount) || !Number.isFinite(unitsPerValue) || unitsPerValue <= 0) return 0;
  const start = dayIndex(startDate);
  const end = dayIndex(endDate);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return 0;
  const totalDays = Math.max(1, end - start);
  const monthStartDate = `${month}-01`;
  const [year, monthNumber] = month.split("-").map(Number);
  if (!Number.isInteger(year) || !Number.isInteger(monthNumber) || monthNumber < 1 || monthNumber > 12) return 0;
  const nextMonthStartDate = new Date(Date.UTC(year, monthNumber, 1)).toISOString().slice(0, 10);
  const monthStart = dayIndex(monthStartDate);
  const nextMonthStart = dayIndex(nextMonthStartDate);
  if (!Number.isFinite(monthStart) || !Number.isFinite(nextMonthStart)) return 0;
  const periodStart = Math.max(start, monthStart);
  const periodEnd = Math.min(end, nextMonthStart);
  const periodDays = end === start
    ? (start >= monthStart && start < nextMonthStart ? 1 : 0)
    : Math.max(0, periodEnd - periodStart);
  if (!periodDays) return 0;
  const units = Math.round(amount * unitsPerValue);
  const daysBefore = Math.max(0, Math.min(totalDays, monthStart - start));
  const cumulativeStart = Math.round(units * daysBefore / totalDays);
  const cumulativeEnd = Math.round(units * Math.min(totalDays, daysBefore + periodDays) / totalDays);
  return (cumulativeEnd - cumulativeStart) / unitsPerValue;
}
