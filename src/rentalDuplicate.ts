import { blankRental, type Rental } from "./model";

export type RentalDuplicateDraft = Omit<Rental, "identification"> & {
  contract_amount_cents?: number | null;
};

/** Copy only fields used by RentalForm; never carry database/ledger metadata. */
export function createRentalDuplicateDraft(source: Partial<Rental> & Record<string, unknown>): RentalDuplicateDraft {
  const draft: Record<string, unknown> = { ...blankRental };
  for (const key of Object.keys(blankRental)) {
    if (Object.prototype.hasOwnProperty.call(source, key)) draft[key] = source[key];
  }
  if (Object.prototype.hasOwnProperty.call(source, "contract_amount_cents")) {
    draft.contract_amount_cents = source.contract_amount_cents;
  }
  draft.vehicle_assignments_json = "[]";
  draft.start_km = 0;
  draft.end_km = 0;
  draft.manually_entered_total_kilometres = 0;
  draft.deposit_collected = 0;
  draft.deposit_returned = 0;
  return draft as RentalDuplicateDraft;
}
