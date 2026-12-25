export function normalizeVehicleVin(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const vin = String(value).trim().toUpperCase();
  if (!vin) return null;
  if (!/^[A-HJ-NPR-Z0-9]{17}$/.test(vin)) throw new Error("VIN must be exactly 17 valid VIN characters");
  return vin;
}
