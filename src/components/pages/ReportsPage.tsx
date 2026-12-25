import { Metric, Empty } from "../Ui";
import { VehicleReportTable } from "../reports/VehicleReportTable";
import { VehiclePerformanceTable } from "../reports/VehiclePerformanceTable";
import { VehicleProfitabilityBreakdown } from "../reports/VehicleProfitabilityBreakdown";
import {
  Activity,
  ArrowDownToLine,
  ArrowUpRight,
  CarFront,
  ChartNoAxesCombined,
  CircleDollarSign,
  FileText,
  Gauge,
  Plus,
  Receipt,
  Settings2,
  Trash2,
  Upload,
  Wallet,
  Wrench,
} from "lucide-react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { money, monthKey, monthsBetween } from "../../model";
import type { Car, Rental, Expense, Valuation } from "../../model";
import { cashFlowMetricDetails } from "../financialMetricDefinitions";
import { vehicleProfitabilityAlerts } from "../../reportAlerts";
import { completedRentalDaysInPeriod, monthRangeBounds, monthKeysInclusive } from "../../reportPeriodRange";
import { VehicleEquityTable } from "../reports/VehicleEquityTable";
import { VehicleFinancingSummaryTable } from "../reports/VehicleFinancingSummaryTable";
import { ActualChannelComparison } from "../reports/ActualChannelComparison";
import { allocateVehicleCostsToChannelRentals, channelFinancialsForSelectedMonths } from "../../channelReportAllocation";
import { isEligibleCompletedChannelRental, summarizeRentalLinkedCashByChannel } from "../../channelProfitability";
import { calculateDashboardFinancials } from "../../dashboardFinancials";
import { FleetMonthlyTargetSummary } from "./dashboard/BusinessPlanningPanel";

type PageContext = {
  cars: Car[];
  rentals: Rental[];
  expenses: Expense[];
  valuations: Valuation[];
  monthRentals: Rental[];
  visibleExpenses: Expense[];
  expensesFor: (identification: number) => Expense[];
  [key: string]: any;
};

export function ReportsPage({ context }: { context: PageContext }) {
  const {
    month,
    reportMonthRange,
    setReportMonthRange,
    allTimeBasis,
    vehicleFilter,
    setVehicleFilter,
    setAllTimeBasis,
    monthRentals,
    dashboardCashData,
    chartData,
    setCalculationDetails,
    setMonth,
    cars,
    rentals,
    expenses,
    valuations,
    setTab,
    openNew,
    openEdit,
    remove,
    carName,
    depreciationCar,
    depreciationChartData,
    setDepreciationCarIdentification,
    rentalRevenueForSelectedPeriod,
    rentalGrossRevenue,
    rentalRevenue,
    rentalDepreciationForSelectedPeriod,
    vehicleDepreciationForSelectedPeriod,
    rentalDistance,
    rentalDistanceForSelectedPeriod,
    rentalTuroAdjustments,
    rentalPlatformCosts,
    search,
    setSearch,
    carFilter,
    setCarFilter,
    visibleExpenses,
    exportCsv,
    backup,
    restore,
    editing,
    setEditing,
    setModal,
    save,
    refresh,
    revenue,
    otherRentalIncome = 0,
    completedOtherRentalIncome = 0,
    completedRevenue,
    monthExpenses,
    cashExpenses,
    cashExpenseBreakdown,
    completedInsuranceReimbursementsReceived,
    averageRentalRevenue,
    averageKilometres,
    averageDailyKilometres,
    operatingProfit,
    cashProfitBeforePrincipal,
    profit,
    cashFlow,
    principal,
    totalLoanBalance,
    totalOriginalLoan,
    totalLoanPrincipalPaid,
    totalLoanRemainingPayments,
    monthKm,
    estimatedDep,
    averageRevenuePerRentalDay,
    averageBookingLength,
    revenuePerKilometre,
    rentalDays,
    automaticLoanBreakdownForSelectedPeriod,
    expenseAppliesToSelectedPeriod,
    expenseIncludedInPeriod,
    expenseAmountForPeriod,
    isManualFinanceEntry,
    insuranceCostForSelectedPeriod,
    totalVehicleKilometres,
    loanStateThroughMonth,
    depreciationDescription,
    performanceCars,
    vehiclePerformanceFor,
    assignmentMileageReviewRows,
  } = context;
  const showCalculation = (details: {
    title: string;
    definition: string;
    formula: string;
    items: { label: string; value: string }[];
  }) => setCalculationDetails(details);

  const bookingCount = monthRentals.length;
  const selectedRentalVehicleKeys = new Set(monthRentals.map((rental: Rental & { __base_rental?: Rental }) => `${rental.__base_rental?.identification ?? rental.identification}|${rental.vehicle_identification}`));
  const selectedMileageReviewRows = (assignmentMileageReviewRows || []).filter((row: any) => selectedRentalVehicleKeys.has(`${row.rental_identification}|${row.vehicle_identification}`));
  const isCustomMonthRange = Boolean(reportMonthRange && monthKeysInclusive(reportMonthRange).length);
  const calculationPeriod = isCustomMonthRange
    ? "custom-range"
    : month === "all" && allTimeBasis === "through-today"
      ? "all-through-today"
      : month;
  const distanceBookingCount = monthRentals.filter(
    (r) => rentalDistance(r) > 0,
  ).length;
  const revenueBookingCount = monthRentals.filter(
    (r) => rentalRevenueForSelectedPeriod(r) > 0,
  ).length;
  const operatingMargin = revenue + otherRentalIncome > 0 ? (operatingProfit / (revenue + otherRentalIncome)) * 100 : 0;
  const cashFlowMargin = revenue > 0 ? (cashFlow / revenue) * 100 : 0;
  const completedOperatingProfit = completedRevenue + completedOtherRentalIncome - monthExpenses;
  const completedOperatingMargin = completedRevenue + completedOtherRentalIncome > 0 ? (completedOperatingProfit / (completedRevenue + completedOtherRentalIncome)) * 100 : 0;
  const completedDepreciation = monthRentals.filter((r) => r.end_date <= new Date().toISOString().slice(0, 10)).reduce((sum, rental) => sum + rentalDepreciationForSelectedPeriod(rental), 0);
  const completedNetIncome = completedOperatingProfit - completedDepreciation;
  const completedCashFlow =
    completedRevenue + completedInsuranceReimbursementsReceived - cashExpenses;
  const completedCashFlowMargin = completedRevenue > 0 ? (completedCashFlow / completedRevenue) * 100 : 0;
  const principalPaid = totalLoanPrincipalPaid;
  const cashFlowDetails = cashFlowMetricDetails({ revenue, cashExpenses, cashFlow, principal, insuranceReimbursements: cashExpenseBreakdown.insuranceReimbursements });
  const customBounds = isCustomMonthRange ? monthRangeBounds(reportMonthRange!) : null;
  const periodStart = customBounds?.startDate || (month === "all" ? monthRentals.map((r) => r.start_date).sort()[0] || new Date().toISOString().slice(0, 10) : `${month}-01`);
  const periodEnd = customBounds?.endDate || (month === "all" ? new Date().toISOString().slice(0, 10) : new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0).toISOString().slice(0, 10));
  const completedRentalDays = monthRentals.reduce(
    (total, rental) => total + completedRentalDaysInPeriod(
      rental.start_date,
      rental.end_date,
      periodStart,
      periodEnd,
      new Date().toISOString().slice(0, 10),
    ),
    0,
  );
  const periodDays = Math.max(1, Math.floor((new Date(`${periodEnd}T12:00:00`).getTime() - new Date(`${periodStart}T12:00:00`).getTime()) / 86400000) + 1);
  const cashTransactionFrom = customBounds?.startDate ?? (month === "all" ? null : `${month}-01`);
  const cashTransactionTo = customBounds?.endDate ?? periodEnd;
  const rentalCashByChannel = summarizeRentalLinkedCashByChannel(
    Array.isArray(dashboardCashData?.transactions) ? dashboardCashData.transactions : [],
    rentals,
    cashTransactionFrom,
    cashTransactionTo,
  );
  const availableVehicleDaysForPeriod = (period: string, allThroughToday = false) => calculateDashboardFinancials({
    cars: performanceCars,
    rentals,
    expenses,
    transactions: Array.isArray(dashboardCashData?.transactions) ? dashboardCashData.transactions : [],
    recognizedRentalRevenue: dashboardCashData?.recognizedRentalRevenue || [],
    switchPriceTerms: dashboardCashData?.switchPriceTerms || [],
    otherCashFlows: dashboardCashData?.otherCashFlows || [],
    availabilityBlocks: context.availabilityBlocks || [],
    cancelledRentalIds: dashboardCashData?.cancelledRentalIds || [],
    period,
    today: context.today(),
    allThroughToday,
    vehicleId: "all",
    rentalValue: rentalRevenue,
  }).availableVehicleDays;
  const channelAvailableVehicleDays = isCustomMonthRange
    ? monthKeysInclusive(reportMonthRange!).reduce((sum, key) => sum + availableVehicleDaysForPeriod(key, true), 0)
    : availableVehicleDaysForPeriod(month, true);
  const bookedDaysPercentage = performanceCars.length ? (rentalDays / (periodDays * performanceCars.length)) * 100 : 0;
  const availableMonths = Array.from(
    new Set([
      ...expenses.map((expense) => monthKey(expense.date)),
      ...rentals.flatMap((rental) => monthsBetween(rental.start_date, rental.end_date)),
    ]),
  ).sort().reverse();
  const profitabilityAlerts = vehicleProfitabilityAlerts(performanceCars.map(vehiclePerformanceFor));
  const cancelledChannelRentalIds = new Set<number>((dashboardCashData?.cancelledRentalIds || []).map(Number));
  const channelSourceRows = monthRentals.filter((segment: any) => isEligibleCompletedChannelRental(segment, context.today(), cancelledChannelRentalIds)).map((segment: any) => {
    const base = segment.__base_rental || segment;
    const isTuro = String(base.booking_source).toLowerCase() === "turo" && Number(base.turo_gross_income) > 0;
    const selectedTuroFinancials = isTuro
      ? channelFinancialsForSelectedMonths(
          Math.round(rentalGrossRevenue(segment) * 100),
          Math.round(rentalRevenue(segment) * 100),
          segment.start_date,
          segment.end_date,
          month === "all" ? null : isCustomMonthRange ? monthKeysInclusive(reportMonthRange!) : [month],
        )
      : null;
    const rentalDays = context.rentalDaysForSelectedPeriod(segment);
    const netRevenueCents = selectedTuroFinancials?.netRevenueCents ?? Math.round(rentalRevenueForSelectedPeriod(segment) * 100);
    const grossRevenueCents = selectedTuroFinancials?.grossRevenueCents ?? netRevenueCents;
    const feesCents = selectedTuroFinancials?.recordedChannelFeesCents ?? 0;
    return { segment, base, vehicleId: Number(segment.vehicle_identification), channel: String(base.booking_source), rentalDays,
      grossRevenueCents, netRevenueCents, feesCents, depreciationCents: Math.round(rentalDepreciationForSelectedPeriod(segment) * 100), mileageKm: rentalDistanceForSelectedPeriod(segment) };
  });
  const channelCostRows = performanceCars.map((vehicle: Car) => {
    const performance = vehiclePerformanceFor(vehicle);
    const insurance = Number(context.insuranceCostForSelectedPeriod(vehicle) || 0);
    return { vehicleId: vehicle.identification, operatingCostsCents: Math.round((Number(performance.operatingCosts || 0) - insurance) * 100), insuranceCostsCents: Math.round(insurance * 100) };
  });
  const channelRentalRows = channelSourceRows.map((row) => ({ vehicleId: row.vehicleId, channel: row.channel,
    rentalDays: row.rentalDays, depreciationCents: row.depreciationCents }));
  const channelAllocations = allocateVehicleCostsToChannelRentals(channelRentalRows, channelCostRows);
  const actualChannelBookings = channelSourceRows.map((row, index) => {
    const allocated = channelAllocations.get(channelRentalRows[index]);
    return { bookingSource: row.channel, grossRevenueCents: row.grossRevenueCents,
      netRevenueAfterRecordedChannelFeesCents: row.netRevenueCents, recordedChannelFeesCents: row.feesCents,
      rentalDays: row.rentalDays, mileageKm: row.mileageKm,
      operatingCostsCents: allocated?.operatingCostsCents ?? null, insuranceCostsCents: allocated?.insuranceCostsCents ?? null,
      depreciationCents: allocated?.depreciationCents ?? null, cashFlowCents: null };
  });
  return (
    <>
      <div className="hint-box accounting-warning">This report is an operational estimate based on bookings, configured recurring expenses, and vehicle schedules. It is not the posted accounting Profit and Loss or Cash Flow Statement; use the Accounting tab for those statements.</div>
      <div className="toolbar">
        <div>
          <h2>Profitability & cash flow</h2>
          <p>
            Review the difference between money leaving your account and costs
            used to estimate profit.
          </p>
        </div>
        <div className="period-controls">
          <button className="secondary" onClick={() => setTab("Hypotheticals")}>Open Scenario Planner</button>
          <select aria-label="Performance vehicle" value={vehicleFilter} onChange={(event) => setVehicleFilter(event.target.value)}>
            <option value="all">All vehicles</option>
            {cars.map((car) => <option key={car.identification} value={car.identification}>{car.name || `${car.make_model} ${car.year || ""}`.trim()}</option>)}
          </select>
          <select aria-label="Report period" value={isCustomMonthRange ? "custom-range" : month} onChange={(e) => {
            const value = e.target.value;
            if (value === "custom-range") {
              const defaultMonth = month === "all" ? new Date().toISOString().slice(0, 7) : month;
              setReportMonthRange({ startMonth: defaultMonth, endMonth: defaultMonth });
            } else {
              setReportMonthRange(null);
              setMonth(value);
            }
          }}>
            <option value="all">All time</option>
            {availableMonths.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            <option value="custom-range">Custom month range</option>
          </select>
          {isCustomMonthRange && <>
            <label className="report-range-control">From month<input aria-label="Report start month" type="month" value={reportMonthRange!.startMonth} onChange={(event) => {
              const value = event.target.value;
              if (!/^\d{4}-\d{2}$/.test(value)) return;
              setReportMonthRange({ startMonth: value, endMonth: reportMonthRange!.endMonth < value ? value : reportMonthRange!.endMonth });
            }} /></label>
            <label className="report-range-control">Through month<input aria-label="Report end month" type="month" value={reportMonthRange!.endMonth} onChange={(event) => {
              const value = event.target.value;
              if (!/^\d{4}-\d{2}$/.test(value)) return;
              setReportMonthRange({ startMonth: reportMonthRange!.startMonth > value ? value : reportMonthRange!.startMonth, endMonth: value });
            }} /></label>
            <span className="report-range-help">Whole calendar months only; partial months aren’t included.</span>
          </>}
          {!isCustomMonthRange && month === "all" && (
            <select
              aria-label="All-time expense period"
              value={allTimeBasis}
              onChange={(event) =>
                setAllTimeBasis(
                  event.target.value as "full-month" | "through-today",
                )
              }
            >
              <option value="full-month">Include full current month</option>
              <option value="through-today">Through today (prorated)</option>
            </select>
          )}
        </div>
      </div>
      <FleetMonthlyTargetSummary context={context} />
      <div className="metrics">
        <div className="metric-section-heading">
          <strong>Revenue and profitability</strong>
          <span>Income and operating results for the selected period</span>
        </div>
        <Metric
          label="Rental revenue"
          value={money(revenue)}
          hint="Bookings overlapping selected period"
          icon={<CircleDollarSign />}
          tone="green"
          onInfo={() =>
            showCalculation({
              title: "Rental revenue",
              definition:
                "Rental revenue is allocated across the booking days that fall in the selected month, so a booking spanning months is not counted in full in every month.",
              formula: "Rental revenue × selected-month rental days ÷ total booking days",
              items: [
                { label: "Bookings included", value: `${bookingCount}` },
                { label: "Rental revenue", value: money(revenue) },
              ],
            })
          }
        />
        {otherRentalIncome !== 0 && <Metric
          label="Other posted income"
          value={money(otherRentalIncome)}
          hint="Explicit retained deposits by posting date; original deposit cash is not counted again"
          icon={<CircleDollarSign />}
          tone="green"
          onInfo={() => showCalculation({
            title: "Other posted income",
            definition: "Explicit posted deposit-retained transactions recognized by transaction date. The original deposit receipt remains the cash event, so this amount is not added again to cash flow.",
            formula: "Sum of posted deposit-retained transactions in the selected period and vehicle scope",
            items: [
              { label: "Other posted income", value: money(otherRentalIncome) },
              { label: "Added to cash flow", value: money(0) },
            ],
          })}
        />}
        <Metric
          label="Completed rental income"
          value={money(completedRevenue)}
          hint={`${completedOperatingMargin.toFixed(1)}% operating margin · ${completedCashFlowMargin.toFixed(1)}% cash-flow margin`}
          icon={<CircleDollarSign />}
          tone="green"
          onInfo={() =>
            showCalculation({
              title: "Completed rental income",
              definition:
                "Revenue from selected bookings whose end date is today or earlier. This is the completed income used for cash-flow reporting.",
              formula: "Selected-period booking revenue for bookings where end date ≤ today",
              items: [
                {
                  label: "Completed bookings",
                  value: `${context.completedMonthRentals?.length ?? 0}`,
                },
                { label: "Completed income", value: money(completedRevenue) },
                { label: "Completed rental days", value: `${completedRentalDays}` },
                { label: "Booked rental days", value: `${bookedDaysPercentage.toFixed(1)}% of fleet capacity` },
              ],
            })
          }
        />
        <div className="metric-section-heading">
          <strong>Cash flow costs</strong>
          <span>Actual cash expenses, including loan principal</span>
        </div>
        <Metric
          label="Cash outflow"
          value={money(cashExpenses)}
          hint="Includes loan principal"
          icon={<Wallet />}
          tone="orange"
          onInfo={() =>
            showCalculation({
              title: "Cash outflow",
              definition:
                "The amount of cash recorded as leaving the business in the selected period. It includes finance payments and loan principal.",
              formula: "Cash expenses including principal",
              items: [{ label: "Cash outflow", value: money(cashExpenses) }],
            })
          }
        />
        <Metric
          label="Cash expenses (including principal)"
          value={money(cashExpenses)}
          hint="Recorded cash outflows, including loan principal"
          icon={<Receipt />}
          tone="orange"
          onInfo={() =>
            showCalculation({
              title: "Cash expenses",
              definition:
                "Actual cash expenses for the selected period. Depreciation is not cash and is excluded. Finance includes automatic loan payments when configured and manual finance entries when recorded.",
              formula: "Insurance + finance payments + other cash expenses",
              items: [
                { label: "Insurance", value: money(cashExpenseBreakdown.insurance) },
                { label: "Insurance reimbursements received", value: money(cashExpenseBreakdown.insuranceReimbursements) },
                { label: "Finance payments", value: money(cashExpenseBreakdown.finance) },
                ...cashExpenseBreakdown.otherItems.map((item: { label: string; value: number }) => ({
                  label: item.label,
                  value: money(item.value),
                })),
                { label: "Other cash expenses total", value: money(cashExpenseBreakdown.other) },
                { label: "Cash expenses total", value: money(cashExpenses) },
              ],
            })
          }
        />
        <Metric
          label="Amount owed to bank (principal)"
          value={totalLoanBalance == null ? "Unavailable" : money(totalLoanBalance)}
          hint="Vehicle balances may use a statement reconciliation, an unverified legacy entry, or an original-principal estimate. Fleet total is unavailable when any vehicle balance cannot be established."
          icon={<Wallet />}
          tone="red"
          onInfo={() => setCalculationDetails({
            title: "Loan balance remaining by recorded source",
            definition: "Principal balance uses a formal statement reconciliation when available; a dated legacy balance remains unverified; otherwise the amount is estimated from original principal and posted principal.",
            formula: "Reconciled statement or unverified legacy balance less later posted principal, or original principal less posted principal when no dated balance is recorded",
            items: [
              { label: "Original loan amount", value: money(totalOriginalLoan) },
              { label: "Posted principal paid", value: money(principalPaid) },
              { label: "Remaining balance", value: totalLoanBalance == null ? "Unavailable" : money(totalLoanBalance) },
            ],
          })}
        />
        <Metric
          label="Loan principal paid off"
          value={money(principalPaid)}
          hint="Principal from transactions explicitly marked posted; scheduled dates alone do not count as paid"
          icon={<Wallet />}
          tone="green"
        />
        <Metric
          label="Remaining loan payments incl. interest"
          value={money(totalLoanRemainingPayments)}
          hint="Estimated total future payments under the loan schedule"
          icon={<Wallet />}
          tone="orange"
        />
        <div className="metric-section-heading">
          <strong>Booking performance</strong>
          <span>Revenue, distance, and rental-day averages</span>
        </div>
        <Metric
          label="Average rental revenue"
          value={money(averageRentalRevenue)}
          hint={`${monthRentals.length} bookings`}
          icon={<Wallet />}
          tone="blue"
          onInfo={() =>
            showCalculation({
              title: "Average rental revenue",
              definition:
                "Average revenue per selected booking with recorded revenue. Bookings with zero revenue are excluded from the denominator.",
              formula: "Revenue from revenue-tracked bookings ÷ revenue-tracked bookings",
              items: [
                { label: "Revenue-tracked bookings", value: `${revenueBookingCount}` },
                { label: "Revenue used", value: money(context.revenueTrackedTotal ?? 0) },
                { label: "Average", value: money(averageRentalRevenue) },
              ],
            })
          }
        />
        <Metric
          label="Total rental days"
          value={`${rentalDays}`}
          hint="Days vehicles were rented"
          icon={<Wallet />}
          tone="blue"
          onInfo={() =>
            showCalculation({
              title: "Total rental days",
              definition: "Total calendar days covered by the selected rental bookings.",
              formula: "Sum of rental days across selected bookings",
              items: [{ label: "Rental days", value: `${rentalDays}` }],
            })
          }
        />
        <Metric
          label="Booked rental days"
          value={`${bookedDaysPercentage.toFixed(1)}%`}
          hint={`${rentalDays} of ${periodDays * performanceCars.length} available vehicle days`}
          icon={<Gauge />}
          tone="purple"
          onInfo={() =>
            showCalculation({
              title: "Booked rental days",
              definition: "The share of available vehicle-days covered by bookings in the selected period.",
              formula: "Booked rental days ÷ (period days × vehicles) × 100",
              items: [
                { label: "Booked rental days", value: `${rentalDays}` },
                { label: "Available vehicle days", value: `${periodDays * performanceCars.length}` },
                { label: "Booked rental days", value: `${bookedDaysPercentage.toFixed(1)}%` },
              ],
            })
          }
        />
        <Metric
          label="Average kilometres"
          value={`${Math.round(averageKilometres).toLocaleString()} km`}
          hint="Per booking"
          icon={<Gauge />}
          tone="purple"
          onInfo={() =>
            showCalculation({
              title: "Average kilometres",
              definition:
                "Average distance driven per booking with valid odometer readings.",
              formula: "Distance-tracked kilometres ÷ bookings with distance",
              items: [
                { label: "Distance-tracked bookings", value: `${distanceBookingCount}` },
                { label: "Distance used", value: `${monthKm.toLocaleString()} km` },
                { label: "Average", value: `${Math.round(averageKilometres).toLocaleString()} km` },
              ],
            })
          }
        />
        <Metric
          label="Average revenue / rental day"
          value={money(averageRevenuePerRentalDay)}
          hint={`${rentalDays} rental days`}
          icon={<CircleDollarSign />}
          tone="green"
          onInfo={() =>
            showCalculation({
              title: "Average revenue per rental day",
              definition:
                "Average revenue earned for each rental day across bookings with recorded revenue.",
              formula: "Revenue-tracked revenue ÷ revenue-tracked rental days",
              items: [
                { label: "Revenue used", value: money(context.revenueTrackedTotal ?? 0) },
                { label: "Rental days", value: `${context.revenueTrackedDays ?? 0}` },
                { label: "Average per day", value: money(averageRevenuePerRentalDay) },
              ],
            })
          }
        />
        <Metric
          label="Daily average kilometres"
          value={`${Math.round(averageDailyKilometres).toLocaleString()} km`}
          hint="Per rental day"
          icon={<Gauge />}
          tone="purple"
          onInfo={() =>
            showCalculation({
              title: "Daily average kilometres",
              definition:
                "Average distance driven per rental day across bookings with valid distance readings.",
              formula: "Distance-tracked kilometres ÷ distance-tracked rental days",
              items: [
                { label: "Distance used", value: `${monthKm.toLocaleString()} km` },
                { label: "Rental days", value: `${context.distanceTrackedRentalDays ?? 0}` },
                { label: "Average per day", value: `${Math.round(averageDailyKilometres).toLocaleString()} km` },
              ],
            })
          }
        />
        <Metric
          label="Average booking length"
          value={`${averageBookingLength.toFixed(1)} days`}
          hint="Per booking"
          icon={<Wallet />}
          tone="blue"
          onInfo={() =>
            showCalculation({
              title: "Average booking length",
              definition:
                "Average number of rental days for bookings with recorded revenue.",
              formula: "Revenue-tracked rental days ÷ revenue-tracked bookings",
              items: [
                { label: "Rental days", value: `${context.revenueTrackedDays ?? 0}` },
                { label: "Bookings", value: `${revenueBookingCount}` },
                { label: "Average length", value: `${averageBookingLength.toFixed(1)} days` },
              ],
            })
          }
        />
        <Metric
          label="Revenue per kilometre"
          value={money(revenuePerKilometre)}
          hint="Average earned per km"
          icon={<CircleDollarSign />}
          tone="green"
          onInfo={() =>
            showCalculation({
              title: "Revenue per kilometre",
              definition:
                "Average rental revenue generated for each kilometre recorded on bookings with valid distance readings.",
              formula: "Revenue from distance-tracked bookings ÷ distance-tracked kilometres",
              items: [
                { label: "Revenue used", value: money(context.distanceTrackedRevenue ?? 0) },
                { label: "Distance used", value: `${context.distanceTrackedKilometres ?? 0} km` },
                { label: "Revenue per km", value: money(revenuePerKilometre) },
              ],
            })
          }
        />
        <div className="metric-section-heading">
          <strong>Operating result and cash remaining</strong>
          <span>Operating profit excludes loan principal; cash flow includes payments</span>
        </div>
        <Metric
          label="Completed operating profit (before depreciation)"
          value={money(completedOperatingProfit)}
          hint={`${completedOperatingMargin.toFixed(1)}% of completed rental and posted other income; before depreciation and principal`}
          icon={<ChartNoAxesCombined />}
          tone={completedOperatingProfit >= 0 ? "blue" : "red"}
          onInfo={() =>
            showCalculation({
              title: "Completed operating profit",
              definition:
                "Completed rental service revenue and posted retention income linked to completed rentals, less selected-period operating costs. Loan principal is excluded because it reduces the loan balance rather than representing an operating cost.",
              formula: "Completed rental revenue + completed posted other income − operating costs",
              items: [
                { label: "Completed rental revenue", value: money(completedRevenue) },
                { label: "Completed posted other income", value: money(completedOtherRentalIncome) },
                { label: "Operating costs", value: money(monthExpenses) },
                { label: "Completed operating profit", value: money(completedOperatingProfit) },
              ],
            })
          }
        />
        <Metric
          label="Booked operating margin"
          value={`${operatingMargin.toFixed(1)}%`}
          hint="Operating profit as a share of rental and other posted income"
          icon={<ChartNoAxesCombined />}
          tone={operatingMargin >= 0 ? "blue" : "red"}
          onInfo={() =>
            showCalculation({
              title: "Operating margin",
              definition: "Estimated operating profit as a percentage of rental and other posted income, before depreciation and loan principal.",
              formula: "Operating profit ÷ (rental revenue + other posted income) × 100",
              items: [
                { label: "Operating profit", value: money(operatingProfit) },
                { label: "Rental revenue", value: money(revenue) },
                { label: "Other posted income", value: money(otherRentalIncome) },
                { label: "Operating margin", value: `${operatingMargin.toFixed(1)}%` },
              ],
            })
          }
        />
        <Metric
          label="Completed cash remaining before loan principal"
          value={money(cashProfitBeforePrincipal)}
          hint="Completed income − cash operating costs"
          icon={<Wallet />}
          tone={cashProfitBeforePrincipal >= 0 ? "purple" : "red"}
          onInfo={() =>
            showCalculation({
              title: "Cash profit before principal",
              definition:
                "Completed rental income remaining after cash expenses other than loan principal. This shows the result before debt-balance repayments.",
              formula: "Completed income − (cash expenses − loan principal)",
              items: [
                { label: "Completed income", value: money(completedRevenue) },
                { label: "Cash expenses", value: money(cashExpenses) },
                { label: "Loan principal", value: money(principal) },
                { label: "Cash profit before principal", value: money(cashProfitBeforePrincipal) },
              ],
            })
          }
        />
        <Metric
          label="Completed net income (after depreciation)"
          value={money(completedNetIncome)}
          hint={`${completedRevenue > 0 ? ((completedNetIncome / completedRevenue) * 100).toFixed(1) : "0.0"}% of completed rental income after completed-trip depreciation`}
          icon={<ChartNoAxesCombined />}
          tone={profit >= 0 ? "blue" : "red"}
          onInfo={() =>
            showCalculation({
              title: "Net income (estimated)",
              definition:
                "Management estimate of profit after operating costs and estimated vehicle depreciation. It is not a tax or formal accounting statement.",
              formula: "Operating profit − estimated depreciation",
              items: [
                { label: "Operating profit", value: money(operatingProfit) },
                { label: "Estimated depreciation", value: money(estimatedDep) },
                { label: "Estimated net income", value: money(profit) },
              ],
            })
          }
        />
        <Metric
          label="Completed cash flow after loan payments"
          value={money(completedCashFlow)}
          hint={`${completedCashFlowMargin.toFixed(1)}% of completed rental income; includes received insurance reimbursements and principal`}
          icon={<Activity />}
          tone={completedCashFlow >= 0 ? "purple" : "red"}
        />
        <Metric
          label="Booked cash-flow forecast after loan payments"
          value={money(cashFlow)}
          hint={`${revenue > 0 ? ((cashFlow / revenue) * 100).toFixed(1) : "0.0"}% of booked rental income; includes principal and recorded/estimated insurance reimbursements`}
          icon={<Activity />}
          tone={cashFlow >= 0 ? "purple" : "red"}
          onInfo={() =>
            showCalculation({
              ...cashFlowDetails,
            })
          }
        />
        <Metric
          label="Cash-flow margin"
          value={`${cashFlowMargin.toFixed(1)}%`}
          hint="Cash flow as a share of booked rental income"
          icon={<Activity />}
          tone={cashFlowMargin >= 0 ? "purple" : "red"}
          onInfo={() =>
            showCalculation({
              title: "Cash-flow margin",
              definition: "Cash flow after recorded expenses, including loan principal, as a percentage of booked rental income.",
              formula: "Cash flow ÷ booked rental income × 100",
              items: [
                { label: "Cash flow", value: money(cashFlow) },
                { label: "Booked rental income", value: money(revenue) },
                { label: "Cash-flow margin", value: `${cashFlowMargin.toFixed(1)}%` },
              ],
            })
          }
        />
        <Metric
          label="Distance recorded"
          value={`${monthKm.toLocaleString()} km`}
          hint={`Estimated depreciation ${money(estimatedDep)}`}
          icon={<Gauge />}
          tone="purple"
          onInfo={() =>
            showCalculation({
              title: "Distance recorded",
              definition:
                "Total rental distance calculated from each booking's odometer end reading minus its start reading. The depreciation estimate uses the vehicle's configured depreciation model.",
              formula: "Sum of max(odometer end − odometer start, 0)",
              items: [
                { label: "Bookings with distance", value: `${distanceBookingCount}` },
                { label: "Distance recorded", value: `${monthKm.toLocaleString()} km` },
                { label: "Estimated depreciation", value: money(estimatedDep) },
              ],
            })
          }
        />
      </div>
      {profitabilityAlerts.length > 0 && <section className="panel financial-section" aria-label="Profitability review alerts">
        <div className="panel-heading"><div><h3>Vehicle results to review</h3><p>Selected-period estimates only. These prompts help check pricing, expense attribution, and missing distance readings.</p></div></div>
        <ul className="report-review-alerts">{profitabilityAlerts.map((alert) => <li key={`${alert.vehicleId}-${alert.kind}`}>
          <strong>{alert.vehicleLabel}</strong>{" "}
          {alert.kind === "negative-estimate"
            ? `has an estimated loss of ${money(alert.amount || 0)}. Review assigned costs, platform fees, and rental rates.`
            : "has no rental distance recorded in this period. Add readings after trips finish or review the assignment timeline; per-kilometre results remain unavailable."}
        </li>)}</ul>
      </section>}
      {vehicleFilter === "all" && <ActualChannelComparison bookings={actualChannelBookings} availableVehicleDays={channelAvailableVehicleDays} periodLabel={calculationPeriod === "custom-range" ? `${reportMonthRange?.startMonth} through ${reportMonthRange?.endMonth}` : month === "all" ? "all time" : month} money={money} rentalCashByChannel={rentalCashByChannel} cashTransactionPeriodLabel={calculationPeriod === "custom-range" ? `${reportMonthRange?.startMonth} through ${reportMonthRange?.endMonth}` : month === "all" ? "all time" : month} />}
      <div className="panel report-panel">
        <h3>Current vehicle equity snapshot</h3>
        <p>Uses the latest saved vehicle value and a dated statement balance or posted-principal estimate. Vehicles without an identified loan or statement remain unavailable; negative equity is preserved.</p>
        <VehicleEquityTable cars={performanceCars} loanBalanceFor={(car) => vehiclePerformanceFor(car).loanBalance} loanBalanceSourceFor={(car) => vehiclePerformanceFor(car).loanBalanceSource || "Balance source unavailable"} />
      </div>
      <div className="panel report-panel">
        <h3>Individual vehicle performance</h3>
        <p>Full profitability, cash flow, loan, booking, distance, and margin metrics for every vehicle in the selected period.</p>
        <VehicleProfitabilityBreakdown
          cars={performanceCars}
          vehiclePerformanceFor={vehiclePerformanceFor}
          assignmentMileageReviewRows={selectedMileageReviewRows}
        />
      </div>
      <div className="panel report-panel">
        <h3>Vehicle performance summary</h3>
        <p>Compare the most important performance metrics side by side.</p>
        <VehiclePerformanceTable
          cars={performanceCars}
          vehiclePerformanceFor={vehiclePerformanceFor}
          showCalculation={showCalculation}
        />
      </div>
      <div className="panel report-panel">
        <h3>Per-vehicle financing and cash-flow summary</h3>
        <p>Combines acquisition basis, financing balance and payments with rental revenue, operating expenses, cash flow and estimated accounting profit for the selected period.</p>
        <VehicleFinancingSummaryTable cars={performanceCars} performanceFor={vehiclePerformanceFor} ledgers={context.vehicleFinancingLedgers || {}} />
      </div>
      <VehicleReportTable
        cars={performanceCars}
        rentals={monthRentals}
        expenses={expenses}
        month={month}
        calculationPeriod={calculationPeriod}
        rentalRevenueForPeriod={rentalRevenueForSelectedPeriod}
        rentalDistanceForPeriod={context.rentalDistanceForSelectedPeriod}
        rentalDaysForPeriod={context.rentalDaysForSelectedPeriod}
        rentalDepreciationForPeriod={rentalDepreciationForSelectedPeriod}
        vehicleDepreciationForPeriod={vehicleDepreciationForSelectedPeriod}
        rentalPlatformCosts={rentalPlatformCosts}
        totalVehicleKilometres={totalVehicleKilometres}
        expenseAppliesToSelectedPeriod={expenseAppliesToSelectedPeriod}
        expenseIncludedInPeriod={expenseIncludedInPeriod}
        expenseAmountForPeriod={expenseAmountForPeriod}
        isManualFinanceEntry={isManualFinanceEntry}
        insuranceCostForSelectedPeriod={insuranceCostForSelectedPeriod}
        insuranceGrossCostForSelectedPeriod={context.insuranceGrossCostForSelectedPeriod}
        renterCoveredInsuranceForSelectedPeriod={context.renterCoveredInsuranceForSelectedPeriod}
        insuranceFinancingCostForSelectedPeriod={context.insuranceFinancingCostForSelectedPeriod}
        insuranceScheduledCashForSelectedPeriod={context.insuranceScheduledCashForSelectedPeriod}
        automaticLoanBreakdownForSelectedPeriod={automaticLoanBreakdownForSelectedPeriod}
        assignmentMileageReviewRows={selectedMileageReviewRows}
        showCalculation={showCalculation}
      />
      <div className="note-box report-note">
        <Wrench size={16} />
        <span>
          Financing: record the loan principal as a cash outflow, but do not
          treat it as an operating expense in the estimated profit calculation.
          Enter loan interest as a separate operating/interest expense. This
          dashboard's profit is a management estimate, not a tax return.
        </span>
      </div>
    </>
  );
}
