export type PaymentProcessingRule = "unresolved" | "next_business_day";

export function normalizeBankHolidayDates(value: unknown): string[] {
  let raw: string[] = [];
  if (Array.isArray(value)) raw = value.map(String);
  else if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return [];
    try {
      const parsed: unknown = JSON.parse(trimmed);
      raw = Array.isArray(parsed) ? parsed.map(String) : trimmed.split(/[\s,]+/);
    } catch { raw = trimmed.split(/[\s,]+/); }
  } else if (value != null) throw new Error("Bank holiday dates must be a list of ISO dates");
  const dates = [...new Set(raw.map((date) => date.trim()).filter(Boolean))].sort();
  if (dates.length > 64) throw new Error("Enter no more than 64 applicable bank holidays");
  for (const date of dates) {
    const timestamp=Date.parse(`${date}T00:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== date) {
      throw new Error(`Invalid bank holiday date: ${date}`);
    }
  }
  return dates;
}

function plusOneDay(date: string): string {
  const next = new Date(`${date}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  return next.toISOString().slice(0, 10);
}

export function configuredProcessingDate(input: {
  contractualDate: string;
  lender: string;
  rule: PaymentProcessingRule | string | null | undefined;
  holidays: unknown;
}): { processingDate: string | null; status: "configured" | "unresolved" } {
  if (input.lender !== "TD Auto Finance") return { processingDate: input.contractualDate, status: "configured" };
  if (input.rule !== "next_business_day") return { processingDate: null, status: "unresolved" };
  const holidayDates = normalizeBankHolidayDates(input.holidays);
  const holidaySet = new Set(holidayDates);
  let processingDate = input.contractualDate;
  while (true) {
    const day = new Date(`${processingDate}T00:00:00Z`).getUTCDay();
    if (day !== 0 && day !== 6 && !holidaySet.has(processingDate)) break;
    processingDate = plusOneDay(processingDate);
  }
  return { processingDate, status: "configured" };
}
