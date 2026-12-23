import type { VehiclePerformance } from "./model";

export type VehicleProfitabilityAlert = {
  vehicleId: number;
  vehicleLabel: string;
  kind: "negative-estimate" | "missing-mileage";
  amount?: number;
};

/** Build review prompts from the same selected-period performance rows shown in reports. */
export function vehicleProfitabilityAlerts(
  performances: Pick<
    VehiclePerformance,
    "car" | "bookings" | "estimatedProfit" | "operatingCosts" | "rentalKm"
  >[],
): VehicleProfitabilityAlert[] {
  const alerts: VehicleProfitabilityAlert[] = [];
  for (const performance of performances) {
    const vehicleLabel = performance.car.name ||
      `${performance.car.make_model} ${performance.car.year || ""}`.trim();
    if (
      performance.estimatedProfit < 0 &&
      (performance.bookings > 0 || performance.operatingCosts > 0)
    ) {
      alerts.push({
        vehicleId: performance.car.identification,
        vehicleLabel,
        kind: "negative-estimate",
        amount: performance.estimatedProfit,
      });
    }
    if (performance.bookings > 0 && performance.rentalKm <= 0) {
      alerts.push({
        vehicleId: performance.car.identification,
        vehicleLabel,
        kind: "missing-mileage",
      });
    }
  }
  return alerts;
}
