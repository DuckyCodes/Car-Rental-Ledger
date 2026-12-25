import { CarFront } from "lucide-react";
import { money } from "../../model";
import type { Car, VehiclePerformance } from "../../model";
import { vehicleUnitEconomics } from "../../vehicleUnitEconomics";

type Props = {
  cars: Car[];
  vehiclePerformanceFor: (car: Car) => VehiclePerformance;
  assignmentMileageReviewRows?: {
    rental_identification: number;
    vehicle_identification: number;
    source_kilometres: number;
    assigned_kilometres: number;
    discrepancy_kilometres: number;
    vehicle_segment_kilometres: number;
    vehicle_segment_estimated: boolean;
  }[];
};

const kilometres = (value: number) => Number(value).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function Detail({
  label,
  value,
  hint,
  tone = "",
}: {
  label: string;
  value: string;
  hint?: string;
  tone?: "positive" | "negative" | "";
}) {
  return (
    <div className="vehicle-detail-metric">
      <span>{label}</span>
      <strong className={tone}>{value}</strong>
      {hint && <small>{hint}</small>}
    </div>
  );
}

export function VehicleProfitabilityBreakdown({
  cars,
  vehiclePerformanceFor,
  assignmentMileageReviewRows = [],
}: Props) {
  if (cars.length === 0) {
    return <div className="empty-inline">Add a vehicle to view individual profitability.</div>;
  }

  return (
    <div className="vehicle-profitability-list">
      {cars.map((car) => {
        const performance = vehiclePerformanceFor(car);
        const unitEconomics = vehicleUnitEconomics(performance);
        const vehicleLabel =
          car.name || `${car.make_model} ${car.year || ""}`.trim();
        const profitTone = performance.estimatedProfit >= 0 ? "positive" : "negative";
        const completedNetIncomeTone =
          performance.completedNetIncome >= 0 ? "positive" : "negative";
        const cashFlowTone = performance.cashFlow >= 0 ? "positive" : "negative";
        const mileageReviews = assignmentMileageReviewRows.filter((row) => row.vehicle_identification === car.identification);
        return (
          <section className="vehicle-profitability-card" key={car.identification}>
            <div className="vehicle-profitability-heading">
              <div className="vehicle-performance-name">
                <span className="car-avatar large">
                  <CarFront size={20} />
                </span>
                <span>
                  <h3>{vehicleLabel}</h3>
                  <small>
                    {car.make_model} {car.year || ""} · {performance.bookings} booking{performance.bookings === 1 ? "" : "s"}
                  </small>
                </span>
              </div>
              <div className="vehicle-profitability-total">
                <span>Estimated profit</span>
                <strong className={profitTone}>{money(performance.estimatedProfit)}</strong>
                <small>{performance.operatingMargin.toFixed(1)}% booked operating margin</small>
              </div>
            </div>

            {mileageReviews.length > 0 && <div className="hint-box accounting-warning" role="status"><strong>Rental mileage totals need review</strong><ul>{mileageReviews.map((row) => <li key={row.rental_identification}>Rental #{row.rental_identification}: this vehicle segment has {kilometres(row.vehicle_segment_kilometres)} km ({row.vehicle_segment_estimated ? "includes estimated kilometres" : "recorded kilometres"}); all assigned segments total {kilometres(row.assigned_kilometres)} km against the rental total of {kilometres(row.source_kilometres)} km ({row.discrepancy_kilometres > 0 ? "+" : ""}{kilometres(row.discrepancy_kilometres)} km).</li>)}</ul></div>}

            <div className="vehicle-detail-section">
              <div className="vehicle-detail-section-heading">
                <strong>Revenue and profitability</strong>
                <span>Income and operating results for this vehicle</span>
              </div>
              <div className="vehicle-detail-grid">
                <Detail label="Rental revenue" value={money(performance.revenue)} hint="Bookings overlapping selected period" />
                {performance.otherRentalIncome !== 0 && <Detail label="Other posted income" value={money(performance.otherRentalIncome)} hint="Explicit retained deposits attributed to this vehicle by transaction date; no second cash receipt" />}
                <Detail label="Completed rental income" value={money(performance.completedRevenue)} hint={`${performance.completedOperatingMargin.toFixed(1)}% completed operating margin`} />
                <Detail label="Operating costs" value={money(performance.operatingCosts)} hint="Excludes loan principal" />
                <Detail label="Estimated profit" value={money(performance.estimatedProfit)} hint={`After ${money(performance.depreciation)} depreciation`} tone={profitTone} />
              </div>
            </div>

            <div className="vehicle-detail-section">
              <div className="vehicle-detail-section-heading">
                <strong>Costs and financing cash evidence</strong>
                <span>Posted financing plus recorded operating costs</span>
              </div>
              <div className="vehicle-detail-grid">
                <Detail label="Operating costs and posted financing (estimate)" value={money(performance.cashExpenses)} hint="Includes incurred operating costs and posted loan transactions; this is not a bank cash statement." />
                <Detail label="Amount owed to bank" value={performance.loanBalance == null ? "Unavailable" : money(performance.loanBalance)} hint={performance.loanBalanceSource || "Balance source unavailable"} />
                <Detail label="Loan principal paid off" value={money(performance.principalPaid)} hint="Posted actual principal transactions only" />
                <Detail label="Remaining loan payments" value={money(performance.remainingLoanPayments)} hint="Future payments including interest" />
              </div>
            </div>

            <div className="vehicle-detail-section">
              <div className="vehicle-detail-section-heading">
                <strong>Booking performance</strong>
                <span>Revenue, distance, and rental-day averages</span>
              </div>
              <div className="vehicle-detail-grid">
                <Detail label="Average rental revenue" value={money(performance.averageRentalRevenue)} hint={`${performance.bookings} bookings`} />
                <Detail label="Total rental days" value={`${performance.rentalDays}`} hint="Days this vehicle was rented" />
                <Detail label="Booked rental days" value={`${performance.bookedDaysPercentage.toFixed(1)}%`} hint="Share of this vehicle's available days" />
                <Detail label="Average kilometres" value={`${Math.round(performance.averageKilometres).toLocaleString()} km`} hint="Per booking with recorded distance" />
                <Detail label="Average revenue / rental day" value={money(performance.averageRevenuePerRentalDay)} hint="Revenue per rental day" />
                <Detail label="Daily average kilometres" value={`${Math.round(performance.averageDailyKilometres).toLocaleString()} km`} hint="Per rental day" />
                <Detail label="Average booking length" value={`${performance.averageBookingLength.toFixed(1)} days`} hint="Per booking" />
                <Detail label="Revenue per kilometre" value={money(performance.revenuePerKilometre)} hint="Average earned per km" />
                <Detail label="Operating cost per rental km" value={unitEconomics.operatingCostPerRentalKm == null ? "N/A" : `${money(unitEconomics.operatingCostPerRentalKm)}/km`} hint="Selected-period operating costs ÷ assigned rental km" />
                <Detail label="Estimated profit per rental km" value={unitEconomics.estimatedProfitPerRentalKm == null ? "N/A" : `${money(unitEconomics.estimatedProfitPerRentalKm)}/km`} hint="Selected-period estimated profit ÷ assigned rental km" tone={unitEconomics.estimatedProfitPerRentalKm == null ? "" : unitEconomics.estimatedProfitPerRentalKm >= 0 ? "positive" : "negative"} />
                <Detail label="Estimated profit per rental day" value={unitEconomics.estimatedProfitPerRentalDay == null ? "N/A" : `${money(unitEconomics.estimatedProfitPerRentalDay)}/day`} hint="Selected-period estimated profit ÷ assigned rental days" tone={unitEconomics.estimatedProfitPerRentalDay == null ? "" : unitEconomics.estimatedProfitPerRentalDay >= 0 ? "positive" : "negative"} />
              </div>
            </div>

            <div className="vehicle-detail-section">
              <div className="vehicle-detail-section-heading">
                <strong>Operating result and cash-flow estimate</strong>
                <span>Profit metrics are accrual-based. The vehicle cash-flow proxy uses earned revenue and modeled costs, not posted receipt and payment transactions.</span>
              </div>
              <div className="vehicle-detail-grid">
                <Detail label="Completed operating profit before interest" value={money(performance.completedOperatingProfit)} hint={`${performance.completedOperatingMargin.toFixed(1)}% of completed income`} tone={performance.completedOperatingProfit >= 0 ? "positive" : "negative"} />
                <Detail label="Booked operating margin" value={`${performance.operatingMargin.toFixed(1)}%`} hint={`Operating profit ${money(performance.operatingProfit)}`} tone={performance.operatingMargin >= 0 ? "positive" : "negative"} />
                <Detail label="Financing interest expense" value={money(performance.financingInterest)} hint="Loan and financed insurance interest, excluded from operating profit" />
                <Detail label="Completed earnings after interest, before principal" value={money(performance.completedOperatingProfit - performance.financingInterest)} hint="Accrued completed income less operating expenses and financing interest" tone={performance.completedOperatingProfit - performance.financingInterest >= 0 ? "positive" : "negative"} />
                <Detail label="Completed net income" value={money(performance.completedNetIncome)} hint={`${performance.completedRevenue > 0 ? ((performance.completedNetIncome / performance.completedRevenue) * 100).toFixed(1) : "0.0"}% after depreciation`} tone={completedNetIncomeTone} />
                <Detail label="Completed cash-flow proxy" value={money(performance.completedCashFlow)} hint={`${performance.completedCashFlowMargin.toFixed(1)}% after modeled loan payments. Check Overview for posted transaction cash flow.`} tone={performance.completedCashFlow >= 0 ? "positive" : "negative"} />
                <Detail label="Cash-flow proxy after modeled loan payments" value={money(performance.cashFlow)} hint={`${performance.cashFlowMargin.toFixed(1)}% of booked revenue. This is not an actual transaction total.`} tone={cashFlowTone} />
                <Detail label="Estimated cash-flow margin" value={`${performance.cashFlowMargin.toFixed(1)}%`} hint="Cash-flow proxy as a share of booked revenue" tone={performance.cashFlowMargin >= 0 ? "positive" : "negative"} />
                <Detail label="Rental distance" value={`${performance.rentalKm.toLocaleString()} km`} hint={`${Math.max(0, performance.rentalKm - performance.estimatedRentalKm).toLocaleString()} km recorded · ${performance.estimatedRentalKm.toLocaleString()} km estimated`} />
                <Detail label="Estimated depreciation" value={money(performance.depreciation)} hint={`${performance.completedRentalDays} completed rental days`} />
              </div>
            </div>
          </section>
        );
      })}
    </div>
  );
}
