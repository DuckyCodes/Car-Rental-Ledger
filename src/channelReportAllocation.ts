import { allocateAmountToMonthByServiceDays } from "./reportPeriodAllocation";

export type ChannelCostRental = { vehicleId: number; channel: string; rentalDays: number; depreciationCents: number };
export type VehicleChannelCosts = { vehicleId: number; operatingCostsCents: number; insuranceCostsCents: number };
export type AllocatedChannelCosts = { operatingCostsCents: number; insuranceCostsCents: number; depreciationCents: number };

/** Keep channel net aligned with canonical rental revenue; derive fees from the matching gross slice. */
export function channelFinancialsForSelectedMonths(
  grossRevenueCents: number,
  canonicalNetRevenueCents: number,
  startDate: string,
  endDate: string,
  selectedMonths: string[] | null,
): { grossRevenueCents: number; recordedChannelFeesCents: number; netRevenueCents: number } {
  const allocate = (cents: number) => selectedMonths === null
    ? Math.round(cents)
    : selectedMonths.reduce(
        (sum, month) => sum + Math.round(allocateAmountToMonthByServiceDays(cents / 100, startDate, endDate, month) * 100),
        0,
      );
  const gross = allocate(grossRevenueCents);
  const net = allocate(canonicalNetRevenueCents);
  return { grossRevenueCents: gross, recordedChannelFeesCents: gross - net, netRevenueCents: net };
}

/** Allocate each car's costs only across that car's own channel rental days. */
export function allocateVehicleCostsToChannelRentals(rentals: ChannelCostRental[], costs: VehicleChannelCosts[]) {
  const result = new Map<ChannelCostRental, AllocatedChannelCosts>();
  const byVehicle = new Map<number, ChannelCostRental[]>();
  for (const rental of rentals) byVehicle.set(rental.vehicleId, [...(byVehicle.get(rental.vehicleId) || []), rental]);
  for (const [vehicleId, vehicleRentals] of byVehicle) {
    const cost = costs.find((item) => item.vehicleId === vehicleId);
    const days = vehicleRentals.reduce((sum, rental) => sum + Math.max(0, rental.rentalDays), 0);
    let operatingAllocated = 0;
    let insuranceAllocated = 0;
    vehicleRentals.forEach((rental, index) => {
      const last = index === vehicleRentals.length - 1;
      const share = days > 0 ? Math.max(0, rental.rentalDays) / days : 0;
      const operating = cost ? last ? Math.round(cost.operatingCostsCents) - operatingAllocated : Math.round(cost.operatingCostsCents * share) : 0;
      const insurance = cost ? last ? Math.round(cost.insuranceCostsCents) - insuranceAllocated : Math.round(cost.insuranceCostsCents * share) : 0;
      operatingAllocated += operating;
      insuranceAllocated += insurance;
      result.set(rental, { operatingCostsCents: operating, insuranceCostsCents: insurance, depreciationCents: Math.round(rental.depreciationCents) });
    });
  }
  return result;
}
