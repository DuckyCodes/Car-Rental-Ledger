import type { Car } from "./model";

const DAY_MS = 86_400_000;

function isoUtcDate(value: string | null | undefined): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ""))) return null;
  const time = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value ? time : null;
}

function decliningBalanceTerms(car: Car) {
  const purchaseCents = Number(car.purchase_price) * 100;
  if (!Number.isFinite(purchaseCents) || purchaseCents < 0) return null;
  const residualCents = Math.min(purchaseCents, Math.max(0, Number(car.residual_value || 0) * 100));
  const rawRate = Number(car.annual_decline_rate || 0);
  if (!Number.isFinite(rawRate)) return null;
  return { purchaseCents: Math.round(purchaseCents), residualCents: Math.round(residualCents), rate: Math.min(1, Math.max(0, rawRate)) };
}

/** Rounded book value at an elapsed day count from purchase, floored at residual value. */
export function decliningBalanceBookValueCentsAtAgeDays(car: Car, ageDays: number): number | null {
  const terms = decliningBalanceTerms(car);
  if (!terms || !Number.isFinite(ageDays)) return null;
  const elapsed = Math.max(0, ageDays);
  const value = terms.purchaseCents * Math.pow(1 - terms.rate, elapsed / 365);
  return Math.max(terms.residualCents, Math.min(terms.purchaseCents, Math.round(value)));
}

/** Time-based declining-balance depreciation over [startDate, endDateExclusive). */
export function timeBasedVehicleDepreciationCents(car: Car, startDate: string, endDateExclusive: string): number | null {
  const purchase = isoUtcDate(car.purchase_date);
  const rangeStart = isoUtcDate(startDate);
  const rangeEnd = isoUtcDate(endDateExclusive);
  if (purchase == null || rangeStart == null || rangeEnd == null) return null;
  if (rangeEnd <= rangeStart || rangeEnd <= purchase) return 0;
  const effectiveStart = Math.max(rangeStart, purchase);
  const startAgeDays = (effectiveStart - purchase) / DAY_MS;
  const endAgeDays = (rangeEnd - purchase) / DAY_MS;
  const startValue = decliningBalanceBookValueCentsAtAgeDays(car, startAgeDays);
  const endValue = decliningBalanceBookValueCentsAtAgeDays(car, endAgeDays);
  if (startValue == null || endValue == null) return null;
  return Math.max(0, startValue - endValue);
}

/** Rental-day allocation of the same declining-balance curve for a rental interval. */
export function rentalIntervalDepreciationCents(car: Car, rentalStartDate: string, rentalEndExclusive: string): number | null {
  return timeBasedVehicleDepreciationCents(car, rentalStartDate, rentalEndExclusive);
}
