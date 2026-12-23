export type VehicleUnitEconomics = {
  operatingCostPerRentalKm: number | null;
  estimatedProfitPerRentalKm: number | null;
  estimatedProfitPerRentalDay: number | null;
};

export function assignedRentalMileageTotals(segments: ReadonlyArray<{ kilometres: number; estimated: boolean }>) {
  const totalKm = segments.reduce((sum, segment) => sum + (Number.isFinite(segment.kilometres) ? segment.kilometres : 0), 0);
  const estimatedKm = segments.reduce((sum, segment) => sum + (segment.estimated && Number.isFinite(segment.kilometres) ? segment.kilometres : 0), 0);
  return { totalKm, estimatedKm, recordedKm: totalKm - estimatedKm };
}

export function assignedRentalMileageSummary(totalKm: number, estimatedKm: number) {
  const format = (value: number) => Math.max(0, Number.isFinite(value) ? value : 0).toLocaleString();
  return `${format(totalKm)} km total · ${format(totalKm - estimatedKm)} km recorded · ${format(estimatedKm)} km estimated`;
}

/** Ratios use rental kilometres and days only; a missing denominator stays unavailable. */
export function vehicleUnitEconomics(input: {
  operatingCosts: number;
  estimatedProfit: number;
  rentalKm: number;
  rentalDays: number;
}): VehicleUnitEconomics {
  const valid = (value: number) => Number.isFinite(value) ? value : 0;
  const kilometreDenominator = valid(input.rentalKm);
  const dayDenominator = valid(input.rentalDays);
  return {
    operatingCostPerRentalKm: kilometreDenominator > 0 ? valid(input.operatingCosts) / kilometreDenominator : null,
    estimatedProfitPerRentalKm: kilometreDenominator > 0 ? valid(input.estimatedProfit) / kilometreDenominator : null,
    estimatedProfitPerRentalDay: dayDenominator > 0 ? valid(input.estimatedProfit) / dayDenominator : null,
  };
}
