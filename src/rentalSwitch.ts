import { calculateMonthlyContractTotal, calculateShortTermPrice } from "./rentalModels";
import type { Rental } from "./model";

export const rentalSwitchPricingModes = [
  "keep_original",
  "daily",
  "weekly",
  "monthly",
  "custom_adjustment",
  "complimentary_upgrade",
  "discount_credit",
] as const;

export type RentalSwitchPricing = {
  mode: (typeof rentalSwitchPricingModes)[number];
  rate_cents?: number;
  adjustment_cents?: number;
};

export type RentalSwitchPrice = {
  original_segment_subtotal_cents: number;
  replacement_segment_subtotal_cents: number;
  contract_delta_cents: number;
  rate_cents: number | null;
};

const dayCount = (startDate: string, endDate: string) => Math.max(1,
  Math.round((Date.parse(`${endDate}T00:00:00Z`) - Date.parse(`${startDate}T00:00:00Z`)) / 86_400_000));

function originalRentalBaseCents(rental: Rental): number {
  const days = dayCount(rental.start_date, rental.end_date);
  if (Number(rental.turo_gross_income || 0) > 0) {
    const net = Number(rental.turo_gross_income || 0) - Number(rental.turo_fee || 0) -
      Number(rental.turo_provincial_sales_tax || 0) - Number(rental.turo_goods_services_tax || 0) -
      Number(rental.on_trip_charging_fee || 0) - Number(rental.post_trip_charging_fee || 0);
    return Math.max(0, Math.round(net * 100));
  }
  if (rental.rental_type === "monthly") {
    const total = calculateMonthlyContractTotal(rental.start_date, rental.end_date, Number(rental.monthly_rate || 0));
    return Math.round(total * 100);
  }
  if (Number(rental.direct_total_income || 0) > 0) return Math.round(Number(rental.direct_total_income) * 100);
  return Math.round(calculateShortTermPrice({
    startDate: rental.start_date,
    endDate: rental.end_date,
    dailyRate: Number(rental.daily_rate || 0),
    weeklyRate: Number(rental.weekly_rate || 0),
    useWeeklyPackage: Boolean(rental.use_weekly_package),
    weeklyDiscountPercent: Number(rental.weekly_discount_percent || 0),
  }) * 100);
}

function segmentBaseCents(rental: Rental, startDate: string, endDate: string): number {
  if (rental.rental_type === "monthly")
    return Math.round(calculateMonthlyContractTotal(startDate, endDate, Number(rental.monthly_rate || 0)) * 100);
  const whole = originalRentalBaseCents(rental);
  return Math.round(whole * dayCount(startDate, endDate) / dayCount(rental.start_date, rental.end_date));
}

export function calculateRentalSwitchPrice(
  rental: Rental,
  serviceStartDate: string,
  serviceEndDate: string,
  pricing: RentalSwitchPricing,
  retainedCharges: {
    currentSegmentAdjustmentCents?: number;
    retainedChargeShareCents?: number;
    originalSegmentSubtotalCents?: number;
  } = {},
): RentalSwitchPrice {
  const originalBase = segmentBaseCents(rental, serviceStartDate, serviceEndDate);
  const adjustment = Number(retainedCharges.currentSegmentAdjustmentCents || 0);
  const retained = Number(retainedCharges.retainedChargeShareCents || 0);
  const original = Number.isSafeInteger(retainedCharges.originalSegmentSubtotalCents)
    ? Number(retainedCharges.originalSegmentSubtotalCents)
    : originalBase + adjustment + retained;
  const rateCents = pricing.rate_cents == null ? null : Number(pricing.rate_cents);
  if (!["keep_original", "daily", "weekly", "monthly", "custom_adjustment", "complimentary_upgrade", "discount_credit"].includes(pricing.mode))
    throw new Error("Choose a supported pricing option.");
  if (["daily", "weekly", "monthly"].includes(pricing.mode) && (!Number.isSafeInteger(rateCents) || Number(rateCents) < 0))
    throw new Error("Enter a non-negative agreed whole-cent rate.");
  if (pricing.mode === "custom_adjustment" && !Number.isSafeInteger(pricing.adjustment_cents))
    throw new Error("Enter a whole-cent custom price adjustment.");
  if (pricing.mode === "discount_credit" && (!Number.isSafeInteger(pricing.adjustment_cents) || Number(pricing.adjustment_cents) >= 0))
    throw new Error("Enter a negative whole-cent discount or credit.");

  let replacementBase = originalBase;
  if (pricing.mode === "daily") {
    replacementBase = Math.round(calculateShortTermPrice({
      startDate: serviceStartDate,
      endDate: serviceEndDate,
      dailyRate: Number(rateCents) / 100,
    }) * 100);
  } else if (pricing.mode === "weekly") {
    replacementBase = Math.round(calculateShortTermPrice({
      startDate: serviceStartDate,
      endDate: serviceEndDate,
      dailyRate: Number(rental.daily_rate || 0),
      weeklyRate: Number(rateCents) / 100,
      useWeeklyPackage: true,
    }) * 100);
  } else if (pricing.mode === "monthly") {
    replacementBase = Math.round(calculateMonthlyContractTotal(serviceStartDate, serviceEndDate, Number(rateCents) / 100) * 100);
  } else if (pricing.mode === "keep_original" || pricing.mode === "complimentary_upgrade") {
    replacementBase = originalBase + adjustment;
  } else if (pricing.mode === "custom_adjustment" || pricing.mode === "discount_credit") {
    const replacement = originalBase + adjustment + retained + Number(pricing.adjustment_cents);
    if (replacement < 0) throw new Error("Price adjustment cannot reduce the replacement segment below zero.");
    return { original_segment_subtotal_cents: original, replacement_segment_subtotal_cents: replacement,
      contract_delta_cents: Number(pricing.adjustment_cents), rate_cents: rateCents };
  }
  const replacement = replacementBase + retained;
  const delta = replacementBase - originalBase - adjustment;
  return { original_segment_subtotal_cents: original, replacement_segment_subtotal_cents: replacement,
    contract_delta_cents: delta, rate_cents: rateCents };
}
