import type { Valuation } from "./model";

export type ValuationSortMode = "date-newest" | "date-oldest" | "value-high" | "value-low";

export type ValuationListOptions = {
  query?: string;
  vehicleIdentification?: number | "all";
  fromDate?: string;
  toDate?: string;
  sort?: ValuationSortMode;
};

/** Filters by vehicle/date and searchable valuation fields, then returns a stable sorted copy. */
export function listValuations<T extends Valuation>(
  valuations: readonly T[],
  vehicleName: (identification: number) => string,
  options: ValuationListOptions = {},
): T[] {
  const query = options.query?.trim().toLocaleLowerCase() || "";
  const filtered = valuations.filter((valuation) => {
    if (options.vehicleIdentification !== undefined && options.vehicleIdentification !== "all" && valuation.vehicle_identification !== options.vehicleIdentification) return false;
    if (options.fromDate && valuation.date < options.fromDate) return false;
    if (options.toDate && valuation.date > options.toDate) return false;
    if (!query) return true;
    const text = [
      valuation.date,
      valuation.notes,
      `#${valuation.identification}`,
      vehicleName(valuation.vehicle_identification),
    ].join(" ").toLocaleLowerCase();
    return text.includes(query);
  });

  const sort = options.sort || "date-newest";
  return filtered.sort((a, b) => {
    if (sort === "value-high" || sort === "value-low") {
      const delta = Number(b.market_value) - Number(a.market_value);
      if (delta) return sort === "value-high" ? delta : -delta;
    } else {
      const delta = a.date.localeCompare(b.date);
      if (delta) return sort === "date-newest" ? -delta : delta;
    }
    return b.identification - a.identification;
  });
}
