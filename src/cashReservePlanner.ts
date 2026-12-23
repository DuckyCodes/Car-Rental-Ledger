export type CashReserveFlowKind = "rental" | "receivable";
export type CashReserveOutflowKind = "loan" | "insurance" | "recurring" | "maintenance" | "repair";

export type DatedCashFlow = {
  date: string;
  amountCents: number;
  kind: CashReserveFlowKind;
  sourceKey: string;
};

export type DatedCashOutflow = {
  date: string;
  amountCents: number;
  kind: CashReserveOutflowKind;
  sourceKey: string;
};

export type CashReserveScenarioName = "conservative" | "expected" | "optimistic";

export type CashReservePlannerInputs = {
  /** User-entered cash at the opening of forecastStartDate; no ledger cash is inferred. */
  startingCashCents: number | null;
  forecastStartDate: string;
  horizonMonths: number;
  reserveTargetCents: number;
  refundableDepositLiabilityCents: number;
  expectedInflows: DatedCashFlow[];
  scheduledOutflows: DatedCashOutflow[];
  recurringMonthlyExpenseCents: number;
  monthlyMaintenanceReserveCents: number;
  /** Additional monthly repair-risk estimate beyond individually dated repair outflows. */
  monthlyUnexpectedRepairAssumptionCents: number;
};

export type CashReserveMonthProjection = {
  month: string;
  openingAvailableCashCents: number;
  rentalAndReceivableInflowsCents: number;
  scheduledOutflowsCents: number;
  recurringExpensesCents: number;
  maintenanceReserveSetAsideCents: number;
  unexpectedRepairAssumptionCents: number;
  closingAvailableCashCents: number;
};

export type CashReserveScenarioProjection = {
  name: CashReserveScenarioName;
  inflowMultiplier: number;
  repairMultiplier: number;
  months: CashReserveMonthProjection[];
  minimumAvailableCashCents: number;
  firstReserveShortfallMonth: string | null;
  firstNegativeCashMonth: string | null;
  /** Null means available cash remained nonnegative for the full requested horizon. */
  cashRunwayMonths: number | null;
  reserveShortfallCents: number;
};

export type CashReserveForecast = {
  forecastStartDate: string;
  horizonMonths: number;
  startingCashCents: number;
  refundableDepositLiabilityCents: number;
  startingAvailableCashCents: number;
  excludedInvalidFlowCount: number;
  duplicateFlowCount: number;
  scenarios: Record<CashReserveScenarioName, CashReserveScenarioProjection>;
};

const SCENARIOS: Record<CashReserveScenarioName, { inflowMultiplier: number; repairMultiplier: number }> = {
  conservative: { inflowMultiplier: 0.75, repairMultiplier: 1.5 },
  expected: { inflowMultiplier: 1, repairMultiplier: 1 },
  optimistic: { inflowMultiplier: 1.1, repairMultiplier: 0.75 },
};

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const nonNegativeCents = (value: unknown): number | null => finite(value) && value >= 0 ? Math.round(value) : null;
const signedCents = (value: unknown): number | null => finite(value) ? Math.round(value) : null;
const validDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value + "T00:00:00Z")) && new Date(value + "T00:00:00Z").toISOString().slice(0, 10) === value;
const monthKey = (date: string) => date.slice(0, 7);

function monthKeysFrom(startDate: string, count: number): string[] {
  const [year, month] = startDate.slice(0, 7).split("-").map(Number);
  return Array.from({ length: count }, (_, offset) => {
    const current = new Date(Date.UTC(year, month - 1 + offset, 1));
    return String(current.getUTCFullYear()) + "-" + String(current.getUTCMonth() + 1).padStart(2, "0");
  });
}

function deduplicateFlows<T extends { date: string; amountCents: number; sourceKey: string }>(rows: T[], startDate: string, endDate: string) {
  let excludedInvalid = 0;
  let duplicateCount = 0;
  const unique = new Map<string, T>();
  for (const row of rows) {
    if (!row || typeof row.sourceKey !== "string" || !row.sourceKey.trim() || !validDate(row.date) || row.date < startDate || row.date >= endDate || nonNegativeCents(row.amountCents) === null) {
      excludedInvalid += 1;
      continue;
    }
    if (unique.has(row.sourceKey)) {
      duplicateCount += 1;
      continue;
    }
    unique.set(row.sourceKey, { ...row, amountCents: Math.round(row.amountCents) });
  }
  return { rows: [...unique.values()], excludedInvalid, duplicateCount };
}

/**
 * Build cash-only reserve projections from user supplied planning inputs.
 * The entered balance is reduced by refundable deposits, which remain a
 * liability. Projections never post or change accounting records.
 */
export function calculateCashReserveForecast(input: CashReservePlannerInputs): CashReserveForecast | null {
  const startingCash = signedCents(input.startingCashCents);
  if (startingCash === null || !validDate(input.forecastStartDate) || !finite(input.horizonMonths)) return null;
  const horizonMonths = Math.max(1, Math.min(60, Math.floor(input.horizonMonths)));
  const reserveTarget = nonNegativeCents(input.reserveTargetCents);
  const depositLiability = nonNegativeCents(input.refundableDepositLiabilityCents);
  const recurringMonthly = nonNegativeCents(input.recurringMonthlyExpenseCents);
  const maintenanceMonthly = nonNegativeCents(input.monthlyMaintenanceReserveCents);
  const repairMonthly = nonNegativeCents(input.monthlyUnexpectedRepairAssumptionCents);
  if (reserveTarget === null || depositLiability === null || recurringMonthly === null || maintenanceMonthly === null || repairMonthly === null) return null;

  const monthKeys = monthKeysFrom(input.forecastStartDate, horizonMonths);
  const endMonth = monthKeys[monthKeys.length - 1];
  const [endYear, endMonthNumber] = endMonth.split("-").map(Number);
  const endDate = String(endYear + (endMonthNumber === 12 ? 1 : 0)) + "-" + String(endMonthNumber % 12 + 1).padStart(2, "0") + "-01";
  const inflows = deduplicateFlows(input.expectedInflows || [], input.forecastStartDate, endDate);
  const outflows = deduplicateFlows(input.scheduledOutflows || [], input.forecastStartDate, endDate);
  const startingAvailableCash = startingCash - depositLiability;

  const scenarios = Object.fromEntries((Object.keys(SCENARIOS) as CashReserveScenarioName[]).map((name) => {
    const assumptions = SCENARIOS[name];
    let balance = startingAvailableCash;
    const months: CashReserveMonthProjection[] = monthKeys.map((month) => {
      const opening = balance;
      const monthInflows = inflows.rows
        .filter((flow) => monthKey(flow.date) === month)
        .reduce((sum, flow) => sum + Math.round(flow.amountCents * assumptions.inflowMultiplier), 0);
      const monthOutflows = outflows.rows
        .filter((flow) => monthKey(flow.date) === month)
        .reduce((sum, flow) => sum + (flow.kind === "repair" ? Math.round(flow.amountCents * assumptions.repairMultiplier) : flow.amountCents), 0);
      const repairAssumption = Math.round(repairMonthly * assumptions.repairMultiplier);
      balance += monthInflows - monthOutflows - recurringMonthly - maintenanceMonthly - repairAssumption;
      return {
        month,
        openingAvailableCashCents: opening,
        rentalAndReceivableInflowsCents: monthInflows,
        scheduledOutflowsCents: monthOutflows,
        recurringExpensesCents: recurringMonthly,
        maintenanceReserveSetAsideCents: maintenanceMonthly,
        unexpectedRepairAssumptionCents: repairAssumption,
        closingAvailableCashCents: balance,
      };
    });
    const negativeIndex = months.findIndex((projection) => projection.closingAvailableCashCents < 0);
    const firstReserveShortfall = startingAvailableCash < reserveTarget
      ? monthKeys[0]
      : months.find((projection) => projection.closingAvailableCashCents < reserveTarget)?.month ?? null;
    const minimumAvailableCash = Math.min(startingAvailableCash, ...months.map((projection) => projection.closingAvailableCashCents));
    const result: CashReserveScenarioProjection = {
      name,
      ...assumptions,
      months,
      minimumAvailableCashCents: minimumAvailableCash,
      firstReserveShortfallMonth: firstReserveShortfall,
      firstNegativeCashMonth: negativeIndex >= 0 ? months[negativeIndex].month : null,
      cashRunwayMonths: startingAvailableCash < 0 ? 0 : negativeIndex >= 0 ? negativeIndex + 1 : null,
      reserveShortfallCents: Math.max(0, reserveTarget - minimumAvailableCash),
    };
    return [name, result];
  })) as Record<CashReserveScenarioName, CashReserveScenarioProjection>;

  return {
    forecastStartDate: input.forecastStartDate,
    horizonMonths,
    startingCashCents: startingCash,
    refundableDepositLiabilityCents: depositLiability,
    startingAvailableCashCents: startingAvailableCash,
    excludedInvalidFlowCount: inflows.excludedInvalid + outflows.excludedInvalid,
    duplicateFlowCount: inflows.duplicateCount + outflows.duplicateCount,
    scenarios,
  };
}
