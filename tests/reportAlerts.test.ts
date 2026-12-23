import assert from "node:assert/strict";
import test from "node:test";
import { vehicleProfitabilityAlerts } from "../src/reportAlerts";

const vehicle = (identification: number, name: string) => ({
  identification,
  name,
  make_model: "Model 3",
  year: 2022,
} as any);

test("selected-period vehicle alerts identify negative estimates and missing assigned mileage", () => {
  const alerts = vehicleProfitabilityAlerts([
    { car: vehicle(1, "Blue car"), bookings: 2, operatingCosts: 500, estimatedProfit: -100, rentalKm: 250, estimatedRentalKm: 50 } as any,
    { car: vehicle(2, "Silver car"), bookings: 1, operatingCosts: 0, estimatedProfit: 40, rentalKm: 0, estimatedRentalKm: 0 } as any,
    { car: vehicle(3, "Idle car"), bookings: 0, operatingCosts: 0, estimatedProfit: 0, rentalKm: 0, estimatedRentalKm: 0 } as any,
    { car: vehicle(5, "Estimated only"), bookings: 1, operatingCosts: 0, estimatedProfit: 40, rentalKm: 80, estimatedRentalKm: 80 } as any,
    { car: vehicle(6, "Mixed mileage"), bookings: 1, operatingCosts: 0, estimatedProfit: 40, rentalKm: 80, estimatedRentalKm: 40 } as any,
  ]);

  assert.deepEqual(alerts, [
    { vehicleId: 1, vehicleLabel: "Blue car", kind: "negative-estimate", amount: -100 },
    { vehicleId: 2, vehicleLabel: "Silver car", kind: "missing-mileage" },
    { vehicleId: 5, vehicleLabel: "Estimated only", kind: "missing-mileage" },
  ]);
});

test("negative estimated profit from costs is still surfaced without bookings", () => {
  assert.deepEqual(vehicleProfitabilityAlerts([
    { car: vehicle(4, ""), bookings: 0, operatingCosts: 25, estimatedProfit: -25, rentalKm: 0, estimatedRentalKm: 0 } as any,
  ]), [
    { vehicleId: 4, vehicleLabel: "Model 3 2022", kind: "negative-estimate", amount: -25 },
  ]);
});
