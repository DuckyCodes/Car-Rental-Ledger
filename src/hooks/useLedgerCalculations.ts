import { useMemo } from "react";
import { useDepreciationChartData } from "./useDepreciationChartData";
import { today, money, num, dateDiff, monthKey } from "../model";
import type { Car, Rental, Expense, Valuation } from "../model";

type Inputs = {
  cars: Car[];
  rentals: Rental[];
  expenses: Expense[];
  valuations: Valuation[];
  month: string;
  allTimeBasis: "full-month" | "through-today";
  search: string;
  carFilter: string;
  vehicleFilter: string;
  depreciationCarIdentification: number;
};

export function useLedgerCalculations({
  cars,
  rentals,
  expenses,
  valuations,
  month,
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
  const performanceRentals =
    vehicleFilter === "all"
      ? rentals
      : rentals.filter(
          (rental) => String(rental.vehicle_identification) === vehicleFilter,
        );
  const performanceExpenses =
    vehicleFilter === "all"
      ? expenses
      : expenses.filter(
          (expense) => String(expense.vehicle_identification) === vehicleFilter,
        );
  const allTimeEndMonth = today().slice(0, 7);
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
  const calculationPeriod =
    month === "all" && allTimeBasis === "through-today"
      ? "all-through-today"
      : month;
  const carName = (identification: number | null | undefined) =>
    cars.find((c) => c.identification === identification)?.name || "Unassigned";
  const rentalGrossRevenue = (r: Rental) => {
    const directBaseIncome =
      num(r.direct_total_income) > 0
        ? num(r.direct_total_income)
        : num(r.daily_rate) * dateDiff(r.start_date, r.end_date);
    const directIncome = directBaseIncome + num(r.extra_km_revenue);
    if (num(r.turo_gross_income) > 0) return num(r.turo_gross_income);
    const turoIncome = directIncome;
    const otherVehicleIncome = r.booking_source === "Turo" ? 0 : num(r.other_revenue);
    // A retained security deposit is income only to the extent it is not
    // being used to reimburse charging fees. Charging reimbursements are
    // pass-through amounts, so they must not inflate trip profitability.
    const depositReimbursements =
      num(r.on_trip_charging_fee) +
      num(r.post_trip_charging_fee) +
      (r.booking_source === "Turo" ? 0 : num(r.ticket_fee));
    const extraKmCharge =
      Math.max(
        0,
        rentalDistance(r) -
          num(r.included_km_per_day) * dateDiff(r.start_date, r.end_date),
      ) *
        num(r.extra_km_rate) +
      num(r.extra_km_revenue);
    const retainedDepositIncome = Math.max(
      0,
      num(r.deposit_collected) -
        num(r.deposit_returned) -
        depositReimbursements -
        extraKmCharge,
    );
    return (
      turoIncome +
      retainedDepositIncome +
      Math.max(
        0,
        num(r.end_km) -
          num(r.start_km) -
          num(r.included_km_per_day) * dateDiff(r.start_date, r.end_date),
      ) *
        num(r.extra_km_rate)
    );
  };
  const rentalTuroAdjustments = (r: Rental) =>
    num(r.turo_gross_income) > 0
      ? num(r.turo_fee) +
        num(r.turo_provincial_sales_tax) +
        num(r.turo_goods_services_tax) +
        num(r.on_trip_charging_fee) +
        num(r.post_trip_charging_fee)
      : 0;
  const rentalRevenue = (r: Rental) =>
    Math.max(0, rentalGrossRevenue(r) - rentalTuroAdjustments(r));
  const rentalEarnings = (r: Rental) => rentalRevenue(r);
  const rentalPlatformCosts = (_r: Rental) => 0;
  // A recurring expense applies once per month from its recorded start date
  // through the selected month/current date.
  const recurringExpenseStartDate = (expense: Expense) => expense.date;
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
        recurringExpenseStartDate(expense) <= monthKeyValue + "-31" &&
        (!purchaseMonth || purchaseMonth <= monthKeyValue))
    );
  };
  const financeExpenseAppliesToMonth = (
    expense: Expense,
    monthKeyValue: string,
  ) =>
    monthKey(expense.date) === monthKeyValue ||
    (Boolean(expense.recurring_monthly) &&
      expense.date <= monthKeyValue + "-31");
  const recurringMonthsThroughToday = (expense: Expense) => {
    const vehicle = cars.find(
      (c) => c.identification === expense.vehicle_identification,
    );
    const expenseStart =
      vehicle?.purchase_date && vehicle.purchase_date > expense.date
        ? vehicle.purchase_date
        : recurringExpenseStartDate(expense);
    const start = monthKey(expenseStart),
      end = today().slice(0, 7);
    if (start > end) return 0;
    return (
      (Number(end.slice(0, 4)) - Number(start.slice(0, 4))) * 12 +
      Number(end.slice(5, 7)) -
      Number(start.slice(5, 7)) +
      1
    );
  };
  const expenseAmountForPeriod = (expense: Expense, period: string) => {
    if (period === "all" && expense.recurring_monthly)
      return num(expense.amount) * recurringMonthsThroughToday(expense);
    if (period === "all-through-today" && expense.recurring_monthly) {
      const months = recurringMonthsThroughToday(expense);
      if (months === 0) return 0;
      return num(expense.amount) * (months - 1 + currentMonthFraction);
    }
    return num(expense.amount);
  };
  const expenseIncludedInPeriod = (expense: Expense, selectedMonth: string) =>
    selectedMonth !== "all" ||
    Boolean(expense.recurring_monthly) ||
    expense.date <= today();
  const rentalDistance = (r: Rental) =>
    num(r.manually_entered_total_kilometres) > 0
      ? num(r.manually_entered_total_kilometres)
      : Math.max(0, num(r.end_km) - num(r.start_km));
  // The vehicle odometer is already the vehicle's cumulative distance.
  // Adding rental km to it would count those trips twice.
  const totalVehicleKilometres = (c: Car) => num(c.odometer_km);
  const totalDepreciation = (c: Car) =>
    Math.max(0, num(c.purchase_price) - num(c.current_value));
  const decliningBalanceValue = (c: Car, days: number) => {
    const purchase = num(c.purchase_price),
      residual = Math.min(purchase, num(c.residual_value)),
      rate = Math.min(1, Math.max(0, num(c.annual_decline_rate)));
    return Math.max(
      residual,
      purchase * Math.pow(1 - rate, Math.max(0, days) / 365),
    );
  };
  const rentalDepreciation = (r: Rental) => {
    const c = cars.find((x) => x.identification === r.vehicle_identification);
    if (!c) return 0;
    if (c.depreciation_model !== "declining_balance")
      return rentalDistance(r) * num(c.depreciation_per_km);
    const purchaseDate = c.purchase_date || r.start_date;
    const ageDays = Math.max(
      0,
      Math.floor(
        (new Date(r.start_date + "T12:00:00").getTime() -
          new Date(purchaseDate + "T12:00:00").getTime()) /
          86400000,
      ),
    );
    const rentalDays = dateDiff(r.start_date, r.end_date);
    return Math.max(
      0,
      decliningBalanceValue(c, ageDays) -
        decliningBalanceValue(c, ageDays + rentalDays),
    );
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
    const [year, monthNumber] = monthKeyValue.split("-").map(Number);
    const monthStart = monthKeyValue + "-01";
    const nextMonthStart = new Date(year, monthNumber, 1)
      .toISOString()
      .slice(0, 10);
    if (r.end_date < monthStart || r.start_date >= nextMonthStart) return 0;
    const overlapStart = r.start_date > monthStart ? r.start_date : monthStart;
    const overlapEnd =
      r.end_date < nextMonthStart ? r.end_date : nextMonthStart;
    const days = Math.floor(
      (new Date(overlapEnd + "T12:00:00").getTime() -
        new Date(overlapStart + "T12:00:00").getTime()) /
        86400000,
    );
    return days > 0
      ? days
      : r.start_date === r.end_date &&
          r.start_date >= monthStart &&
          r.start_date < nextMonthStart
        ? 1
        : 0;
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
          num(c.commercial_insurance_daily) > 0),
    );
  };
  const insuranceCostForMonth = (c: Car, monthKeyValue: string) => {
    const personalMonthly = num(c.personal_insurance_monthly),
      personalDaily = personalMonthly / daysInMonth(monthKeyValue),
      commercialDaily = num(c.commercial_insurance_daily);
    const commercialRentalDays = rentals
      .filter(
        (r) =>
          r.vehicle_identification === c.identification &&
          Boolean(r.commercial_insurance_used),
      )
      .reduce((sum, r) => sum + rentalDaysInMonth(r, monthKeyValue), 0);
    return Math.max(
      0,
      personalMonthly +
        commercialRentalDays * (commercialDaily - personalDaily),
    );
  };
  const loanConfigured = (c: Car) =>
    num(c.loan_original_amount) > 0 &&
    num(c.loan_term_months) > 0 &&
    Boolean(c.loan_start_date);
  const loanScheduleSummary = (c: Car) => {
    const principal = Math.max(0, num(c.loan_original_amount));
    const term = Math.max(0, Math.floor(num(c.loan_term_months)));
    if (!principal || !term)
      return { monthlyPayment: 0, totalRepayment: 0, totalInterest: 0 };
    const monthlyRate = Math.max(0, num(c.loan_annual_interest_rate)) / 100 / 12;
    const calculatedPayment =
      monthlyRate === 0
        ? principal / term
        : (principal * monthlyRate) / (1 - Math.pow(1 + monthlyRate, -term));
    const lenderInterest = Math.max(0, num(c.loan_total_interest));
    const lenderTotalRepayment = principal + lenderInterest;
    const monthlyPayment =
      num(c.loan_monthly_payment) > 0
        ? num(c.loan_monthly_payment)
        : lenderInterest > 0
          ? lenderTotalRepayment / term
          : calculatedPayment;
    const totalRepayment = monthlyPayment * term;
    return {
      monthlyPayment,
      totalRepayment: lenderInterest > 0 ? principal + lenderInterest : totalRepayment,
      totalInterest: lenderInterest > 0 ? lenderInterest : Math.max(0, totalRepayment - principal),
    };
  };
  const loanBreakdownForMonth = (c: Car, monthKeyValue: string) => {
    if (!loanConfigured(c)) return { payment: 0, principal: 0, interest: 0 };
    const firstPaymentDate = new Date(`${c.loan_start_date}T12:00:00`);
    firstPaymentDate.setMonth(firstPaymentDate.getMonth() + 1);
    const firstPaymentMonth = monthKey(firstPaymentDate.toISOString());
    if (monthKeyValue < firstPaymentMonth)
      return { payment: 0, principal: 0, interest: 0 };
    const monthlyRate =
      Math.max(0, num(c.loan_annual_interest_rate)) / 100 / 12;
    const term = Math.max(1, Math.floor(num(c.loan_term_months)));
    const original = num(c.loan_original_amount);
    const calculatedPayment =
      monthlyRate === 0
        ? original / term
        : (original * monthlyRate) / (1 - Math.pow(1 + monthlyRate, -term));
    const payment = num(c.loan_monthly_payment) > 0 ? num(c.loan_monthly_payment) : calculatedPayment;
    let balance = original;
    const elapsed = Math.max(
      0,
      (Number(monthKeyValue.slice(0, 4)) - Number(firstPaymentMonth.slice(0, 4))) *
        12 +
        Number(monthKeyValue.slice(5, 7)) -
        Number(firstPaymentMonth.slice(5, 7)),
    );
    for (let index = 0; index < Math.min(elapsed, term); index++) {
      const interest = balance * monthlyRate;
      balance = Math.max(0, balance - (payment - interest));
    }
    if (elapsed >= term || balance <= 0)
      return { payment: 0, principal: 0, interest: 0 };
    const interest = balance * monthlyRate;
    const principal = Math.min(balance, Math.max(0, payment - interest));
    return { payment: principal + interest, principal, interest };
  };
  const loanBreakdownThroughMonth = (c: Car, endMonth: string) => {
    let total = { payment: 0, principal: 0, interest: 0 };
    if (!loanConfigured(c)) return total;
    const startMonth = monthKey(c.loan_start_date || "");
    for (let index = 0; index <= 1200; index++) {
      const year =
        Number(startMonth.slice(0, 4)) +
        Math.floor((Number(startMonth.slice(5, 7)) - 1 + index) / 12);
      const month = String(
        ((Number(startMonth.slice(5, 7)) - 1 + index) % 12) + 1,
      ).padStart(2, "0");
      const key = `${year}-${month}`;
      if (key > endMonth) break;
      const part = loanBreakdownForMonth(c, key);
      total = {
        payment: total.payment + part.payment,
        principal: total.principal + part.principal,
        interest: total.interest + part.interest,
      };
    }
    return total;
  };
  const loanBalance = (c: Car) => {
    const original = num(c.loan_original_amount);
    if (original <= 0) return 0;
    // If loan dates/term are missing, do not treat the loan as paid off.
    // Keep the full original principal visible until the schedule is configured.
    if (!loanConfigured(c)) return original;
    return Math.max(
      0,
      original - loanBreakdownThroughMonth(c, monthKey(today())).principal,
    );
  };
  const totalLoanBalance = performanceCars.reduce((sum, car) => sum + loanBalance(car), 0);
  const totalOriginalLoan = performanceCars.reduce((sum, car) => sum + Math.max(0, num(car.loan_original_amount)), 0);
  const totalLoanPrincipalPaid = Math.max(0, totalOriginalLoan - totalLoanBalance);
  const loanRemainingPayments = (c: Car) => {
    const original = num(c.loan_original_amount);
    if (original <= 0) return 0;
    if (!loanConfigured(c)) return original;
    const firstPaymentDate = new Date(`${c.loan_start_date}T12:00:00`);
    firstPaymentDate.setMonth(firstPaymentDate.getMonth() + 1);
    const firstPaymentMonth = monthKey(firstPaymentDate.toISOString());
    const currentMonth = monthKey(today());
    const term = Math.max(1, Math.floor(num(c.loan_term_months)));
    const paymentIndexThisMonth = Math.max(
      0,
      (Number(currentMonth.slice(0, 4)) - Number(firstPaymentMonth.slice(0, 4))) * 12 +
        Number(currentMonth.slice(5, 7)) - Number(firstPaymentMonth.slice(5, 7)),
    );
    const elapsed = currentMonth < firstPaymentMonth ? 0 : paymentIndexThisMonth + 1;
    let total = 0;
    for (let index = elapsed; index < term; index++) {
      const year = Number(firstPaymentMonth.slice(0, 4)) + Math.floor((Number(firstPaymentMonth.slice(5, 7)) - 1 + index) / 12);
      const month = String(((Number(firstPaymentMonth.slice(5, 7)) - 1 + index) % 12) + 1).padStart(2, "0");
      total += loanBreakdownForMonth(c, `${year}-${month}`).payment;
    }
    return total;
  };
  const totalLoanRemainingPayments = performanceCars.reduce((sum, car) => sum + loanRemainingPayments(car), 0);
  const isManualFinanceRecord = (expense: Expense) => {
    const c = cars.find(
      (vehicle) => vehicle.identification === expense.vehicle_identification,
    );
    const category = expense.category.toLowerCase();
    const isFinanceCategory =
      category.includes("finance") || category.includes("loan");
    return Boolean(
      c &&
        loanConfigured(c) &&
        expense.date >= String(c.loan_start_date) &&
        (isFinanceCategory ||
          expense.treatment === "loan_principal"),
    );
  };
  const isAdditionalFinanceEntry = (expense: Expense) =>
    expense.category.toLowerCase().includes("extra finance");
  const isManualPrincipalEntry = (expense: Expense) =>
    isManualFinanceRecord(expense) &&
    (expense.category.toLowerCase().includes("principal") ||
      expense.treatment === "loan_principal");
  const isManualInterestEntry = (expense: Expense) =>
    isManualFinanceRecord(expense) &&
    expense.category.toLowerCase().includes("interest");
  const hasManualFinanceForCarMonth = (c: Car, monthKeyValue: string) =>
    expenses.some(
      (expense) =>
        isManualFinanceRecord(expense) &&
        !isAdditionalFinanceEntry(expense) &&
        expense.vehicle_identification === c.identification &&
          financeExpenseAppliesToMonth(expense, monthKeyValue),
    );
  const automaticFinanceForMonth = (monthKeyValue: string) =>
    cars.reduce(
      (sum, c) =>
        sum +
        (hasManualFinanceForCarMonth(c, monthKeyValue)
          ? 0
          : loanBreakdownForMonth(c, monthKeyValue).payment),
      0,
    );
  const automaticPrincipalForMonth = (monthKeyValue: string) =>
    cars.reduce(
      (sum, c) =>
        sum +
        (hasManualFinanceForCarMonth(c, monthKeyValue)
          ? 0
          : loanBreakdownForMonth(c, monthKeyValue).principal),
      0,
    );
  const automaticInterestForMonth = (monthKeyValue: string) =>
    cars.reduce(
      (sum, c) =>
        sum +
        (hasManualFinanceForCarMonth(c, monthKeyValue)
          ? 0
          : loanBreakdownForMonth(c, monthKeyValue).interest),
      0,
    );
  const isManualFinanceEntry = isManualFinanceRecord;
  const automaticLoanBreakdownForMonth = (c: Car, monthKeyValue: string) =>
    hasManualFinanceForCarMonth(c, monthKeyValue)
      ? { payment: 0, principal: 0, interest: 0 }
      : loanBreakdownForMonth(c, monthKeyValue);
  const allTimeStartMonth =
    cars
      .map((c) => c.loan_start_date || c.purchase_date)
      .filter(Boolean)
      .map((date) => monthKey(date as string))
      .sort()[0] || allTimeEndMonth;
  const allTimeMonths = monthKeysBetween(allTimeStartMonth, allTimeEndMonth);
  const automaticInsuranceThroughToday = cars.reduce(
    (sum, c) =>
      sum +
        monthKeysBetween(
        monthKey(c.purchase_date || allTimeEndMonth + "-01"),
        allTimeEndMonth,
      ).reduce((total, key) => total + insuranceCostForMonth(c, key) * allTimeMonthFactor(key), 0),
    0,
  );
  const automaticFinanceThroughToday = allTimeMonths.reduce(
    (sum, key) => sum + automaticFinanceForMonth(key) * allTimeMonthFactor(key),
    0,
  );
  const automaticPrincipalThroughToday = allTimeMonths.reduce(
    (sum, key) => sum + automaticPrincipalForMonth(key) * allTimeMonthFactor(key),
    0,
  );
  const automaticInterestThroughToday = allTimeMonths.reduce(
    (sum, key) => sum + automaticInterestForMonth(key) * allTimeMonthFactor(key),
    0,
  );
  const automaticLoanBreakdownThroughToday = (c: Car) =>
    monthKeysBetween(
      monthKey(c.loan_start_date || allTimeEndMonth + "-01"),
      allTimeEndMonth,
    ).reduce(
      (total, key) => {
        const part = hasManualFinanceForCarMonth(c, key)
          ? { payment: 0, principal: 0, interest: 0 }
          : loanBreakdownForMonth(c, key);
        const factor = allTimeMonthFactor(key);
        return {
          payment: total.payment + part.payment * factor,
          principal: total.principal + part.principal * factor,
          interest: total.interest + part.interest * factor,
        };
      },
      { payment: 0, principal: 0, interest: 0 },
    );
  const insuranceCostThroughToday = (c: Car) =>
    monthKeysBetween(
      monthKey(c.purchase_date || allTimeEndMonth + "-01"),
      allTimeEndMonth,
    ).reduce((sum, key) => sum + insuranceCostForMonth(c, key) * allTimeMonthFactor(key), 0);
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
    const financeExpenses = expenses.filter(
      (expense) =>
        isVehicleFinanceExpense(c, expense) && expense.date <= today(),
    );
    const manualFinancePaid = financeExpenses.reduce(
      (sum, expense) => sum + expenseAmountForPeriod(expense, "all"),
      0,
    );
    const manualPrincipalPaid = financeExpenses
      .filter((expense) => isManualPrincipalEntry(expense))
      .reduce((sum, expense) => sum + expenseAmountForPeriod(expense, "all"), 0);
    const manualInterestPaid = financeExpenses
      .filter((expense) => isManualInterestEntry(expense))
      .reduce((sum, expense) => sum + expenseAmountForPeriod(expense, "all"), 0);
    const automaticLoan = automaticLoanBreakdownThroughToday(c);
    const financePaid = automaticLoan.payment + manualFinancePaid;
    const principalPaid = automaticLoan.principal + manualPrincipalPaid;
    const interestPaid = automaticLoan.interest + manualInterestPaid;
    const originalLoan = Math.max(0, num(c.loan_original_amount));
    const initialCash =
      originalLoan > 0
        ? Math.max(0, num(c.purchase_price) - originalLoan)
        : Math.max(0, num(c.purchase_price));
    const loanBalance =
      originalLoan > 0
        ? Math.max(0, originalLoan - principalPaid)
        : 0;
    const otherExpenses = expenses
      .filter(
        (expense) =>
          expense.vehicle_identification === c.identification &&
          expense.date <= today() &&
          !isVehicleFinanceExpense(c, expense) &&
          !(expense.category.startsWith("Insurance") && insuranceConfigured(c.identification)),
      )
      .reduce((sum, expense) => sum + expenseAmountForPeriod(expense, "all"), 0);
    const insurance = insuranceConfigured(c.identification)
      ? insuranceCostThroughToday(c)
      : 0;
    const cashPaidTowardVehicle = initialCash + financePaid;
    const totalCashOutlay = cashPaidTowardVehicle + otherExpenses + insurance;
    const equity = num(marketValueOverride ?? c.current_value) - loanBalance;
    return {
      initialCash,
      financePaid,
      principalPaid,
      interestPaid,
      loanBalance,
      equity,
      otherExpenses: otherExpenses + insurance,
      cashPaidTowardVehicle,
      totalCashOutlay,
      netCost: totalCashOutlay - equity,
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
            (month === "all" || expenseAppliesToMonth(e, month)) &&
            (carFilter === "all" ||
              String(e.vehicle_identification || "") === carFilter) &&
            `${e.description} ${e.category} ${carName(e.vehicle_identification)}`
              .toLowerCase()
              .includes(search.toLowerCase()),
        )
        .sort((first, second) => second.date.localeCompare(first.date)),
    [performanceExpenses, month, carFilter, search, cars],
  );
  const monthRentals = performanceRentals.filter(
    (r) =>
      month === "all" ||
      (r.start_date <= month + "-31" && r.end_date >= month + "-01"),
  );
  const completedMonthRentals = monthRentals.filter(
    (r) => r.end_date <= today(),
  );
  const revenue = monthRentals.reduce((s, r) => s + rentalRevenue(r), 0);
  const platformCosts = monthRentals.reduce(
    (s, r) => s + rentalPlatformCosts(r),
    0,
  );
  const completedPlatformCosts = completedMonthRentals.reduce(
    (s, r) => s + rentalPlatformCosts(r),
    0,
  );
  const completedRevenue = completedMonthRentals.reduce(
    (s, r) => s + rentalRevenue(r),
    0,
  );
  const automaticInsurance =
    month === "all"
      ? performanceCars.reduce(
          (sum, car) => sum + insuranceCostThroughToday(car),
          0,
        )
      : performanceCars.reduce(
          (sum, car) => sum + insuranceCostForMonth(car, month),
          0,
        );
  const selectedAutomaticLoan = performanceCars.reduce(
    (total, car) => {
      const part =
        month === "all"
          ? automaticLoanBreakdownThroughToday(car)
          : automaticLoanBreakdownForMonth(car, month);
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
  const manualFinancePrincipal = performanceExpenses
    .filter(
      (e) =>
        isManualPrincipalEntry(e) &&
        expenseIncludedInPeriod(e, month) &&
        (month === "all" || financeExpenseAppliesToMonth(e, month)),
    )
    .reduce((s, e) => s + expenseAmountForPeriod(e, calculationPeriod), 0);
  const manualFinanceInterest = performanceExpenses
    .filter(
      (e) =>
        isManualInterestEntry(e) &&
        expenseIncludedInPeriod(e, month) &&
        (month === "all" || financeExpenseAppliesToMonth(e, month)),
    )
    .reduce((s, e) => s + expenseAmountForPeriod(e, calculationPeriod), 0);
  const monthExpenses = performanceExpenses
    .filter(
      (e) =>
        expenseIncludedInPeriod(e, month) &&
        (month === "all" || expenseAppliesToMonth(e, month)) &&
        e.treatment !== "loan_principal" &&
        !isManualFinanceEntry(e) &&
        !(
          e.category.startsWith("Insurance") &&
          insuranceConfigured(e.vehicle_identification)
        ),
    )
    .reduce(
      (s, e) => s + expenseAmountForPeriod(e, calculationPeriod),
      automaticInsurance +
        platformCosts +
        automaticInterest +
        manualFinanceInterest,
    );
  const otherCashExpenses = performanceExpenses
    .filter(
      (e) =>
        expenseIncludedInPeriod(e, month) &&
        (month === "all" || expenseAppliesToMonth(e, month)) &&
        !isManualFinanceEntry(e) &&
        !(
          e.category.startsWith("Insurance") &&
          insuranceConfigured(e.vehicle_identification)
        ),
    )
    .reduce((s, e) => s + expenseAmountForPeriod(e, calculationPeriod), 0);
  const otherCashExpenseItems = performanceExpenses
    .filter(
      (e) =>
        expenseIncludedInPeriod(e, month) &&
        (month === "all" || expenseAppliesToMonth(e, month)) &&
        !isManualFinanceEntry(e) &&
        !(
          e.category.startsWith("Insurance") &&
          insuranceConfigured(e.vehicle_identification)
        ),
    )
    .reduce((items, expense) => {
      const label = expense.description.trim() || expense.category;
      const amount = expenseAmountForPeriod(expense, calculationPeriod);
      const existing = items.find((item) => item.label === label);
      if (existing) existing.value += amount;
      else items.push({ label, value: amount });
      return items;
    }, [] as { label: string; value: number }[]);
  const manualFinance = performanceExpenses
    .filter(
      (e) =>
        isManualFinanceEntry(e) &&
        expenseIncludedInPeriod(e, month) &&
        (month === "all" || financeExpenseAppliesToMonth(e, month)),
    )
    .reduce((s, e) => s + expenseAmountForPeriod(e, calculationPeriod), 0);
  const cashExpenses =
    automaticInsurance +
    automaticFinance +
    manualFinance +
    platformCosts +
    otherCashExpenses;
  const cashExpenseBreakdown = {
    insurance: automaticInsurance,
    finance: automaticFinance + manualFinance,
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
        (month === "all" || expenseAppliesToMonth(e, month)) &&
        e.treatment === "loan_principal" &&
        !isManualFinanceEntry(e),
    )
    .reduce(
      (s, e) => s + expenseAmountForPeriod(e, calculationPeriod),
      automaticPrincipal + manualFinancePrincipal,
    );
  const monthKm = monthRentals.reduce((s, r) => s + rentalDistance(r), 0);
  const rentalDays = monthRentals.reduce(
    (s, r) =>
      s +
      (month === "all"
        ? dateDiff(r.start_date, r.end_date)
        : rentalDaysInMonth(r, month)),
    0,
  );
  const distanceTrackedRentals = monthRentals.filter(
    (r) => rentalDistance(r) > 0,
  );
  const distanceTrackedKilometres = distanceTrackedRentals.reduce(
    (s, r) => s + rentalDistance(r),
    0,
  );
  const distanceTrackedRevenue = distanceTrackedRentals.reduce(
    (s, r) => s + rentalRevenue(r),
    0,
  );
  const distanceTrackedRentalDays = distanceTrackedRentals.reduce(
    (s, r) => s + dateDiff(r.start_date, r.end_date),
    0,
  );
  const revenueTrackedRentals = monthRentals.filter(
    (r) => rentalRevenue(r) > 0,
  );
  const revenueTrackedTotal = revenueTrackedRentals.reduce(
    (s, r) => s + rentalRevenue(r),
    0,
  );
  const revenueTrackedDays = revenueTrackedRentals.reduce(
    (s, r) => s + dateDiff(r.start_date, r.end_date),
    0,
  );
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
  const revenuePerKilometre = distanceTrackedKilometres
    ? distanceTrackedRevenue / distanceTrackedKilometres
    : 0;
  const estimatedDep = monthRentals.reduce(
    (s, r) => s + rentalDepreciation(r),
    0,
  );
  const operatingProfit = revenue - monthExpenses;
  const cashProfitBeforePrincipal =
    completedRevenue - (cashExpenses - principal);
  const profit = operatingProfit - estimatedDep;
  // Cash flow is a booking forecast for the selected period: include active
  // and future bookings alongside the cash expenses allocated to that period.
  const cashFlow = revenue - cashExpenses;
  const performancePeriodStart =
    month === "all"
      ? monthRentals.map((r) => r.start_date).sort()[0] || today()
      : `${month}-01`;
  const performancePeriodEnd =
    month === "all"
      ? today()
      : new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)
          .toISOString()
          .slice(0, 10);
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
        (month === "all" || expenseAppliesToMonth(expense, month)),
    );
    const loan =
      month === "all"
        ? automaticLoanBreakdownThroughToday(car)
        : automaticLoanBreakdownForMonth(car, month);
    const insurance =
      month === "all"
        ? insuranceCostThroughToday(car)
        : insuranceCostForMonth(car, month);
    const manualPrincipal = carExpenses
      .filter(isManualPrincipalEntry)
      .reduce(
        (sum, expense) =>
          sum + expenseAmountForPeriod(expense, calculationPeriod),
        0,
      );
    const manualInterest = carExpenses
      .filter(isManualInterestEntry)
      .reduce(
        (sum, expense) =>
          sum + expenseAmountForPeriod(expense, calculationPeriod),
        0,
      );
    const isOperatingExpense = (expense: Expense) =>
      expense.treatment !== "loan_principal" &&
      !isManualFinanceEntry(expense) &&
      !(
        expense.category.startsWith("Insurance") &&
        insuranceConfigured(expense.vehicle_identification)
      );
    const otherOperatingCosts = carExpenses
      .filter(isOperatingExpense)
      .reduce(
        (sum, expense) =>
          sum + expenseAmountForPeriod(expense, calculationPeriod),
        0,
      );
    const revenue = carRentals.reduce(
      (sum, rental) => sum + rentalRevenue(rental),
      0,
    );
    const completedRentals = carRentals.filter(
      (rental) => rental.end_date <= today(),
    );
    const completedRevenue = completedRentals.reduce(
      (sum, rental) => sum + rentalRevenue(rental),
      0,
    );
    const operatingCosts =
      loan.interest +
      manualInterest +
      otherOperatingCosts +
      insurance +
      carRentals.reduce(
        (sum, rental) => sum + rentalPlatformCosts(rental),
        0,
      );
    const principal = carExpenses
      .filter(
        (expense) =>
          expense.treatment === "loan_principal" &&
          !isManualFinanceEntry(expense),
      )
      .reduce(
        (sum, expense) =>
          sum + expenseAmountForPeriod(expense, calculationPeriod),
        loan.principal + manualPrincipal,
      );
    const rentalDays = carRentals.reduce(
      (sum, rental) =>
        sum +
        (month === "all"
          ? dateDiff(rental.start_date, rental.end_date)
          : rentalDaysInMonth(rental, month)),
      0,
    );
    const rentalKm = carRentals.reduce(
      (sum, rental) => sum + rentalDistance(rental),
      0,
    );
    const completedRentalDays = completedRentals.reduce(
      (sum, rental) =>
        sum +
        (month === "all"
          ? dateDiff(rental.start_date, rental.end_date)
          : rentalDaysInMonth(rental, month)),
      0,
    );
    const distanceTrackedRentals = carRentals.filter(
      (rental) => rentalDistance(rental) > 0,
    );
    const distanceTrackedKilometres = distanceTrackedRentals.reduce(
      (sum, rental) => sum + rentalDistance(rental),
      0,
    );
    const distanceTrackedRentalDays = distanceTrackedRentals.reduce(
      (sum, rental) => sum + dateDiff(rental.start_date, rental.end_date),
      0,
    );
    const revenueTrackedRentals = carRentals.filter(
      (rental) => rentalRevenue(rental) > 0,
    );
    const revenueTrackedTotal = revenueTrackedRentals.reduce(
      (sum, rental) => sum + rentalRevenue(rental),
      0,
    );
    const revenueTrackedDays = revenueTrackedRentals.reduce(
      (sum, rental) => sum + dateDiff(rental.start_date, rental.end_date),
      0,
    );
    const distanceTrackedRevenue = distanceTrackedRentals.reduce(
      (sum, rental) => sum + rentalRevenue(rental),
      0,
    );
    const depreciation = carRentals.reduce(
      (sum, rental) => sum + rentalDepreciation(rental),
      0,
    );
    const completedDepreciation = completedRentals.reduce(
      (sum, rental) => sum + rentalDepreciation(rental),
      0,
    );
    const operatingProfit = revenue - operatingCosts;
    const completedOperatingProfit = completedRevenue - operatingCosts;
    const cashExpenses = operatingCosts + principal;
    const completedCashFlow = completedRevenue - cashExpenses;
    const estimatedProfit = operatingProfit - depreciation;
    const currentLoanBalance = loanBalance(car);
    return {
      car,
      bookings: carRentals.length,
      revenue,
      completedRevenue,
      operatingCosts,
      operatingProfit,
      operatingMargin: revenue > 0 ? (operatingProfit / revenue) * 100 : 0,
      completedOperatingProfit,
      completedOperatingMargin:
        completedRevenue > 0
          ? (completedOperatingProfit / completedRevenue) * 100
          : 0,
      cashExpenses,
      principal,
      principalPaid: Math.max(
        0,
        Math.max(0, num(car.loan_original_amount)) - currentLoanBalance,
      ),
      loanBalance: currentLoanBalance,
      remainingLoanPayments: loanRemainingPayments(car),
      cashFlow: revenue - cashExpenses,
      cashFlowMargin:
        revenue > 0 ? ((revenue - cashExpenses) / revenue) * 100 : 0,
      completedCashFlow,
      completedCashFlowMargin:
        completedRevenue > 0 ? (completedCashFlow / completedRevenue) * 100 : 0,
      rentalKm,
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
      completedNetIncome: completedOperatingProfit - completedDepreciation,
      estimatedProfit,
      profitMargin: revenue > 0 ? (estimatedProfit / revenue) * 100 : 0,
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
    const start =
      month === "all"
        ? allDates[0] || today()
        : month + "-01";
    const end =
      month === "all"
        ? today()
        : new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)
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
    return dates.map((date) => {
      const key = monthKey(date);
      const days = daysInMonth(key);
      const rs = performanceRentals.filter(
        (r) => r.end_date === date && r.end_date <= today(),
      );
      const inc = rs.reduce((s, r) => s + rentalRevenue(r), 0);
      const recordedCosts = performanceExpenses
        .filter(
          (e) =>
            expenseAppliesToMonth(e, key) &&
            !isManualFinanceEntry(e) &&
            (e.recurring_monthly || e.date === date),
        )
        .reduce(
          (s, e) =>
            s +
            (e.recurring_monthly
              ? num(e.amount) / days
              : num(e.amount)),
          0,
        );
      const automaticCosts =
        (performanceCars.reduce((s, c) => s + insuranceCostForMonth(c, key), 0) +
          performanceCars.reduce(
            (s, c) => s + automaticLoanBreakdownForMonth(c, key).interest,
            0,
          )) /
        days;
      const cost =
        recordedCosts +
        automaticCosts +
        rs.reduce(
          (s, r) => s + rentalDepreciation(r) + rentalPlatformCosts(r),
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
  }, [performanceRentals, performanceExpenses, performanceCars, month]);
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
    rentalTuroAdjustments,
    rentalEarnings,
    rentalPlatformCosts,
    expenseAppliesToMonth,
    recurringMonthsThroughToday,
    expenseAmountForPeriod,
    rentalDistance,
    totalVehicleKilometres,
    totalDepreciation,
    decliningBalanceValue,
    rentalDepreciation,
    daysInMonth,
    rentalDaysInMonth,
    insuranceConfigured,
    insuranceCostForMonth,
    loanConfigured,
    loanScheduleSummary,
    loanBreakdownForMonth,
    loanBreakdownThroughMonth,
    totalLoanBalance,
    totalOriginalLoan,
    totalLoanPrincipalPaid,
    totalLoanRemainingPayments,
    automaticFinanceForMonth,
    automaticPrincipalForMonth,
    automaticInterestForMonth,
    automaticLoanBreakdownForMonth,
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
    automaticFinance,
    automaticPrincipal,
    automaticInterest,
    monthExpenses,
    cashExpenses,
    cashExpenseBreakdown,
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
  };
}
