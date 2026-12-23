import type { ActualChannelBooking, ActualChannelMetrics } from "../../channelProfitability";
import { compareActualRentalChannels } from "../../channelProfitability";

type Props = {
  bookings: ActualChannelBooking[];
  /** Total active vehicle-days in the selected reporting period. */
  availableVehicleDays: number | null;
  periodLabel: string;
  money: (amount: number) => string;
};

const percentage = (value: number | null) => value == null ? "Unavailable" : `${value.toFixed(1)}%`;
const amount = (value: number | null, money: Props["money"]) => value == null ? "Unavailable" : money(value / 100);
const quantity = (value: number | null, digits = 1) => value == null ? "Unavailable" : value.toLocaleString(undefined, { maximumFractionDigits: digits });

function ChannelCard({ title, metrics, money }: { title: string; metrics: ActualChannelMetrics; money: Props["money"] }) {
  return <section className="panel" aria-label={`${title} actual results`}>
    <h4>{title}</h4>
    <dl className="financial-lines">
      <dt>Bookings</dt><dd>{metrics.records}</dd>
      <dt>Gross revenue</dt><dd>{amount(metrics.grossRevenueCents, money)}</dd>
      <dt>Recorded channel fees and adjustments</dt><dd>{amount(metrics.recordedChannelFeesCents, money)}</dd>
      <dt>Net revenue after recorded fees</dt><dd>{amount(metrics.netRevenueCents, money)}</dd>
      <dt>Operating costs</dt><dd>{amount(metrics.operatingCostsCents, money)}</dd>
      <dt>Insurance cost allocation</dt><dd>{amount(metrics.insuranceCostsCents, money)}</dd>
      <dt>Depreciation</dt><dd>{amount(metrics.depreciationCents, money)}</dd>
      <dt>Operating profit</dt><dd>{amount(metrics.operatingProfitCents, money)}</dd>
      <dt>Cash flow</dt><dd>{amount(metrics.cashFlowCents, money)}</dd>
      <dt>Rental days</dt><dd>{quantity(metrics.rentalDays)}</dd>
      <dt>Mileage</dt><dd>{quantity(metrics.mileageKm, 2)} km</dd>
      <dt>Utilization</dt><dd>{percentage(metrics.utilizationPercent)}</dd>
      <dt>Net revenue per rental day</dt><dd>{amount(metrics.netRevenuePerRentalDayCents, money)}</dd>
      <dt>Operating profit per rental day</dt><dd>{amount(metrics.operatingProfitPerRentalDayCents, money)}</dd>
      <dt>Effective deduction rate</dt><dd>{percentage(metrics.effectiveDeductionPercent)}</dd>
    </dl>
  </section>;
}

/**
 * Read-only actual channel comparison. The caller supplies assignment-aware
 * booking rows and allocated operating, insurance, depreciation, and cash costs.
 * Net revenue is already adjusted for channel fees, which are shown separately.
 */
export function ActualChannelComparison({ bookings, availableVehicleDays, periodLabel, money }: Props) {
  const result = compareActualRentalChannels(bookings, availableVehicleDays);
  const hasValidBookings = Object.values(result.channels).some((channel) => channel.records > 0);
  if (!hasValidBookings) {
    return <section className="panel" aria-labelledby="actual-channel-heading">
      <h3 id="actual-channel-heading">Direct vs Turo · actuals</h3>
      <p>No completed Direct, Turo, or other platform rentals were found for {periodLabel}.</p>
      {result.invalidSourceRecordCount > 0 && <p>{result.invalidSourceRecordCount} booking source value(s) need review.</p>}
    </section>;
  }

  return <section className="actual-channel-comparison" aria-labelledby="actual-channel-heading">
    <div className="panel">
      <h3 id="actual-channel-heading">Direct vs Turo · actuals</h3>
      <p>{periodLabel}. Completed rentals only. Channel fees are disclosed separately and are not deducted again from net revenue. Each vehicle’s operating and insurance costs are allocated among only that vehicle’s channel rentals by rental days; depreciation follows the assignment segment. Channel cash flow is unavailable because receipts and payments are not linked to booking channel.</p>
      {result.invalidSourceRecordCount > 0 && <p role="status">{result.invalidSourceRecordCount} booking source value(s) are excluded until corrected.</p>}
    </div>
    <div className="hypothetical-grid">
      <ChannelCard title="Direct" metrics={result.channels.direct} money={money} />
      <ChannelCard title="Turo" metrics={result.channels.turo} money={money} />
      <ChannelCard title="Other" metrics={result.channels.other} money={money} />
    </div>
    <section className="panel" aria-label="Equivalent daily rates">
      <h4>Equivalent gross daily rate</h4>
      <p>Estimated gross rate needed to match the other channel’s operating profit per rental day, using each channel’s recorded net yield and allocated costs.</p>
      <div className="financial-lines">
        <span>Direct rate to match Turo</span><strong>{amount(result.directDailyRateNeededToMatchTuroProfitCents, money)} / day</strong>
        <span>Turo rate to match Direct</span><strong>{amount(result.turoDailyRateNeededToMatchDirectProfitCents, money)} / day</strong>
      </div>
    </section>
  </section>;
}
