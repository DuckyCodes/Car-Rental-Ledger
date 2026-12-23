export type MonthRange = { startMonth: string; endMonth: string };
export type MonthlyLoanFlow = { payment: number; principal: number; interest: number };
const MONTH_KEY = /^(\d{4})-(\d{2})$/;

export function isValidMonthKey(value: string): boolean {
  const match = MONTH_KEY.exec(value);
  return Boolean(match && Number(match[1]) >= 1 && Number(match[2]) >= 1 && Number(match[2]) <= 12);
}

export function monthKeysInclusive(range: MonthRange): string[] {
  if (!isValidMonthKey(range.startMonth) || !isValidMonthKey(range.endMonth) || range.startMonth > range.endMonth) return [];
  const [startYear, startMonth] = range.startMonth.split("-").map(Number);
  const [endYear, endMonth] = range.endMonth.split("-").map(Number);
  const keys: string[] = [];
  let year = startYear;
  let month = startMonth;
  while (year < endYear || (year === endYear && month <= endMonth)) {
    keys.push(`${year}-${String(month).padStart(2, "0")}`);
    if (++month === 13) { month = 1; year += 1; }
  }
  return keys;
}

export function monthRangeBounds(range: MonthRange): { startDate: string; endDate: string } | null {
  if (monthKeysInclusive(range).length === 0) return null;
  const [year, month] = range.endMonth.split("-").map(Number);
  return { startDate: `${range.startMonth}-01`, endDate: new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10) };
}

export function vehicleEquityValue(marketValue: number | null | undefined, outstandingPrincipal: number | null | undefined): number | null {
  if (marketValue == null || outstandingPrincipal == null || !Number.isFinite(marketValue) || !Number.isFinite(outstandingPrincipal) || marketValue < 0 || outstandingPrincipal < 0) return null;
  return Math.round((marketValue - outstandingPrincipal) * 100) / 100;
}

/** Sum period-flow values from each complete calendar month in a range. */
export function sumMonthlyValues(months: string[], valueForMonth: (month: string) => number): number {
  return months.reduce((sum, month) => sum + valueForMonth(month), 0);
}

/** Loan payments, principal and interest are period flows, so sum each month. */
export function sumMonthlyLoanFlows(months: string[], valueForMonth: (month: string) => MonthlyLoanFlow): MonthlyLoanFlow {
  return months.reduce((sum, month) => {
    const value = valueForMonth(month);
    return { payment: sum.payment + value.payment, principal: sum.principal + value.principal, interest: sum.interest + value.interest };
  }, { payment: 0, principal: 0, interest: 0 });
}
