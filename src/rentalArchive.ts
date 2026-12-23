export type ArchivedRental = {
  identification: number;
  renter: string;
  start_date: string;
  end_date: string;
  deleted_at: string;
};

export function normalizeArchivedRentals(value: unknown): ArchivedRental[] {
  if (!Array.isArray(value)) throw new Error("Recently deleted rentals response is invalid.");

  return value.map((row, index) => {
    if (!row || typeof row !== "object") {
      throw new Error(`Recently deleted rental ${index + 1} is invalid.`);
    }
    const rental = row as Record<string, unknown>;
    const identification = Number(rental.identification);
    if (!Number.isSafeInteger(identification) || identification <= 0) {
      throw new Error(`Recently deleted rental ${index + 1} has an invalid ID.`);
    }
    const startDate = String(rental.start_date ?? "");
    const endDate = String(rental.end_date ?? "");
    const deletedAt = String(rental.deleted_at ?? "");
    if (!startDate || !endDate || !deletedAt) {
      throw new Error(`Recently deleted rental ${identification} is missing dates.`);
    }
    return {
      identification,
      renter: String(rental.renter ?? ""),
      start_date: startDate,
      end_date: endDate,
      deleted_at: deletedAt,
    };
  }).sort((a, b) => b.deleted_at.localeCompare(a.deleted_at) || b.identification - a.identification);
}
