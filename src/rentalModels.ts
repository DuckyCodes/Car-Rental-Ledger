export type MileagePeriod = {
  available_km: number;
  actual_km: number;
  remaining_km: number;
  excess_km: number;
  carry_forward_km: number;
};

/** Rebuild period calculations from dated readings after a correction. */
export function calculateMileageLedger(readings: { odometer_km: number }[], input: {
  startingOdometerKm?: number; allowanceKm: number; policy?: "none" | "unlimited" | "capped"; capKm?: number; excessRate?: number;
}) {
  let previousOdometer = Math.max(0, Number(input.startingOdometerKm) || 0);
  let carryForward = 0;
  return readings.map((reading) => {
    const actualKm = Math.max(0, Number(reading.odometer_km) - previousOdometer);
    const result = calculateMonthlyMileage(input.allowanceKm, actualKm, carryForward, input.policy || "none", input.capKm || 0);
    previousOdometer = Number(reading.odometer_km);
    carryForward = result.carry_forward_km;
    return { ...result, excess_charge_cents: Math.round(result.excess_km * Math.max(0, Number(input.excessRate) || 0) * 100) };
  });
}

/** Prorate monthly rent by actual calendar days in each service month. */
export function calculateMonthlyContractTotal(startDate: string, endDate: string, monthlyRate: number) {
  const start=Date.parse(`${startDate}T12:00:00`), end=Date.parse(`${endDate}T12:00:00`);
  if(!Number.isFinite(start)||!Number.isFinite(end)||end<=start) return 0;
  let total=0, cursor=new Date(start);
  while(cursor.getTime()<end) {
    const monthEnd=new Date(cursor.getFullYear(),cursor.getMonth()+1,1,12);
    const segmentEnd=Math.min(end,monthEnd.getTime());
    const days=(segmentEnd-cursor.getTime())/86400000;
    const daysInMonth=new Date(cursor.getFullYear(),cursor.getMonth()+1,0).getDate();
    total+=Math.max(0,monthlyRate)*days/daysInMonth;
    cursor=new Date(segmentEnd);
  }
  return Math.round((total+Number.EPSILON)*100)/100;
}

/** Pro-rate a recorded monthly premium over its effective portion of a service period. */
export function calculateInsurancePassThroughCents(monthlyPremiumCents:number,serviceStart:string,serviceEndExclusive:string,effectiveStart:string,effectiveEndInclusive?:string|null) {
  const start=Date.parse(`${serviceStart}T00:00:00Z`),end=Date.parse(`${serviceEndExclusive}T00:00:00Z`),effective=Date.parse(`${effectiveStart}T00:00:00Z`),last=effectiveEndInclusive?Date.parse(`${effectiveEndInclusive}T00:00:00Z`)+86400000:Number.POSITIVE_INFINITY;
  if(!Number.isFinite(start)||!Number.isFinite(end)||!Number.isFinite(effective)||end<=start||!Number.isSafeInteger(monthlyPremiumCents)||monthlyPremiumCents<0)return 0;
  let weightedDays=0;
  for(let day=start;day<end;day+=86400000){if(day<effective||day>=last)continue;const date=new Date(day),daysInMonth=new Date(Date.UTC(date.getUTCFullYear(),date.getUTCMonth()+1,0)).getUTCDate();weightedDays+=1/daysInMonth;}
  return Math.round(monthlyPremiumCents*weightedDays);
}

/** Calculate a monthly contract's dated allowance. Carry-forward is opt-in. */
export function calculateMonthlyMileage(
  allowanceKm: number,
  actualKm: number,
  priorCarryKm = 0,
  policy: "none" | "unlimited" | "capped" = "none",
  capKm = 0,
): MileagePeriod {
  const available = Math.max(0, allowanceKm) + (policy === "none" ? 0 : Math.max(0, priorCarryKm));
  const actual = Math.max(0, actualKm);
  const remaining = available - actual;
  const excess = Math.max(0, -remaining);
  const carry = policy === "none" ? 0 : Math.max(0, remaining);
  return {
    available_km: available,
    actual_km: actual,
    remaining_km: Math.max(0, remaining),
    excess_km: excess,
    carry_forward_km: policy === "capped" ? Math.min(carry, Math.max(0, capKm)) : carry,
  };
}

export function calculateShortTermPrice(input: {
  startDate: string; endDate: string; dailyRate: number; weeklyRate?: number;
  useWeeklyPackage?: boolean; weeklyDiscountPercent?: number;
}) {
  const days = Math.max(1, Math.ceil((Date.parse(`${input.endDate}T12:00:00`) - Date.parse(`${input.startDate}T12:00:00`)) / 86400000));
  if (input.useWeeklyPackage && input.weeklyRate && input.weeklyRate > 0) {
    const weeks = Math.floor(days / 7);
    const remainder = days % 7;
    return weeks * input.weeklyRate + remainder * input.dailyRate;
  }
  const gross = days * Math.max(0, input.dailyRate);
  return gross * (1 - Math.min(100, Math.max(0, input.weeklyDiscountPercent || 0)) / 100);
}

export function monthlyBillingDates(startDate: string, endDate: string, dueDay = 1) {
  const result: string[] = [];
  const start = new Date(`${startDate}T12:00:00`);
  const end = new Date(`${endDate}T12:00:00`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start > end) return result;
  const day = Math.min(28, Math.max(1, Math.floor(dueDay)));
  const cursor = new Date(start.getFullYear(), start.getMonth(), 1, 12);
  while (cursor <= end) {
    const due = new Date(cursor.getFullYear(), cursor.getMonth(), day, 12);
    if (due >= start && due <= end) result.push(due.toISOString().slice(0, 10));
    cursor.setMonth(cursor.getMonth() + 1);
  }
  return result;
}
