import type { ActualChannelBooking, ActualChannelMetrics, RentalLinkedCashSummary } from "../../channelProfitability";
import { compareActualRentalChannels } from "../../channelProfitability";

type Props = {
  bookings: ActualChannelBooking[];
  /** Total active vehicle-days in the selected reporting period. */
  availableVehicleDays: number | null;
  periodLabel: string;
  money: (amount: number) => string;
  rentalCashByChannel: RentalLinkedCashSummary;
  cashTransactionPeriodLabel: string;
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
      <dt>Operating costs incl. interest</dt><dd>{amount(metrics.operatingCostsCents, money)}</dd>
      <dt>Insurance cost allocation</dt><dd>{amount(metrics.insuranceCostsCents, money)}</dd>
      <dt>Rental-day depreciation allocation</dt><dd>{amount(metrics.depreciationCents, money)}</dd>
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
 * booking rows, allocated operating/insurance/depreciation costs, and rental-linked cash events.
 * Net revenue is already adjusted for channel fees, which are shown separately.
 */
function RentalLinkedCashPanel({ summary, periodLabel, money }: { summary: RentalLinkedCashSummary; periodLabel: string; money: Props["money"] }) {
  return <section className="panel" aria-label="Rental-linked cash and paid operating expenses">
    <h4>Rental-linked cash and paid operating expenses</h4>
    <p>Posted rental receipts and refunds, plus business-funded operating payments explicitly linked to a rental, grouped by booking source for transaction dates {periodLabel}. Deposit activity is excluded. The linked net is partial; unlinked costs stay separate and total channel cash flow is unavailable.</p>
    <div className="hypothetical-grid">
      {(["direct", "turo", "other"] as const).map((channel) => {
        const value = summary.channels[channel];
        return <div key={channel}>
          <section className="panel" aria-label={`${channel} rental-linked cash and costs`}>
            <h5>{channel === "direct" ? "Direct" : channel === "turo" ? "Turo" : "Other"}</h5>
            <div className="financial-lines">
              <span>Net rental receipts / refunds</span><strong>{value.transactionCount ? money(value.netCashCents / 100) : "—"}</strong>
              <span>Receipts</span><strong>{value.transactionCount ? money(value.receiptsCents / 100) : "—"}</strong>
              <span>Refunds</span><strong>{value.transactionCount ? money(value.refundsCents / 100) : "—"}</strong>
              <span>Explicitly linked operating payments</span><strong>{value.operatingExpensePaymentCount ? money(value.operatingExpenseCents / 100) : "—"}</strong>
              <span>Linked operating cash change</span><strong>{value.transactionCount || value.operatingExpensePaymentCount ? money(value.channelLinkedNetCashCents / 100) : "—"}</strong>
            </div>
          </section>
        </div>;
      })}
    </div>
    {summary.unclassifiedTransactionCount > 0 && <p role="status">{summary.unclassifiedTransactionCount} posted rental receipt/refund transaction(s) have no recognized booking source and are excluded.</p>}
    {summary.unattributedOperatingExpensePaymentCount > 0 && <p role="status">{summary.unattributedOperatingExpensePaymentCount} posted business-funded operating payment(s), totaling {money(summary.unattributedOperatingExpenseCents / 100)}, are not linked to a recognized booking source. They remain unattributed and are excluded from channel cash.</p>}
  </section>;
}

export function ActualChannelComparison({ bookings, availableVehicleDays, periodLabel, money, rentalCashByChannel, cashTransactionPeriodLabel }: Props) {
  const result = compareActualRentalChannels(bookings, availableVehicleDays);
  const hasValidBookings = Object.values(result.channels).some((channel) => channel.records > 0);
  const hasLinkedCash = Object.values(rentalCashByChannel.channels).some((channel) => channel.transactionCount > 0 || channel.operatingExpensePaymentCount > 0);
  if (!hasValidBookings && !hasLinkedCash) {
    return <section className="panel" aria-labelledby="actual-channel-heading">
      <h3 id="actual-channel-heading">Direct vs Turo · actuals</h3>
      <p>No completed Direct, Turo, or other platform rentals were found for {periodLabel}.</p>
      {result.invalidSourceRecordCount > 0 && <p>{result.invalidSourceRecordCount} booking source value(s) need review.</p>}
      <RentalLinkedCashPanel summary={rentalCashByChannel} periodLabel={cashTransactionPeriodLabel} money={money} />
    </section>;
  }

  return <section className="actual-channel-comparison" aria-labelledby="actual-channel-heading">
    <div className="panel">
      <h3 id="actual-channel-heading">Direct vs Turo · actuals</h3>
      {!hasValidBookings && <p>No completed channel rentals were found for {periodLabel}; rental-linked cash activity below is grouped by transaction date.</p>}
      <p>{periodLabel}. Completed rentals only. Channel fees are disclosed separately and are not deducted again from net revenue. Each vehicle’s operating and insurance costs are allocated among only that vehicle’s channel rentals by rental days; depreciation follows the assignment segment. Utilization uses vehicle-days after purchase dates and active availability blocks. Total channel cash flow remains unavailable because other paid costs are not fully attributable to channels.</p>
      {result.invalidSourceRecordCount > 0 && <p role="status">{result.invalidSourceRecordCount} booking source value(s) are excluded until corrected.</p>}
    </div>
    {hasValidBookings && <div className="hypothetical-grid">
        <ChannelCard title="Direct" metrics={result.channels.direct} money={money} />
        <ChannelCard title="Turo" metrics={result.channels.turo} money={money} />
        <ChannelCard title="Other" metrics={result.channels.other} money={money} />
      </div>}
    <RentalLinkedCashPanel summary={rentalCashByChannel} periodLabel={cashTransactionPeriodLabel} money={money} />
    {hasValidBookings && <section className="panel" aria-label="Equivalent daily rates">
      <h4>Equivalent gross daily rate</h4>
      <p>Estimated gross rate needed to match the other channel’s operating profit per rental day, using each channel’s recorded net yield and allocated costs.</p>
      <div className="financial-lines">
        <span>Direct rate to match Turo</span><strong>{amount(result.directDailyRateNeededToMatchTuroProfitCents, money)} / day</strong>
        <span>Turo rate to match Direct</span><strong>{amount(result.turoDailyRateNeededToMatchDirectProfitCents, money)} / day</strong>
      </div>
    </section>}
  </section>;
}
