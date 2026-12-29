import { useMemo } from "react";
import { useDepreciationChartData } from "./useDepreciationChartData";
import { assignedRentalMileageTotals } from "../vehicleUnitEconomics";
import { allocateAmountToMonthByServiceDays } from "../reportPeriodAllocation";
import { monthKeysInclusive, monthRangeBounds, sumMonthlyLoanFlows, sumMonthlyValues, type MonthRange } from "../reportPeriodRange";
import { today, money, num, dateDiff, monthKey } from "../model";
import type { Car, Rental, Expense, Valuation, VehicleFinancingLedger } from "../model";
import { calculateMonthlyContractTotal, calculateShortTermPrice } from "../rentalModels";
import { decliningBalanceBookValueCentsAtAgeDays, rentalIntervalDepreciationCents, timeBasedVehicleDepreciationCents } from "../vehicleDepreciation";
import { insuranceBreakdownForDateRange as calculateInsuranceBreakdownForDateRange, withCommercialInsuranceAdjustment, type MonthlyInsuranceBreakdown, type VehicleInsurancePremium } from "../insurancePlanning";
import {
  insuranceReimbursementsForPeriod,
  insuranceReceiptsForCashMonth,
  isInsuranceExpense,
  isInsuranceReimbursement,
  isLoanConfigured,
  isManualFinanceEntry as isFinanceCategory,
  isManualInterestEntry as isFinanceInterest,
  isManualPrincipalEntry as isFinancePrincipal,
  loanBreakdownThroughMonth as calculateLoanThroughMonth,
  loanContractualSummary,
  loanMonthlyPayment,
  contractualLoanPaymentSchedule,
  principalEstimateFromTransactions,
  netInsuranceCost,
  rentalDaysWithinMonth,
  recurringExpenseAppliesToMonth,
  recurringExpenseMonthCount,
  rentalAssignmentSegments,
  assignedRentalRevenueForPeriodCents,
} from "../financialCalculations";

type Inputs = {
  cars: Car[];
  vehicleLoanLedgers: Record<number, VehicleFinancingLedger>;
  dashboardTransactions?: { transaction_date: string; type: string; amount_cents: number; source_type: string; source_id: number; vehicle_identification: number | null; status: string; funding_source?: string; expense_category?: string; expense_treatment?: string }[];
  rentals: Rental[];
  expenses: Expense[];
  insuranceRecords: any[];
  insuranceReimbursementTransactions: any[];
  insuranceCashPayments: any[];
  insurancePremiums?: VehicleInsurancePremium[];
  valuations: Valuation[];
  month: string;
  customMonthRange?: MonthRange | null;
  allTimeBasis: "full-month" | "through-today";
  search: string;
  carFilter: string;
  vehicleFilter: string;
  depreciationCarIdentification: number;
};

export function useLedgerCalculations({
  cars,
  vehicleLoanLedgers = {},
  dashboardTransactions = [],
  rentals,
  expenses,
  insuranceRecords,
  insuranceReimbursementTransactions,
  insuranceCashPayments,
  insurancePremiums = [],
  valuations,
  month,
  customMonthRange = null,
  allTimeBasis,
  search,
  carFilter,
  vehicleFilter,
  depreciationCarIdentification,
}: Inputs) {
  const performanceCars =
    vehicleFilter === "all"
      ? cars
      : cars.filter((car) => String(car.identification) === vehicleFilter);
  const performanceExpenses =
    vehicleFilter === "all"
      ? expenses
      : expenses.filter(
          (expense) => String(expense.vehicle_identification) === vehicleFilter,
        );
  const allTimeEndMonth = today().slice(0, 7);
  const customRangeMonths = monthKeysInclusive(customMonthRange || { startMonth: "", endMonth: "" });
  const isCustomMonthRange = customRangeMonths.length > 0;
  const customRangeBounds = isCustomMonthRange ? monthRangeBounds(customMonthRange!) : null;
  const selectedRangeHasDate = (date: string) => Boolean(customRangeBounds && date >= customRangeBounds.startDate && date <= customRangeBounds.endDate);
  const selectedPeriodEndMonth = isCustomMonthRange ? customRangeMonths[customRangeMonths.length - 1] : month === "all" ? allTimeEndMonth : month;
  const currentMonthFraction =
    new Date(today() + "T12:00:00").getDate() /
    new Date(
      Number(allTimeEndMonth.slice(0, 4)),
      Number(allTimeEndMonth.slice(5, 7)),
      0,
    ).getDate();
  const allTimeMonthFactor = (monthKeyValue: string) =>
    allTimeBasis === "through-today" && monthKeyValue === allTimeEndMonth
      ? currentMonthFraction
      : 1;
  const calculationPeriod = isCustomMonthRange
    ? "custom-range"
    : month === "all" && allTimeBasis === "through-today"
      ? "all-through-today"
      : month;
  const carName = (identification: number | null | undefined) =>
    cars.find((c) => c.identification === identification)?.name || "Unassigned";
  // Assignment expansion calculates revenue immediately below. Its short-term
  // revenue path needs rentalDistance, so keep this helper initialized first.
  const rentalDistance = (r: Rental) => "__base_rental" in r
    ? Number((r as any).assignedKilometres || 0)
    : num(r.manually_entered_total_kilometres) > 0
      ? num(r.manually_entered_total_kilometres)
      : Math.max(0, num(r.end_km) - num(r.start_km));
  const rentalGrossRevenue = (r: Rental): number => {
    if ("__base_rental" in r) return rentalGrossRevenue((r as any).__base_rental) * Number((r as any).revenueShare || 0);
    if (r.rental_type === "monthly") {
      if (r.contract_amount_cents != null) return Number(r.contract_amount_cents) / 100;
      const monthlyAddOns = (Number(r.fsd_monthly_charge_cents || 0) + Number(r.premium_connectivity_monthly_charge_cents || 0) + Number(r.other_recurring_monthly_charge_cents || 0)
        + (r.insurance_arrangement === "fixed_contribution" ? Number(r.insurance_fixed_monthly_contribution_cents || 0) : 0)) / 100;
      return calculateMonthlyContractTotal(r.start_date, r.end_date, num(r.monthly_rate) + monthlyAddOns);
    }
    const directBaseIncome =
      num(r.direct_total_income) > 0
        ? num(r.direct_total_income)
        : calculateShortTermPrice({startDate:r.start_date,endDate:r.end_date,dailyRate:num(r.daily_rate),weeklyRate:num(r.weekly_rate),useWeeklyPackage:Boolean(r.use_weekly_package),weeklyDiscountPercent:num(r.weekly_discount_percent)});
    const directIncome = directBaseIncome + num(r.extra_km_revenue);
    if (num(r.turo_gross_income) > 0) return num(r.turo_gross_income);
    const turoIncome = directIncome;
    // Turo gross is handled above and remains authoritative there. When no
    // platform gross exists, separately entered fees and other income follow
    // the same fallback contract formula as accountingCore.
    const otherVehicleIncome = num(r.other_revenue);
    const feeIncome = [r.late_fee, r.add_on_fee, r.drop_off_fee, r.damage_fee, r.admin_fee, r.cleaning_fee]
      .reduce((sum, amount) => sum + num(amount), 0);
    return (
      turoIncome +
      otherVehicleIncome +
      feeIncome +
      Math.max(
        0,
        num(r.end_km) -
          num(r.start_km) -
          num(r.included_km_per_day) * dateDiff(r.start_date, r.end_date),
      ) *
        num(r.extra_km_rate)
    );
  };
  const rentalTuroAdjustments = (r: Rental): number =>
    "__base_rental" in r
      ? rentalTuroAdjustments((r as any).__base_rental) * Number((r as any).revenueShare || 0)
      : num(r.turo_gross_income) > 0
      ? num(r.turo_fee) +
        num(r.turo_provincial_sales_tax) +
        num(r.turo_goods_services_tax) +
        num(r.on_trip_charging_fee) +
        num(r.post_trip_charging_fee)
      : 0;
  const rentalRevenue = (r: Rental) => "__base_rental" in r
    ? Number((r as any).allocatedRevenueCents || 0) / 100
    : Math.max(0, rentalGrossRevenue(r) - rentalTuroAdjustments(r));
  const assignmentExpansions = useMemo(
    () => rentals.map((rental) => rentalAssignmentSegments(rental, new Set(cars.map((car) => car.identification)), Math.round(rentalRevenue(rental) * 100))),
    [rentals, cars],
  );
  const performanceRentals = useMemo(
    () => assignmentExpansions.flatMap((expansion) => expansion.segments)
      .filter((rental) => vehicleFilter === "all" || String(rental.vehicle_identification) === vehicleFilter),
    [assignmentExpansions, vehicleFilter],
  );
  const assignmentReviewRows = useMemo(
    () => assignmentExpansions.flatMap((expansion, index) => expansion.validationError
      ? [{ rental_identification: rentals[index].identification, reason: expansion.validationError, unallocated_revenue_cents: expansion.unallocatedRevenueCents }]
      : []),
    [assignmentExpansions, rentals],
  );
  const assignmentMileageReviewRows = useMemo(() => assignmentExpansions.flatMap((expansion, index) => {
    const discrepancy = expansion.mileageDiscrepancyKilometres;
    if (discrepancy == null || Math.abs(discrepancy) <= 0.01) return [];
    const byVehicle = new Map<number, { kilometres: number; estimated: boolean }>();
    for (const segment of expansion.segments) {
      const current = byVehicle.get(segment.vehicle_identification) || { kilometres: 0, estimated: false };
      current.kilometres += segment.assignedKilometres;
      current.estimated ||= segment.mileageEstimated;
      byVehicle.set(segment.vehicle_identification, current);
    }
    return Array.from(byVehicle, ([vehicle_identification, segment]) => ({
      rental_identification: rentals[index].identification,
      vehicle_identification,
      source_kilometres: expansion.sourceKilometres,
      assigned_kilometres: expansion.assignedKilometres,
      discrepancy_kilometres: discrepancy,
      vehicle_segment_kilometres: segment.kilometres,
      vehicle_segment_estimated: segment.estimated,
    }));
  }), [assignmentExpansions, rentals]);
  const rentalEarnings = (r: Rental) => rentalRevenue(r);
  const rentalPlatformCosts = (_r: Rental) => 0;
  // A recurring expense applies once per month from its recorded start date
  // through the selected month/current date.
  const recurringExpenseStartDate = (expense: Expense) => expense.recurring_start_date || expense.date;
  const expenseAppliesToMonth = (expense: Expense, monthKeyValue: string) => {
    const vehicle = cars.find(
      (c) => c.identification === expense.vehicle_identification,
    );
    const purchaseMonth = vehicle?.purchase_date
      ? monthKey(vehicle.purchase_date)
      : "";
    return (
      (!expense.recurring_monthly &&
        monthKey(expense.date) === monthKeyValue) ||
      (Boolean(expense.recurring_monthly) &&
        recurringExpenseAppliesToMonth(expense,monthKeyValue) &&
        (!purchaseMonth || purchaseMonth <= monthKeyValue))
    );
  };
  const recurringMonthsThroughToday = (expense: Expense) => {
    const vehicle = cars.find(
      (c) => c.identification === expense.vehicle_identification,
    );
    const expenseStart =
      vehicle?.purchase_date && vehicle.purchase_date > recurringExpenseStartDate(expense)
        ? vehicle.purchase_date
        : recurringExpenseStartDate(expense);
    return recurringExpenseMonthCount(expense,today().slice(0,7),expenseStart);
  };
  const expenseAmountForPeriod = (expense: Expense, period: string) => {
    const amount = isInsuranceReimbursement(expense)
      ? -Math.abs(num(expense.amount))
      : Math.abs(num(expense.amount));
    if (period === "custom-range" && expense.recurring_monthly) {
      return amount * customRangeMonths.filter((key) => expenseAppliesToMonth(expense, key)).length;
    }
    if (period === "all" && expense.recurring_monthly)
      return amount * recurringMonthsThroughToday(expense);
    if (period === "all-through-today" && expense.recurring_monthly) {
      const months = recurringMonthsThroughToday(expense);
      if (months === 0) return 0;
      return amount * (months - 1 + currentMonthFraction);
    }
    return amount;
  };
  const expenseIncludedInPeriod = (expense: Expense, selectedMonth: string) => {
    if (isCustomMonthRange) return expense.recurring_monthly
      ? customRangeMonths.some((key) => expenseAppliesToMonth(expense, key))
      : selectedRangeHasDate(expense.date);
    return selectedMonth !== "all" || Boolean(expense.recurring_monthly) || expense.date <= today();
  };
  const expenseAppliesToSelectedPeriod = (expense: Expense) => isCustomMonthRange
    ? customRangeMonths.some((key) => expenseAppliesToMonth(expense, key))
    : month === "all" || expenseAppliesToMonth(expense, month);
  // The vehicle odometer is already the vehicle's cumulative distance.
  // Adding rental km to it would count those trips twice.
  const totalVehicleKilometres = (c: Car) => num(c.odometer_km);
  const totalDepreciation = (c: Car) =>
    Math.max(0, num(c.purchase_price) - num(c.current_value));
  const decliningBalanceValue = (c: Car, days: number) =>
    (decliningBalanceBookValueCentsAtAgeDays(c, days) ?? 0) / 100;
  const rentalDepreciation = (r: Rental) => {
    const c = cars.find((x) => x.identification === r.vehicle_identification);
    if (!c) return 0;
    if (c.depreciation_model !== "declining_balance")
      return rentalDistance(r) * num(c.depreciation_per_km);
    const rentalDays = dateDiff(r.start_date, r.end_date);
    const rentalEndExclusive = new Date(new Date(`${r.start_date}T00:00:00Z`).getTime() + rentalDays * 86400000).toISOString().slice(0, 10);
    return (rentalIntervalDepreciationCents(c, r.start_date, rentalEndExclusive) ?? 0) / 100;
  };
  const daysInMonth = (monthKeyValue: string) => {
    const [year, monthNumber] = monthKeyValue.split("-").map(Number);
    return new Date(year, monthNumber, 0).getDate();
  };
  const monthKeysBetween = (startMonth: string, endMonth: string) => {
    const keys: string[] = [];
    let year = Number(startMonth.slice(0, 4));
    let monthNumber = Number(startMonth.slice(5, 7));
    const endYear = Number(endMonth.slice(0, 4));
    const endMonthNumber = Number(endMonth.slice(5, 7));
    while (
      year < endYear ||
      (year === endYear && monthNumber <= endMonthNumber)
    ) {
      keys.push(`${year}-${String(monthNumber).padStart(2, "0")}`);
      monthNumber += 1;
      if (monthNumber > 12) {
        monthNumber = 1;
        year += 1;
      }
    }
    return keys;
  };
  const rentalDaysInMonth = (r: Rental, monthKeyValue: string) => {
    return rentalDaysWithinMonth(r.start_date, r.end_date, monthKeyValue);
  };
  const nextMonthKey = (monthKeyValue: string) => {
    const [year, monthNumber] = monthKeyValue.split("-").map(Number);
    return new Date(Date.UTC(year, monthNumber, 1)).toISOString().slice(0, 7);
  };
  const rentalAmountForSelectedPeriod = (r: Rental, amount: number, unitsPerValue = 100) =>
    isCustomMonthRange
      ? customRangeMonths.reduce((sum, key) => sum + allocateAmountToMonthByServiceDays(amount, r.start_date, r.end_date, key, unitsPerValue), 0)
      : month === "all"
        ? amount
        : allocateAmountToMonthByServiceDays(amount, r.start_date, r.end_date, month, unitsPerValue);
  const rentalRevenueForSelectedPeriod = (r: Rental) =>
    "__base_rental" in r && month !== "all"
      ? (isCustomMonthRange
        ? customRangeMonths.reduce((sum, key) => sum + assignedRentalRevenueForPeriodCents(r as any, `${key}-01`, `${nextMonthKey(key)}-01`) / 100, 0)
        : assignedRentalRevenueForPeriodCents(r as any, `${month}-01`, `${nextMonthKey(month)}-01`) / 100)
      : Math.round(rentalAmountForSelectedPeriod(r, rentalRevenue(r)) * 100) / 100;
  const rentalDistanceForSelectedPeriod = (r: Rental) =>
    rentalAmountForSelectedPeriod(r, rentalDistance(r), 1000);
  const rentalDaysForSelectedPeriod = (r: Rental) =>
    isCustomMonthRange
      ? customRangeMonths.reduce((sum, key) => sum + rentalDaysInMonth(r, key), 0)
      : month === "all" ? dateDiff(r.start_date, r.end_date) : rentalDaysInMonth(r, month);
  const rentalDepreciationForSelectedPeriod = (r: Rental) =>
    Math.round(rentalAmountForSelectedPeriod(r, rentalDepreciation(r)) * 100) / 100;
  const vehicleDepreciationForSelectedPeriod = (c: Car): number | null => {
    if (c.depreciation_model !== "declining_balance") return null;
    const dayAfter = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);
    const nextMonth = (monthKeyValue: string) => {
      const [year, monthNumber] = monthKeyValue.split("-").map(Number);
      return new Date(Date.UTC(year, monthNumber, 1)).toISOString().slice(0, 10);
    };
    const startDate = customRangeBounds?.startDate || (month === "all" ? "0001-01-01" : `${month}-01`);
    const endDateExclusive = customRangeBounds
      ? dayAfter(customRangeBounds.endDate)
      : month === "all"
        ? allTimeBasis === "through-today" ? dayAfter(today()) : nextMonth(allTimeEndMonth)
        : nextMonth(month);
    const cents = timeBasedVehicleDepreciationCents(c, startDate, endDateExclusive);
    return cents == null ? null : cents / 100;
  };
  const insuranceConfigured = (
    vehicleIdentification: number | null | undefined,
  ) => {
    const c = cars.find(
      (vehicle) => vehicle.identification === vehicleIdentification,
    );
    return Boolean(
      c &&
        (num(c.personal_insurance_monthly) > 0 ||
          num(c.commercial_insurance_daily) > 0 ||
          expenses.some(
            (expense) =>
              expense.vehicle_identification === vehicleIdentification &&
              isInsuranceExpense(expense),
          ) || insuranceRecords.some((record) => Number(record.vehicle_identification) === vehicleIdentification) || insurancePremiums.some((premium) => Number(premium.vehicle_identification) === vehicleIdentification)),
    );
  };
  const insuranceBreakdownForMonth = (c: Car, monthKeyValue: string) => {
    const [year, monthNumber] = monthKeyValue.split("-").map(Number);
    return insuranceBreakdownForDateRange(c, `${monthKeyValue}-01`, new Date(Date.UTC(year, monthNumber, 0)).toISOString().slice(0, 10));
  };
  const calculateInsuranceBreakdownForDates = (c: Car, startDate: string, endDate: string): MonthlyInsuranceBreakdown => {
    const base = calculateInsuranceBreakdownForDateRange({ car: c, startDate, endDate, premiums: insurancePremiums, records: insuranceRecords, expenses });
    if (base.regularSource !== "default" && base.regularSource !== "vehicle") return base;
    const personalMonthly = num(c.personal_insurance_monthly) || 337.82;
    const personalDaily = personalMonthly * 12 / 365;
    const commercialDaily = num(c.commercial_insurance_daily);
    let commercialRentalDays = 0;
    for (let date = startDate; date <= endDate; date = new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)) {
      if (performanceRentals.some((r) => r.vehicle_identification === c.identification && Boolean(r.commercial_insurance_used) && r.start_date <= date && date < r.end_date)) commercialRentalDays++;
    }
    const commercialAdjustment = commercialRentalDays * (commercialDaily - personalDaily);
    if (commercialAdjustment <= 0) return base;
    return withCommercialInsuranceAdjustment(base, commercialAdjustment);
  };
  const insuranceBreakdownForDateRange = (c: Car, startDate: string, endDate: string) => calculateInsuranceBreakdownForDates(c, startDate, endDate);
  const insuranceCostForMonth = (c: Car, monthKeyValue: string) => insuranceBreakdownForMonth(c, monthKeyValue).netBusiness;
  const insuranceGrossCostForMonth = (c: Car, monthKeyValue: string) => insuranceBreakdownForMonth(c, monthKeyValue).gross;
  const insuranceFinancingCostForMonth = (c: Car, monthKeyValue: string) => insuranceBreakdownForMonth(c, monthKeyValue).pdProtectFinancingCost;
  const insuranceScheduledCashForMonth = (c: Car, monthKeyValue: string) => insuranceBreakdownForMonth(c, monthKeyValue).pdProtectScheduledCash;
  const renterCoveredInsuranceForMonth = (c: Car, monthKeyValue: string) => insuranceBreakdownForMonth(c, monthKeyValue).renterCovered;
  const insuranceReimbursementCashForMonth=(carIds:number[],monthKeyValue:string)=>insuranceReceiptsForCashMonth(insuranceReimbursementTransactions,carIds,monthKeyValue,today());
  const insuranceCashPaidForMonth=(carIds:number[],monthKeyValue:string)=>insuranceCashPayments
    .filter((payment)=>carIds.includes(Number(payment.vehicle_identification))&&(monthKeyValue==='all'?payment.transaction_date<=today():String(payment.transaction_date).slice(0,7)===monthKeyValue))
    .reduce((sum,payment)=>sum+Number(payment.amount_cents||0)/100,0);
  const insuranceCostForCoveragePeriods=(carIds:number[],monthKeyValue:string)=>insuranceRecords
    .filter((record)=>carIds.includes(Number(record.vehicle_identification))&&record.responsibility!=='renter'&&(monthKeyValue==='all'?record.period_start<=today():String(record.period_start).slice(0,7)===monthKeyValue))
    .reduce((sum,record)=>sum+Number(record.amount_cents||0)/100,0);
  const automaticLoanBreakdownForSelectedPeriod = (c: Car) => isCustomMonthRange
    ? sumMonthlyLoanFlows(customRangeMonths, (key) => automaticLoanBreakdownForMonth(c, key))
    : month === "all" ? automaticLoanBreakdownThroughToday(c) : automaticLoanBreakdownForMonth(c, month);
  const insuranceCostForSelectedPeriod = (c: Car) => isCustomMonthRange
    ? sumMonthlyValues(customRangeMonths, (key) => insuranceCostForMonth(c, key))
    : month === "all" ? insuranceCostThroughToday(c) : insuranceCostForMonth(c, month);
  const insuranceGrossCostForSelectedPeriod = (c: Car) => isCustomMonthRange
    ? sumMonthlyValues(customRangeMonths, (key) => insuranceGrossCostForMonth(c, key))
    : month === "all" ? monthKeysBetween(monthKey(c.purchase_date || allTimeEndMonth + "-01"), allTimeEndMonth).reduce((sum, key) => sum + insuranceGrossCostForMonth(c, key), 0) : insuranceGrossCostForMonth(c, month);
  const renterCoveredInsuranceForSelectedPeriod = (c: Car) => isCustomMonthRange
    ? sumMonthlyValues(customRangeMonths, (key) => renterCoveredInsuranceForMonth(c, key))
    : month === "all" ? monthKeysBetween(monthKey(c.purchase_date || allTimeEndMonth + "-01"), allTimeEndMonth).reduce((sum, key) => sum + renterCoveredInsuranceForMonth(c, key), 0) : renterCoveredInsuranceForMonth(c, month);
  const insuranceFinancingCostForSelectedPeriod = (c: Car) => isCustomMonthRange
    ? sumMonthlyValues(customRangeMonths, (key) => insuranceFinancingCostForMonth(c, key))
    : month === "all" ? monthKeysBetween(monthKey(c.purchase_date || allTimeEndMonth + "-01"), allTimeEndMonth).reduce((sum, key) => sum + insuranceFinancingCostForMonth(c, key), 0) : insuranceFinancingCostForMonth(c, month);
  const insuranceScheduledCashForSelectedPeriod = (c: Car) => isCustomMonthRange
    ? sumMonthlyValues(customRangeMonths, (key) => insuranceScheduledCashForMonth(c, key))
    : month === "all" ? monthKeysBetween(monthKey(c.purchase_date || allTimeEndMonth + "-01"), allTimeEndMonth).reduce((sum, key) => sum + insuranceScheduledCashForMonth(c, key), 0) : insuranceScheduledCashForMonth(c, month);
  const insuranceReimbursementCashForSelectedPeriod = (carIds: number[]) => isCustomMonthRange
    ? sumMonthlyValues(customRangeMonths, (key) => insuranceReimbursementCashForMonth(carIds, key))
    : insuranceReimbursementCashForMonth(carIds, month);
  const insuranceCashPaidForSelectedPeriod = (carIds: number[]) => isCustomMonthRange
    ? sumMonthlyValues(customRangeMonths, (key) => insuranceCashPaidForMonth(carIds, key))
    : insuranceCashPaidForMonth(carIds, month);
  const loanConfigured = isLoanConfigured;
  const loanScheduleSummary = (c: Car) => {
    const contractual = loanContractualSummary(c);
    return {
      monthlyPayment: loanMonthlyPayment(c),
      totalRepayment: contractual.totalPayments,
      totalInterest: contractual.calculatedInterest,
      statedInterest: contractual.scheduledInterest,
      finalPaymentAmount: contractual.finalPaymentAmount,
      payoffDate: contractual.payoffDate,
      regularPaymentCount: contractual.regularPaymentCount,
    };
  };
  const loanStateThroughMonth = (c: Car, endMonth: string) => {
    const latest = [...(vehicleLoanLedgers[c.identification]?.reconciliations || [])]
      .filter((item) => item.effective_date.slice(0, 7) <= endMonth)
      .sort((a, b) => b.effective_date.localeCompare(a.effective_date) || b.identification - a.identification)[0] || null;
    return calculateLoanThroughMonth(c, expenses, endMonth, latest);
  };
  const postedLoanTransactionsFor = (c: Car, asOfDate = today()) =>
    (vehicleLoanLedgers[c.identification]?.transactions || []).filter((tx) => tx.status === "posted" && tx.transaction_date <= asOfDate && tx.transaction_date <= today());
  const actualLoanTransactionsFor = (c: Car) =>
    (vehicleLoanLedgers[c.identification]?.transactions || []).map((tx) => ({ ...tx, type: tx.transaction_type }));
  const actualLoanBalanceFor = (c: Car, asOfDate = today()) => {
    const effectiveAsOfDate = asOfDate < today() ? asOfDate : today();
    const latest = [...(vehicleLoanLedgers[c.identification]?.reconciliations || [])]
      .filter((item) => item.effective_date <= effectiveAsOfDate)
      .sort((a,b)=>b.effective_date.localeCompare(a.effective_date)||b.identification-a.identification)[0];
    const legacyBalance = c.loan_balance_effective_date && c.loan_balance_effective_date <= effectiveAsOfDate
      ? { effective_date: c.loan_balance_effective_date, balance_cents: Math.round(num(c.loan_current_balance) * 100) }
      : null;
    const reconciliation = latest && (!legacyBalance || latest.effective_date >= legacyBalance.effective_date) ? latest : legacyBalance;
    if (!reconciliation && num(c.loan_original_amount) <= 0 && num(c.loan_current_balance) > 0) return num(c.loan_current_balance);
    const hasPostedLoanEvidence = postedLoanTransactionsFor(c, effectiveAsOfDate).length > 0;
    const hasLoanIdentity = Boolean(c.loan_lender?.trim() || c.loan_agreement_reference?.trim() || c.loan_first_payment_date || reconciliation || num(c.loan_original_amount) > 0 && hasPostedLoanEvidence);
    if (!hasLoanIdentity) return c.loan_start_date || (vehicleLoanLedgers[c.identification]?.transactions || []).length ? null : 0;
    if (!reconciliation && num(c.loan_original_amount) <= 0) return null;
    return principalEstimateFromTransactions(c, actualLoanTransactionsFor(c), reconciliation, effectiveAsOfDate);
  };
  const actualLoanBalanceSourceFor = (c: Car, asOfDate = today()) => {
    const effectiveAsOfDate = asOfDate < today() ? asOfDate : today();
    const latest = [...(vehicleLoanLedgers[c.identification]?.reconciliations || [])].filter((item) => item.effective_date <= effectiveAsOfDate)
      .sort((a,b)=>b.effective_date.localeCompare(a.effective_date)||b.identification-a.identification)[0];
    const legacyDate = c.loan_balance_effective_date && c.loan_balance_effective_date <= effectiveAsOfDate ? c.loan_balance_effective_date : null;
    if (latest && (!legacyDate || latest.effective_date >= legacyDate)) {
      return postedLoanTransactionsFor(c, effectiveAsOfDate).some((tx) => tx.transaction_date > latest.effective_date)
        ? `Estimate from statement reconciliation · ${latest.effective_date} · less posted principal`
        : `Statement reconciled · ${latest.effective_date}`;
    }
    if (legacyDate) return postedLoanTransactionsFor(c, effectiveAsOfDate).some((tx) => tx.transaction_date > legacyDate)
      || dashboardTransactions.some((tx) => tx.status === "posted" && tx.source_type === "expense" && tx.vehicle_identification === c.identification && tx.transaction_date > legacyDate && tx.transaction_date <= effectiveAsOfDate && (tx.expense_treatment === "loan_principal" || /principal/i.test(tx.expense_category || "")))
      ? `Estimate from unverified legacy balance · ${legacyDate} · less posted principal`
      : `Unverified legacy balance · ${legacyDate}`;
    if (num(c.loan_original_amount) <= 0 && num(c.loan_current_balance) > 0) return "Unverified legacy balance without effective date";
    return c.loan_lender?.trim() || c.loan_agreement_reference?.trim() || c.loan_first_payment_date || num(c.loan_original_amount) > 0 && postedLoanTransactionsFor(c, effectiveAsOfDate).length
      ? "Estimate from original principal and posted principal"
      : "Unavailable · no identified loan or statement";
  };
  const postedExpensePrincipalThrough = (c: Car, asOfDate = today()) => {
    const linked = new Set((vehicleLoanLedgers[c.identification]?.transactions || []).filter((tx) => tx.status === "posted" && tx.transaction_date <= asOfDate).map((tx) => tx.expense_identification).filter((id): id is number => id != null));
    return dashboardTransactions.filter((tx) => tx.status === "posted" && tx.source_type === "expense" && tx.vehicle_identification === c.identification
      && tx.transaction_date <= asOfDate && (tx.expense_treatment === "loan_principal" || /principal/i.test(tx.expense_category || "")) && !linked.has(tx.source_id))
      .reduce((sum, tx) => sum + tx.amount_cents, 0) / 100;
  };
  const principalPaidFor = (c: Car, asOfDate = today()) => postedLoanTransactionsFor(c, asOfDate).reduce((sum, tx) => sum + tx.principal_cents, 0) / 100 + postedExpensePrincipalThrough(c, asOfDate);
  const loanBreakdownForMonth = (c: Car, monthKeyValue: string) =>
    loanStateThroughMonth(c, monthKeyValue).byMonth.get(monthKeyValue) ||
    { payment: 0, principal: 0, interest: 0 };
  const loanBreakdownThroughMonth = (c: Car, endMonth: string) =>
    loanStateThroughMonth(c, endMonth).total;
  const hasDatedBalanceRecord = (c: Car, asOfDate = today()) =>
    Boolean(c.loan_balance_effective_date && c.loan_balance_effective_date <= asOfDate)
    || (vehicleLoanLedgers[c.identification]?.reconciliations || []).some((row) => row.effective_date <= asOfDate);
  const loanBalanceForCar = (c: Car) => {
    if (num(c.loan_original_amount) <= 0 && !hasDatedBalanceRecord(c)) {
      if (num(c.loan_current_balance) > 0) return num(c.loan_current_balance);
      const hasLoanIdentity = Boolean(c.loan_lender?.trim() || c.loan_agreement_reference?.trim() || c.loan_first_payment_date
        || postedLoanTransactionsFor(c).length);
      const hasUnverifiedLoanRecord = Boolean(c.loan_start_date || (vehicleLoanLedgers[c.identification]?.transactions || []).length);
      return hasLoanIdentity || hasUnverifiedLoanRecord ? null : 0;
    }
    return actualLoanBalanceFor(c);
  };
  const loanBalances = performanceCars.map((car) => isCustomMonthRange ? actualLoanBalanceFor(car, customRangeBounds!.endDate) : loanBalanceForCar(car));
  const totalLoanBalance = loanBalances.some((balance) => balance == null) ? null : loanBalances.reduce<number>((sum, balance) => sum + (balance ?? 0), 0);
  const totalOriginalLoan = performanceCars.reduce((sum, car) => sum + Math.max(0, num(car.loan_original_amount)), 0);
  const totalLoanPrincipalPaid = performanceCars.reduce((sum, car) => sum + principalPaidFor(car, isCustomMonthRange ? customRangeBounds!.endDate : today()), 0);
  const loanRemainingPayments = (c: Car, asOfDate = today()) => {
    const effectiveAsOfDate = asOfDate < today() ? asOfDate : today();
    const latest = [...(vehicleLoanLedgers[c.identification]?.reconciliations || [])]
      .filter((item) => item.effective_date <= effectiveAsOfDate)
      .sort((a,b)=>b.effective_date.localeCompare(a.effective_date)||b.identification-a.identification)[0] || null;
    const legacyBalance = c.loan_balance_effective_date && c.loan_balance_effective_date <= effectiveAsOfDate
      ? { effective_date: c.loan_balance_effective_date, balance_cents: Math.round(num(c.loan_current_balance) * 100) }
      : null;
    const reconciliation = latest && (!legacyBalance || latest.effective_date >= legacyBalance.effective_date) ? latest : legacyBalance;
    return contractualLoanPaymentSchedule(c, actualLoanTransactionsFor(c), asOfDate, 30, reconciliation)
      .filter((row) => row.status !== "paid").reduce((sum, row) => sum + row.payment, 0);
  };
  const totalLoanRemainingPayments = performanceCars.reduce((sum, car) => sum + loanRemainingPayments(car, isCustomMonthRange ? customRangeBounds!.endDate : today()), 0);
  const isManualFinanceRecord = (expense: Expense) => {
    const c = cars.find(
      (vehicle) => vehicle.identification === expense.vehicle_identification,
    );
    return Boolean(
      c &&
        loanConfigured(c) &&
        expense.date >= String(c.loan_start_date) &&
        isFinanceCategory(expense),
    );
  };
  const isManualPrincipalEntry = (expense: Expense) =>
    isManualFinanceRecord(expense) &&
    isFinancePrincipal(expense);
  const isManualInterestEntry = (expense: Expense) =>
    isManualFinanceRecord(expense) && isFinanceInterest(expense);
  const automaticFinanceForMonth = (monthKeyValue: string) =>
    cars.reduce((sum, c) => sum + loanBreakdownForMonth(c, monthKeyValue).payment, 0);
  const automaticPrincipalForMonth = (monthKeyValue: string) =>
    cars.reduce((sum, c) => sum + loanBreakdownForMonth(c, monthKeyValue).principal, 0);
  const automaticInterestForMonth = (monthKeyValue: string) =>
    cars.reduce((sum, c) => sum + loanBreakdownForMonth(c, monthKeyValue).interest, 0);
  const isManualFinanceEntry = isManualFinanceRecord;
  const automaticLoanBreakdownForMonth = (c: Car, monthKeyValue: string) =>
    loanBreakdownForMonth(c, monthKeyValue);
  const automaticLoanBreakdownThroughToday = (c: Car) =>
    Array.from(loanStateThroughMonth(c, allTimeEndMonth).byMonth.entries()).reduce(
      (total, [, part]) => {
        return {
          payment: total.payment + part.payment,
          principal: total.principal + part.principal,
          interest: total.interest + part.interest,
        };
      },
      { payment: 0, principal: 0, interest: 0 },
    );
  const insuranceCostThroughToday = (c: Car) =>
    monthKeysBetween(
      monthKey(c.purchase_date || allTimeEndMonth + "-01"),
      allTimeEndMonth,
    ).reduce((sum, key) => {
      const hasRecordedCost = expenses.some(
        (expense) =>
          expense.vehicle_identification === c.identification &&
          isInsuranceExpense(expense) &&
          !expense.recurring_monthly &&
          expenseAppliesToMonth(expense, key),
      ) || insuranceRecords.some((record)=>Number(record.vehicle_identification)===c.identification&&String(record.period_start).slice(0,7)===key);
      const amount = insuranceCostForMonth(c, key);
      return sum + amount * (hasRecordedCost ? 1 : allTimeMonthFactor(key));
    }, 0);
  const isVehicleFinanceExpense = (c: Car, expense: Expense) => {
    const category = String(expense.category || "").toLowerCase();
    return (
      expense.vehicle_identification === c.identification &&
      (category.includes("finance") ||
        category.includes("loan") ||
        expense.treatment === "loan_principal")
    );
  };
  const vehicleCostSummary = (c: Car, marketValueOverride?: number) => {
    const posted = postedLoanTransactionsFor(c);
    const principalPaid = posted.reduce((sum, tx) => sum + tx.principal_cents, 0) / 100;
    const interestPaid = posted.reduce((sum, tx) => sum + tx.interest_cents, 0) / 100;
    const financePaid = posted.reduce((sum, tx) => sum + tx.principal_cents + tx.interest_cents + tx.fees_cents, 0) / 100;
    const originalLoan = Math.max(0, num(c.loan_original_amount));
    const initialCash =
      originalLoan > 0
        ? Math.max(0, num(c.purchase_price) - originalLoan)
        : Math.max(0, num(c.purchase_price));
    const loanBalance = loanBalanceForCar(c);
    const otherExpenses = expenses
      .filter(
        (expense) =>
          expense.vehicle_identification === c.identification &&
          expense.date <= today() &&
          !isVehicleFinanceExpense(c, expense) &&
          !isInsuranceExpense(expense) &&
          !isInsuranceReimbursement(expense),
      )
      .reduce((sum, expense) => sum + expenseAmountForPeriod(expense, "all"), 0);
    const insurance = insuranceConfigured(c.identification)
      ? insuranceCostThroughToday(c)
      : 0;
    const cashPaidTowardVehicle = initialCash + financePaid;
    const insuranceReimbursements = expenses
      .filter(
        (expense) =>
          expense.vehicle_identification === c.identification &&
          isInsuranceReimbursement(expense) &&
          expense.date <= today(),
      )
      .reduce((sum, expense) => sum + Math.abs(expenseAmountForPeriod(expense, "all")), 0) +
      insuranceReimbursementTransactions.filter((payment)=>payment.status==='posted'&&Number(payment.vehicle_identification)===c.identification&&payment.transaction_date<=today()).reduce((sum,payment)=>sum+Number(payment.amount_cents||0)/100,0);
    const totalCashOutlay = cashPaidTowardVehicle + otherExpenses + insurance - insuranceReimbursements;
    const equity = loanBalance == null ? null : num(marketValueOverride ?? c.current_value) - loanBalance;
    return {
      initialCash,
      financePaid,
      principalPaid,
      interestPaid,
      insuranceReimbursements,
      loanBalance,
      equity,
      otherExpenses: otherExpenses + insurance,
      cashPaidTowardVehicle,
      totalCashOutlay,
      netCost: equity == null ? null : totalCashOutlay - equity,
    };
  };
  const depreciationDescription = (c: Car) =>
    c.depreciation_model === "declining_balance"
      ? `${Math.round(num(c.annual_decline_rate) * 100)}% annual declining balance`
      : `${money(num(c.depreciation_per_km))}/km mileage estimate`;
  const expensesFor = (identification: number) =>
    expenses.filter((e) => e.rental_identification === identification);
  const carExpenses = (identification: number, monthFilter?: string) =>
    expenses.filter(
      (e) =>
        e.vehicle_identification === identification &&
        (!monthFilter || monthKey(e.date) === monthFilter),
    );
  const allocatedMonthly = (carId: number, monthFilter: string) => {
    const c = cars.find((x) => x.identification === carId);
    if (!c) return 0;
    const all = expenses.filter(
      (e) =>
        e.vehicle_identification === carId &&
        monthKey(e.date) === monthFilter &&
        e.treatment !== "loan_principal",
    );
    return all.reduce((s, e) => s + num(e.amount), 0);
  };
  const visibleExpenses = useMemo(
    () =>
      performanceExpenses
        .filter(
          (e) =>
            expenseIncludedInPeriod(e, month) &&
            expenseAppliesToSelectedPeriod(e) &&
            (carFilter === "all" ||
              String(e.vehicle_identification || "") === carFilter) &&
            `${e.description} ${e.category} ${carName(e.vehicle_identification)}`
              .toLowerCase()
              .includes(search.toLowerCase()),
        )
        .sort((first, second) => second.date.localeCompare(first.date)),
    [performanceExpenses, month, customMonthRange, carFilter, search, cars],
  );
  const monthRentals = performanceRentals.filter((r) => isCustomMonthRange
    ? customRangeMonths.some((key) => rentalDaysInMonth(r, key) > 0)
    : month === "all" || rentalDaysInMonth(r, month) > 0);
  const completedMonthRentals = monthRentals.filter(
    (r) => r.end_date <= today(),
  );
  const revenue = monthRentals.reduce((s, r) => s + rentalRevenueForSelectedPeriod(r), 0);
  const platformCosts = monthRentals.reduce(
    (s, r) => s + rentalPlatformCosts(r),
    0,
  );
  const completedPlatformCosts = completedMonthRentals.reduce(
    (s, r) => s + rentalPlatformCosts(r),
    0,
  );
  const completedRevenue = completedMonthRentals.reduce(
    (s, r) => s + rentalRevenueForSelectedPeriod(r),
    0,
  );
  const automaticInsurance =
    isCustomMonthRange
      ? performanceCars.reduce((sum, car) => sum + insuranceGrossCostForSelectedPeriod(car), 0)
      : month === "all"
      ? performanceCars.reduce(
          (sum, car) => sum + insuranceGrossCostForSelectedPeriod(car),
          0,
        )
      : performanceCars.reduce(
          (sum, car) => sum + insuranceGrossCostForMonth(car, month),
          0,
        );
  const selectedAutomaticLoan = performanceCars.reduce(
    (total, car) => {
      const part = automaticLoanBreakdownForSelectedPeriod(car);
      return {
        payment: total.payment + part.payment,
        principal: total.principal + part.principal,
        interest: total.interest + part.interest,
      };
    },
    { payment: 0, principal: 0, interest: 0 },
  );
  const automaticFinance =
    selectedAutomaticLoan.payment;
  const automaticPrincipal =
    selectedAutomaticLoan.principal;
  const automaticInterest =
    selectedAutomaticLoan.interest;
  const legacyInsuranceReimbursements = isCustomMonthRange
    ? customRangeMonths.reduce((sum, key) => sum + insuranceReimbursementsForPeriod(performanceExpenses, key, expenseAmountForPeriod, key), 0)
    : insuranceReimbursementsForPeriod(performanceExpenses, month, expenseAmountForPeriod, calculationPeriod);
  const insuranceReimbursements = legacyInsuranceReimbursements + insuranceReimbursementCashForSelectedPeriod(performanceCars.map(car=>car.identification));
  const insuranceCoverageReimbursements = legacyInsuranceReimbursements + performanceCars.reduce((sum, car) => sum + renterCoveredInsuranceForSelectedPeriod(car), 0);
  const insuranceFinancingCost = performanceCars.reduce((sum, car) => sum + insuranceFinancingCostForSelectedPeriod(car), 0);
  const insuranceScheduledCash = performanceCars.reduce((sum, car) => sum + insuranceScheduledCashForSelectedPeriod(car), 0);
  const completedInsuranceReimbursements = performanceExpenses
    .filter(
      (expense) =>
        isInsuranceReimbursement(expense) &&
        expense.date <= today() &&
        (isCustomMonthRange ? selectedRangeHasDate(expense.date) : month === "all" || monthKey(expense.date) === month),
    )
    .reduce(
      (sum, expense) =>
        sum + Math.abs(expenseAmountForPeriod(expense, calculationPeriod)),
      0,
    );
  const monthExpenses = performanceExpenses
    .filter(
      (e) =>
        expenseIncludedInPeriod(e, month) &&
        expenseAppliesToSelectedPeriod(e) &&
        e.treatment !== "loan_principal" &&
        e.treatment !== "capital" &&
        !isManualFinanceEntry(e) &&
        !isInsuranceExpense(e) &&
        !isInsuranceReimbursement(e),
    )
    .reduce(
      (s, e) => s + expenseAmountForPeriod(e, calculationPeriod),
      netInsuranceCost(automaticInsurance, insuranceCoverageReimbursements) +
        platformCosts +
        automaticInterest + insuranceFinancingCost,
    );
  const otherCashExpenses = performanceExpenses
    .filter(
      (e) =>
        expenseIncludedInPeriod(e, month) &&
        expenseAppliesToSelectedPeriod(e) &&
        !isManualFinanceEntry(e) &&
        !isInsuranceExpense(e) &&
        !isInsuranceReimbursement(e),
    )
    .reduce((s, e) => s + expenseAmountForPeriod(e, calculationPeriod), 0);
  const otherCashExpenseItems = performanceExpenses
    .filter(
      (e) =>
        expenseIncludedInPeriod(e, month) &&
        expenseAppliesToSelectedPeriod(e) &&
        !isManualFinanceEntry(e) &&
        !isInsuranceExpense(e) &&
        !isInsuranceReimbursement(e),
    )
    .reduce((items, expense) => {
      const label = expense.description.trim() || expense.category;
      const amount = expenseAmountForPeriod(expense, calculationPeriod);
      const existing = items.find((item) => item.label === label);
      if (existing) existing.value += amount;
      else items.push({ label, value: amount });
      return items;
    }, [] as { label: string; value: number }[]);
  const insuranceCashOutflow = insuranceCashPaidForSelectedPeriod(performanceCars.map((car) => car.identification));
  const cashExpenses =
    insuranceCashOutflow +
    automaticFinance +
    platformCosts +
    otherCashExpenses;
  const cashExpenseBreakdown = {
    insurance: insuranceCashOutflow,
    insuranceReimbursements,
    finance: automaticFinance,
    other: otherCashExpenses + platformCosts,
    otherItems: [
      ...otherCashExpenseItems,
      ...(platformCosts > 0
        ? [{ label: "Platform costs", value: platformCosts }]
        : []),
    ],
  };
  const principal = performanceExpenses
    .filter(
      (e) =>
        expenseIncludedInPeriod(e, month) &&
        expenseAppliesToSelectedPeriod(e) &&
        e.treatment === "loan_principal" &&
        !isManualFinanceEntry(e) &&
        !isInsuranceReimbursement(e),
    )
    .reduce(
      (s, e) => s + expenseAmountForPeriod(e, calculationPeriod),
      automaticPrincipal,
    );
  const monthKm = monthRentals.reduce(
    (sum, rental) => sum + rentalDistanceForSelectedPeriod(rental),
    0,
  );
  const rentalDays = monthRentals.reduce((sum, rental) => sum + rentalDaysForSelectedPeriod(rental), 0);
  const distanceTrackedRentals = monthRentals.filter(
    (r) => rentalDistance(r) > 0,
  );
  const distanceTrackedKilometres = distanceTrackedRentals.reduce(
    (s, r) => s + rentalDistanceForSelectedPeriod(r),
    0,
  );
  const distanceTrackedRevenue = distanceTrackedRentals.reduce(
    (s, r) => s + rentalRevenueForSelectedPeriod(r),
    0,
  );
  const distanceTrackedRentalDays = distanceTrackedRentals.reduce((sum, rental) => sum + rentalDaysForSelectedPeriod(rental), 0);
  const revenueTrackedRentals = monthRentals.filter(
    (r) => rentalRevenueForSelectedPeriod(r) > 0,
  );
  const revenueTrackedTotal = revenueTrackedRentals.reduce(
    (s, r) => s + rentalRevenueForSelectedPeriod(r),
    0,
  );
  const revenueTrackedDays = revenueTrackedRentals.reduce((sum, rental) => sum + rentalDaysForSelectedPeriod(rental), 0);
  const averageRentalRevenue = revenueTrackedRentals.length
    ? revenueTrackedTotal / revenueTrackedRentals.length
    : 0;
  const averageKilometres = distanceTrackedRentals.length
    ? distanceTrackedKilometres / distanceTrackedRentals.length
    : 0;
  const averageRevenuePerRentalDay = revenueTrackedDays
    ? revenueTrackedTotal / revenueTrackedDays
    : 0;
  const averageDailyKilometres = distanceTrackedRentalDays
    ? distanceTrackedKilometres / distanceTrackedRentalDays
    : 0;
  const averageBookingLength = revenueTrackedRentals.length
    ? revenueTrackedDays / revenueTrackedRentals.length
    : 0;
  const transactionInSelectedPeriod = (date: string) => isCustomMonthRange
    ? date <= today() && selectedRangeHasDate(date)
    : date <= today() && (month === "all" || monthKey(date) === month);
  const otherRentalIncome = dashboardTransactions
    .filter((transaction) => transaction.status === "posted"
      && transaction.source_type === "rental"
      && transaction.type === "deposit_retained"
      && transactionInSelectedPeriod(transaction.transaction_date)
      && (vehicleFilter === "all" || transaction.vehicle_identification === Number(vehicleFilter)))
    .reduce((sum, transaction) => sum + Number(transaction.amount_cents || 0), 0) / 100;
  const completedOtherRentalIncome = dashboardTransactions
    .filter((transaction) => transaction.status === "posted"
      && transaction.source_type === "rental"
      && transaction.type === "deposit_retained"
      && transactionInSelectedPeriod(transaction.transaction_date)
      && rentals.some((rental) => rental.identification === transaction.source_id && rental.end_date <= today())
      && (vehicleFilter === "all" || transaction.vehicle_identification === Number(vehicleFilter)))
    .reduce((sum, transaction) => sum + Number(transaction.amount_cents || 0), 0) / 100;
  const revenuePerKilometre = distanceTrackedKilometres
    ? distanceTrackedRevenue / distanceTrackedKilometres
    : 0;
  const estimatedDep = monthRentals.reduce(
    (s, r) => s + rentalDepreciationForSelectedPeriod(r),
    0,
  );
  const operatingProfit = revenue + otherRentalIncome - monthExpenses + automaticInterest + insuranceFinancingCost;
  const cashProfitBeforePrincipal =
    completedRevenue + completedInsuranceReimbursements + insuranceReimbursementCashForSelectedPeriod(performanceCars.map(car=>car.identification)) - (cashExpenses - principal);
  const profit = operatingProfit - automaticInterest - insuranceFinancingCost - estimatedDep;
  // Cash flow is a booking forecast for the selected period: include active
  // and future bookings alongside the cash expenses allocated to that period.
  const cashFlow = revenue + insuranceReimbursements - cashExpenses;
  const performancePeriodStart = isCustomMonthRange
    ? customRangeBounds!.startDate
    : month === "all" ? monthRentals.map((r) => r.start_date).sort()[0] || today() : `${month}-01`;
  const performancePeriodEnd = isCustomMonthRange
    ? customRangeBounds!.endDate
    : month === "all" ? today() : new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0, 12).toISOString().slice(0, 10);
  const performancePeriodDays = Math.max(
    1,
    Math.floor(
      (new Date(`${performancePeriodEnd}T12:00:00`).getTime() -
        new Date(`${performancePeriodStart}T12:00:00`).getTime()) /
        86400000,
    ) + 1,
  );
  const vehiclePerformanceFor = (car: Car) => {
    const carRentals = monthRentals.filter(
      (rental) => rental.vehicle_identification === car.identification,
    );
    const carExpenses = performanceExpenses.filter(
      (expense) =>
        expense.vehicle_identification === car.identification &&
        expenseIncludedInPeriod(expense, month) &&
        expenseAppliesToSelectedPeriod(expense),
    );
    const loan = automaticLoanBreakdownForSelectedPeriod(car);
    const insuranceGross = insuranceGrossCostForSelectedPeriod(car);
    const insuranceRenterCovered = renterCoveredInsuranceForSelectedPeriod(car);
    const insuranceFinancingCost = insuranceFinancingCostForSelectedPeriod(car);
    const insuranceScheduledCash = insuranceScheduledCashForSelectedPeriod(car);
    const insurance = Math.max(0, insuranceGross - insuranceRenterCovered);
    const vehicleLedger = vehicleLoanLedgers[car.identification];
    const postedLedgerTransactions = (vehicleLedger?.transactions || []).filter((tx) => tx.status === "posted" && tx.transaction_date <= today() && expenseIncludedInPeriod({ date: tx.transaction_date, recurring_monthly: 0 } as Expense, month) && expenseAppliesToSelectedPeriod({ date: tx.transaction_date, recurring_monthly: 0 } as Expense));
    const unlinkedLedgerTransactions = postedLedgerTransactions.filter((tx) => tx.expense_identification == null);
    const ledgerPrincipal = postedLedgerTransactions.reduce((sum, tx) => sum + tx.principal_cents, 0) / 100;
    const ledgerInterest = postedLedgerTransactions.reduce((sum, tx) => sum + tx.interest_cents, 0) / 100;
    const ledgerFees = postedLedgerTransactions.reduce((sum, tx) => sum + tx.fees_cents, 0) / 100;
    const hasFinanceExpenseForPeriod = carExpenses.some(isManualFinanceEntry);
    const useActualLedger = postedLedgerTransactions.length > 0;
    const legacyInsuranceReimbursements = carExpenses
      .filter(isInsuranceReimbursement)
      .reduce(
        (sum, expense) =>
          sum + Math.abs(expenseAmountForPeriod(expense, calculationPeriod)),
        0,
      );
    const insuranceCoverageReimbursements = legacyInsuranceReimbursements + insuranceRenterCovered;
    const insuranceReimbursements=legacyInsuranceReimbursements+insuranceReimbursementCashForSelectedPeriod([car.identification]);
    const completedInsuranceReimbursements = carExpenses
      .filter((expense) => isInsuranceReimbursement(expense) && expense.date <= today())
      .reduce(
        (sum, expense) =>
          sum + Math.abs(expenseAmountForPeriod(expense, calculationPeriod)),
        0,
      );
    const isOperatingExpense = (expense: Expense) =>
      expense.treatment !== "loan_principal" &&
      expense.treatment !== "capital" &&
      !isManualFinanceEntry(expense) &&
      !isInsuranceExpense(expense) &&
      !isInsuranceReimbursement(expense);
    const otherOperatingCosts = carExpenses
      .filter(isOperatingExpense)
      .reduce(
        (sum, expense) =>
          sum + expenseAmountForPeriod(expense, calculationPeriod),
        0,
      );
    const revenue = carRentals.reduce(
      (sum, rental) => sum + rentalRevenueForSelectedPeriod(rental),
      0,
    );
    const completedRentals = carRentals.filter(
      (rental) => rental.end_date <= today(),
    );
    const completedRevenue = completedRentals.reduce(
      (sum, rental) => sum + rentalRevenueForSelectedPeriod(rental),
      0,
    );
    const operatingCosts = otherOperatingCosts +
      insuranceGross +
      carRentals.reduce(
        (sum, rental) => sum + rentalPlatformCosts(rental),
        0,
      );
    const netOperatingCosts = netInsuranceCost(operatingCosts, insuranceCoverageReimbursements);
    const linkedLoanExpenseIds = new Set((vehicleLedger?.transactions || []).filter((tx) => tx.status === "posted" && tx.transaction_date <= today()).map((tx) => tx.expense_identification).filter((id): id is number => id != null));
    const postedPrincipalExpensePayments = dashboardTransactions.filter((tx) => tx.status === "posted" && tx.source_type === "expense"
      && tx.vehicle_identification === car.identification && tx.transaction_date <= today()
      && (tx.expense_treatment === "loan_principal" || /principal/i.test(tx.expense_category || ""))
      && !linkedLoanExpenseIds.has(tx.source_id)
      && (isCustomMonthRange ? selectedRangeHasDate(tx.transaction_date) : month === "all" || monthKey(tx.transaction_date) === month));
    const nonLedgerPrincipal = postedPrincipalExpensePayments.reduce((sum, tx) => sum + tx.amount_cents, 0) / 100;
    const postedInterestExpensePayments = dashboardTransactions.filter((tx) => tx.status === "posted" && tx.source_type === "expense"
      && tx.vehicle_identification === car.identification && tx.transaction_date <= today()
      && /interest/i.test(tx.expense_category || "") && /finance|loan/i.test(tx.expense_category || "")
      && !linkedLoanExpenseIds.has(tx.source_id)
      && (isCustomMonthRange ? selectedRangeHasDate(tx.transaction_date) : month === "all" || monthKey(tx.transaction_date) === month));
    const nonLedgerInterestPaid = postedInterestExpensePayments.reduce((sum, tx) => sum + tx.amount_cents, 0) / 100;
    const actualLoanInterestPaid = (useActualLedger ? ledgerInterest : 0) + nonLedgerInterestPaid;
    const reportedLoanInterest = useActualLedger ? ledgerInterest + nonLedgerInterestPaid : nonLedgerInterestPaid || loan.interest;
    const financingInterest = reportedLoanInterest + insuranceFinancingCost;
    const principal = ledgerPrincipal + nonLedgerPrincipal;
    const rentalDays = carRentals.reduce((sum, rental) => sum + rentalDaysForSelectedPeriod(rental), 0);
    const mileageTotals = assignedRentalMileageTotals(carRentals.map((rental) => ({
      kilometres: rentalDistanceForSelectedPeriod(rental),
      estimated: Boolean((rental as any).mileageEstimated),
    })));
    const { totalKm: rentalKm, estimatedKm: estimatedRentalKm } = mileageTotals;
    const completedRentalDays = completedRentals.reduce((sum, rental) => sum + rentalDaysForSelectedPeriod(rental), 0);
    const distanceTrackedRentals = carRentals.filter(
      (rental) => rentalDistance(rental) > 0,
    );
    const distanceTrackedKilometres = distanceTrackedRentals.reduce(
      (sum, rental) => sum + rentalDistanceForSelectedPeriod(rental),
      0,
    );
    const distanceTrackedRentalDays = distanceTrackedRentals.reduce((sum, rental) => sum + rentalDaysForSelectedPeriod(rental), 0);
    const revenueTrackedRentals = carRentals.filter(
      (rental) => rentalRevenueForSelectedPeriod(rental) > 0,
    );
    const revenueTrackedTotal = revenueTrackedRentals.reduce(
      (sum, rental) => sum + rentalRevenueForSelectedPeriod(rental),
      0,
    );
    const revenueTrackedDays = revenueTrackedRentals.reduce((sum, rental) => sum + rentalDaysForSelectedPeriod(rental), 0);
    const distanceTrackedRevenue = distanceTrackedRentals.reduce(
      (sum, rental) => sum + rentalRevenueForSelectedPeriod(rental),
      0,
    );
    const depreciation = carRentals.reduce(
      (sum, rental) => sum + rentalDepreciationForSelectedPeriod(rental),
      0,
    );
    const completedDepreciation = completedRentals.reduce(
      (sum, rental) => sum + rentalDepreciationForSelectedPeriod(rental),
      0,
    );
    const otherRentalIncome = dashboardTransactions
      .filter((transaction) => transaction.status === "posted"
        && transaction.source_type === "rental"
        && transaction.type === "deposit_retained"
        && transaction.transaction_date <= today()
        && transaction.vehicle_identification === car.identification
        && (isCustomMonthRange ? selectedRangeHasDate(transaction.transaction_date) : month === "all" || monthKey(transaction.transaction_date) === month))
      .reduce((sum, transaction) => sum + Number(transaction.amount_cents || 0), 0) / 100;
    const completedOtherRentalIncome = dashboardTransactions
      .filter((transaction) => transaction.status === "posted"
        && transaction.source_type === "rental"
        && transaction.type === "deposit_retained"
        && transaction.transaction_date <= today()
        && transaction.vehicle_identification === car.identification
        && rentals.some((rental) => rental.identification === transaction.source_id && rental.end_date <= today())
        && (isCustomMonthRange ? selectedRangeHasDate(transaction.transaction_date) : month === "all" || monthKey(transaction.transaction_date) === month))
      .reduce((sum, transaction) => sum + Number(transaction.amount_cents || 0), 0) / 100;
    const operatingProfit = revenue + otherRentalIncome - operatingCosts;
    const completedOperatingProfit = completedRevenue + completedOtherRentalIncome - operatingCosts;
    const periodKeys=isCustomMonthRange?customRangeMonths:month==='all'?monthKeysBetween(monthKey(car.purchase_date||allTimeEndMonth+'-01'),allTimeEndMonth):[month];
    const fallbackInsuranceCash=periodKeys.filter(key=>!insuranceRecords.some(record=>Number(record.vehicle_identification)===car.identification&&String(record.period_start).slice(0,7)===key)).reduce((sum,key)=>sum+insuranceCostForMonth(car,key),0);
    const cashInsurance=insuranceCashPaidForSelectedPeriod([car.identification])+fallbackInsuranceCash;
    const cashExpenses = actualLoanInterestPaid + (useActualLedger ? ledgerFees : 0) + otherOperatingCosts
      + carRentals.reduce((sum,rental)=>sum+rentalPlatformCosts(rental),0) + cashInsurance + principal;
    const completedCashFlow =
      completedRevenue + completedInsuranceReimbursements + insuranceReimbursementCashForSelectedPeriod([car.identification]) - cashExpenses;
    const estimatedProfit = operatingProfit - financingInterest - depreciation;
    const performanceEndDate = isCustomMonthRange ? customRangeBounds!.endDate : month === "all" ? today() : month === allTimeEndMonth ? today() : `${month}-31`;
    const currentLoanBalance = actualLoanBalanceFor(car, performanceEndDate);
    return {
      car,
      bookings: carRentals.length,
      revenue,
      otherRentalIncome,
      completedRevenue,
      operatingCosts: netOperatingCosts,
      operatingProfit,
      operatingMargin: revenue + otherRentalIncome > 0 ? (operatingProfit / (revenue + otherRentalIncome)) * 100 : 0,
      completedOperatingProfit,
      completedOperatingMargin:
        completedRevenue + completedOtherRentalIncome > 0
          ? (completedOperatingProfit / (completedRevenue + completedOtherRentalIncome)) * 100
          : 0,
      cashExpenses,
      insuranceReimbursements,
      insuranceGross,
      insuranceRenterCovered,
      insuranceNet: insurance,
      insuranceFinancingCost,
      insuranceScheduledCash,
      principal,
      principalPaid: principalPaidFor(car, performanceEndDate),
      interestPaid: ledgerInterest + nonLedgerInterestPaid,
      feesPaid: postedLedgerTransactions.reduce((sum,tx)=>sum+tx.fees_cents,0)/100,
      loanBalance: currentLoanBalance,
      loanBalanceSource: actualLoanBalanceSourceFor(car, performanceEndDate),
      remainingLoanPayments: loanRemainingPayments(car, performanceEndDate),
      cashFlow: revenue + insuranceReimbursements - cashExpenses,
      cashFlowMargin:
        revenue > 0
          ? ((revenue + insuranceReimbursements - cashExpenses) / revenue) * 100
          : 0,
      completedCashFlow,
      completedCashFlowMargin:
        completedRevenue > 0 ? (completedCashFlow / completedRevenue) * 100 : 0,
      rentalKm,
      estimatedRentalKm,
      rentalDays,
      completedRentalDays,
      bookedDaysPercentage: (rentalDays / performancePeriodDays) * 100,
      averageRentalRevenue: revenueTrackedRentals.length
        ? revenueTrackedTotal / revenueTrackedRentals.length
        : 0,
      averageKilometres: distanceTrackedRentals.length
        ? distanceTrackedKilometres / distanceTrackedRentals.length
        : 0,
      averageRevenuePerRentalDay: revenueTrackedDays
        ? revenueTrackedTotal / revenueTrackedDays
        : 0,
      averageDailyKilometres: distanceTrackedRentalDays
        ? distanceTrackedKilometres / distanceTrackedRentalDays
        : 0,
      averageBookingLength: revenueTrackedRentals.length
        ? revenueTrackedDays / revenueTrackedRentals.length
        : 0,
      revenuePerKilometre: distanceTrackedKilometres
        ? distanceTrackedRevenue / distanceTrackedKilometres
        : 0,
      currentOdometer: totalVehicleKilometres(car),
      depreciation,
      completedDepreciation,
      completedNetIncome: completedOperatingProfit - financingInterest - completedDepreciation,
      financingInterest,
      estimatedProfit,
      profitMargin: revenue + otherRentalIncome > 0 ? (estimatedProfit / (revenue + otherRentalIncome)) * 100 : 0,
      utilization: (rentalDays / performancePeriodDays) * 100,
      averageRevenuePerDay: rentalDays ? revenue / rentalDays : 0,
    };
  };
  const chartData = useMemo(() => {
    const allDates = [
      ...performanceCars.map((c) => c.purchase_date).filter(Boolean),
      ...performanceRentals.flatMap((r) => [r.start_date, r.end_date]),
      ...performanceExpenses
        .filter((e) => !e.recurring_monthly)
        .map((e) => e.date),
      today(),
    ].sort();
    const start = isCustomMonthRange
      ? customRangeBounds!.startDate
      : month === "all"
        ? allDates[0] || today()
        : month + "-01";
    const end = isCustomMonthRange
      ? customRangeBounds!.endDate
      : month === "all"
        ? today()
        : new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0, 12)
            .toISOString()
            .slice(0, 10);
    const dates: string[] = [];
    for (
      let cursor = new Date(start + "T12:00:00");
      cursor <= new Date(end + "T12:00:00");
      cursor.setDate(cursor.getDate() + 1)
    ) {
      dates.push(cursor.toISOString().slice(0, 10));
    }
    const recurringAndAutomaticCostsByMonth = new Map<string, number>();
    return dates.map((date) => {
      const key = monthKey(date);
      let recurringAndAutomaticCosts = recurringAndAutomaticCostsByMonth.get(key);
      if (recurringAndAutomaticCosts == null) {
        const days = daysInMonth(key);
        const recurringCosts = performanceExpenses
          .filter(
            (e) => e.recurring_monthly && expenseAppliesToMonth(e, key)
              && !isManualFinanceEntry(e) && !isInsuranceExpense(e) && !isManualPrincipalEntry(e)
              && e.treatment !== "loan_principal" && e.treatment !== "capital",
          )
          .reduce((sum, expense) => sum + expenseAmountForPeriod(expense, key) / days, 0);
        const automaticCosts = (
          performanceCars.reduce((sum, car) => sum + insuranceCostForMonth(car, key), 0)
          + performanceCars.reduce((sum, car) => sum + automaticLoanBreakdownForMonth(car, key).interest, 0)
        ) / days;
        recurringAndAutomaticCosts = recurringCosts + automaticCosts;
        recurringAndAutomaticCostsByMonth.set(key, recurringAndAutomaticCosts);
      }
      const rs = performanceRentals.filter(
        (r) =>
          r.end_date <= today() &&
          date >= r.start_date &&
          (date < r.end_date || r.start_date === r.end_date),
      );
      const inc = rs.reduce(
        (sum, rental) =>
          sum + rentalRevenue(rental) / dateDiff(rental.start_date, rental.end_date),
        0,
      );
      const recordedCosts = performanceExpenses
        .filter(
          (e) =>
            expenseAppliesToMonth(e, key) &&
            !e.recurring_monthly &&
            !isManualFinanceEntry(e) &&
            !isInsuranceExpense(e) &&
            !isManualPrincipalEntry(e) &&
            e.treatment !== "loan_principal" &&
            e.treatment !== "capital" &&
            e.date === date,
        )
        .reduce((sum, expense) => sum + expenseAmountForPeriod(expense, date), 0);
      const cost =
        recordedCosts + recurringAndAutomaticCosts +
        rs.reduce(
          (s, r) =>
            s +
            rentalDepreciation(r) / dateDiff(r.start_date, r.end_date) +
            rentalPlatformCosts(r),
          0,
        );
      return {
        day: new Date(date + "T12:00:00").toLocaleDateString("en-CA", {
          month: "short",
          day: "numeric",
        }),
        income: Math.round(inc),
        costs: Math.round(cost),
      };
    });
  }, [performanceRentals, performanceExpenses, performanceCars, month, customMonthRange]);
  const depreciationCar =
    performanceCars.find((c) => c.identification === depreciationCarIdentification) ||
    performanceCars[0];
  const depreciationChartData = useDepreciationChartData(
    depreciationCar,
    valuations,
    decliningBalanceValue,
  );
  return {
    performanceCars,
    carName,
    rentalGrossRevenue,
    rentalRevenue,
    rentalRevenueForSelectedPeriod,
    rentalTuroAdjustments,
    rentalEarnings,
    rentalPlatformCosts,
    expenseAppliesToMonth,
    expenseAppliesToSelectedPeriod,
    expenseIncludedInPeriod,
    recurringMonthsThroughToday,
    expenseAmountForPeriod,
    rentalDistance,
    rentalDistanceForSelectedPeriod,
    rentalDaysForSelectedPeriod,
    totalVehicleKilometres,
    totalDepreciation,
    decliningBalanceValue,
    rentalDepreciation,
    rentalDepreciationForSelectedPeriod,
    vehicleDepreciationForSelectedPeriod,
    daysInMonth,
    rentalDaysInMonth,
    insuranceConfigured,
    insuranceCostForMonth,
    insuranceCostForSelectedPeriod,
    insuranceBreakdownForDateRange,
    insuranceBreakdownForMonth,
    insuranceGrossCostForMonth,
    insuranceFinancingCostForMonth,
    insuranceScheduledCashForMonth,
    renterCoveredInsuranceForMonth,
    insuranceGrossCostForSelectedPeriod,
    renterCoveredInsuranceForSelectedPeriod,
    insuranceFinancingCostForSelectedPeriod,
    insuranceScheduledCashForSelectedPeriod,
    loanConfigured,
    loanScheduleSummary,
    loanBreakdownForMonth,
    loanBreakdownThroughMonth,
    loanStateThroughMonth,
    totalLoanBalance,
    totalOriginalLoan,
    totalLoanPrincipalPaid,
    totalLoanRemainingPayments,
    automaticFinanceForMonth,
    automaticPrincipalForMonth,
    automaticInterestForMonth,
    automaticLoanBreakdownForMonth,
    automaticLoanBreakdownForSelectedPeriod,
    automaticLoanBreakdownThroughToday,
    insuranceCostThroughToday,
    vehicleCostSummary,
    isManualFinanceEntry,
    isManualPrincipalEntry,
    isManualInterestEntry,
    depreciationDescription,
    expensesFor,
    carExpenses,
    allocatedMonthly,
    visibleExpenses,
    monthRentals,
    completedMonthRentals,
    revenue,
    platformCosts,
    completedPlatformCosts,
    completedRevenue,
    automaticInsurance,
    insuranceFinancingCost,
    insuranceScheduledCash,
    automaticFinance,
    automaticPrincipal,
    automaticInterest,
    monthExpenses,
    cashExpenses,
    cashExpenseBreakdown,
    completedInsuranceReimbursementsReceived: completedInsuranceReimbursements,
    principal,
    monthKm,
    rentalDays,
    distanceTrackedRentals,
    distanceTrackedKilometres,
    distanceTrackedRevenue,
    distanceTrackedRentalDays,
    revenueTrackedRentals,
    revenueTrackedTotal,
    revenueTrackedDays,
    averageRentalRevenue,
    averageKilometres,
    averageRevenuePerRentalDay,
    averageDailyKilometres,
    averageBookingLength,
    otherRentalIncome,
    completedOtherRentalIncome,
    revenuePerKilometre,
    estimatedDep,
    operatingProfit,
    cashProfitBeforePrincipal,
    profit,
    cashFlow,
    vehiclePerformanceFor,
    chartData,
    depreciationCar,
    depreciationChartData,
    assignmentReviewRows,
    assignmentMileageReviewRows,
  };
}
