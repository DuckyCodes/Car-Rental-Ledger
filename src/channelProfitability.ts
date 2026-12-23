export type RentalChannel = "direct" | "turo" | "other";

/** A rental's net revenue is already reduced by the recorded channel deductions. */
export type ActualChannelBooking = {
  bookingSource: string | null | undefined;
  grossRevenueCents: number | null | undefined;
  netRevenueAfterRecordedChannelFeesCents: number | null | undefined;
  recordedChannelFeesCents: number | null | undefined;
  rentalDays: number | null | undefined;
  mileageKm: number | null | undefined;
  /** Signed costs allow a documented reimbursement/credit to reduce expense. */
  operatingCostsCents: number | null | undefined;
  insuranceCostsCents: number | null | undefined;
  depreciationCents: number | null | undefined;
  cashFlowCents?: number | null;
};

export type ActualChannelMetrics = {
  records: number;
  grossRevenueCents: number | null;
  netRevenueCents: number | null;
  recordedChannelFeesCents: number | null;
  effectiveDeductionPercent: number | null;
  operatingCostsCents: number | null;
  insuranceCostsCents: number | null;
  depreciationCents: number | null;
  operatingProfitCents: number | null;
  cashFlowCents: number | null;
  rentalDays: number | null;
  mileageKm: number | null;
  utilizationPercent: number | null;
  netRevenuePerRentalDayCents: number | null;
  operatingProfitPerRentalDayCents: number | null;
};

export type ChannelProfitabilityResults = {
  channels: Record<RentalChannel, ActualChannelMetrics>;
  invalidSourceRecordCount: number;
  directDailyRateNeededToMatchTuroProfitCents: number | null;
  turoDailyRateNeededToMatchDirectProfitCents: number | null;
};

export type RentalCashTransaction = {
  source_type?: string;
  source_id?: number | string;
  type?: string;
  status?: string;
  transaction_date?: string;
  amount_cents?: number;
  expense_treatment?: string;
  funding_source?: string;
  rental_identification?: number | string | null;
  vehicle_identification?: number | string | null;
};

export type RentalLinkedCashChannelSummary = {
  transactionCount: number;
  receiptsCents: number;
  refundsCents: number;
  netCashCents: number;
  operatingExpensePaymentCount: number;
  operatingExpenseCents: number;
  channelLinkedNetCashCents: number;
};

export type RentalLinkedCashSummary = {
  channels: Record<RentalChannel, RentalLinkedCashChannelSummary>;
  unclassifiedTransactionCount: number;
  unattributedOperatingExpensePaymentCount: number;
  unattributedOperatingExpenseCents: number;
  /** Null whenever any in-period rental cash or paid operating cost lacks a recognized channel. */
  totalOperatingCashFlowCents: number | null;
};

export type ChannelRentalSegment = {
  identification: number;
  end_date: string;
  rental_type?: string;
  accounting_review_status?: string;
  __base_rental?: Pick<ChannelRentalSegment, "identification" | "rental_type" | "accounting_review_status">;
};

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const nonNegativeFinite = (value: unknown): value is number => finite(value) && value >= 0;
const roundCents = (value: number) => Math.round(value);

function channelOf(source: string | null | undefined): RentalChannel | null {
  const normalized = String(source ?? "").trim().toLowerCase();
  if (normalized === "direct") return "direct";
  if (normalized === "turo") return "turo";
  if (normalized === "other" || normalized === "other platform") return "other";
  return null;
}

/** Match dashboard rental eligibility before comparing completed channel economics. */
export function isEligibleCompletedChannelRental(
  segment: ChannelRentalSegment,
  today: string,
  cancelledRentalIds: ReadonlySet<number>,
): boolean {
  const base = segment.__base_rental || segment;
  return segment.end_date <= today &&
    !cancelledRentalIds.has(Number(base.identification)) &&
    !(base.rental_type === "monthly" && base.accounting_review_status !== "confirmed");
}

/** Sum actual rental receipts/refunds and explicitly rental-linked operating payments by transaction date. */
export function summarizeRentalLinkedCashByChannel(
  transactions: RentalCashTransaction[],
  rentals: Array<{ identification: number; booking_source?: string | null }>,
  fromDate: string | null,
  toDate: string | null,
): RentalLinkedCashSummary {
  const empty = (): RentalLinkedCashChannelSummary => ({ transactionCount: 0, receiptsCents: 0, refundsCents: 0, netCashCents: 0,
    operatingExpensePaymentCount: 0, operatingExpenseCents: 0, channelLinkedNetCashCents: 0 });
  const channels: Record<RentalChannel, RentalLinkedCashChannelSummary> = {
    direct: empty(), turo: empty(), other: empty(),
  };
  const rentalChannel = new Map(rentals.map((rental) => [Number(rental.identification), channelOf(rental.booking_source)]));
  let unclassifiedTransactionCount = 0;
  let unattributedOperatingExpensePaymentCount = 0;
  let unattributedOperatingExpenseCents = 0;
  for (const transaction of transactions) {
    const isRentalCash = transaction.source_type === "rental" && transaction.status === "posted" &&
      (transaction.type === "rental_receipt" || transaction.type === "rental_refund");
    const isOperatingPayment = transaction.source_type === "expense" && transaction.type === "expense_payment" &&
      transaction.status === "posted" && transaction.funding_source === "business_account" && transaction.expense_treatment === "operating";
    if (!isRentalCash && !isOperatingPayment) continue;
    const date = String(transaction.transaction_date || "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || (fromDate && date < fromDate) || (toDate && date > toDate)) continue;
    const amount = transaction.amount_cents;
    if (!Number.isSafeInteger(amount) || Number(amount) <= 0) continue;
    const channel = isRentalCash
      ? rentalChannel.get(Number(transaction.source_id))
      : rentalChannel.get(Number(transaction.rental_identification));
    if (!channel) {
      if (isRentalCash) unclassifiedTransactionCount += 1;
      else {
        unattributedOperatingExpensePaymentCount += 1;
        unattributedOperatingExpenseCents += Number(amount);
      }
      continue;
    }
    const summary = channels[channel];
    if (isRentalCash) {
      summary.transactionCount += 1;
      if (transaction.type === "rental_receipt") summary.receiptsCents += Number(amount);
      else summary.refundsCents += Number(amount);
      summary.netCashCents = summary.receiptsCents - summary.refundsCents;
    } else {
      summary.operatingExpensePaymentCount += 1;
      summary.operatingExpenseCents += Number(amount);
    }
    summary.channelLinkedNetCashCents = summary.netCashCents - summary.operatingExpenseCents;
  }
  const hasUnclassifiedCash = unclassifiedTransactionCount > 0 || unattributedOperatingExpensePaymentCount > 0;
  const totalOperatingCashFlowCents = hasUnclassifiedCash ? null
    : Object.values(channels).reduce((sum, summary) => sum + summary.channelLinkedNetCashCents, 0);
  return { channels, unclassifiedTransactionCount, unattributedOperatingExpensePaymentCount,
    unattributedOperatingExpenseCents, totalOperatingCashFlowCents };
}

function sumComplete(
  records: ActualChannelBooking[],
  get: (record: ActualChannelBooking) => unknown,
  validate: (value: unknown) => value is number = finite,
  roundToWholeUnit = true,
): number | null {
  if (!records.length) return null;
  let total = 0;
  for (const record of records) {
    const value = get(record);
    if (!validate(value)) return null;
    total += value;
  }
  return roundToWholeUnit ? roundCents(total) : total;
}

function ratioPerDay(total: number | null, days: number | null): number | null {
  return total === null || days === null || days <= 0 ? null : total / days;
}

function channelMetrics(records: ActualChannelBooking[], totalAvailableVehicleDays: number | null): ActualChannelMetrics {
  const grossRevenueCents = sumComplete(records, (record) => record.grossRevenueCents, nonNegativeFinite);
  const netRevenueCents = sumComplete(records, (record) => record.netRevenueAfterRecordedChannelFeesCents, nonNegativeFinite);
  const recordedChannelFeesCents = sumComplete(records, (record) => record.recordedChannelFeesCents);
  const operatingCostsCents = sumComplete(records, (record) => record.operatingCostsCents);
  const insuranceCostsCents = sumComplete(records, (record) => record.insuranceCostsCents);
  const depreciationCents = sumComplete(records, (record) => record.depreciationCents, nonNegativeFinite);
  const cashFlowCents = sumComplete(records, (record) => record.cashFlowCents);
  const rentalDays = sumComplete(records, (record) => record.rentalDays, nonNegativeFinite, false);
  const mileageKm = sumComplete(records, (record) => record.mileageKm, nonNegativeFinite, false);
  const operatingProfitCents = netRevenueCents === null || operatingCostsCents === null || insuranceCostsCents === null || depreciationCents === null
    ? null
    : netRevenueCents - operatingCostsCents - insuranceCostsCents - depreciationCents;
  const effectiveDeductionPercent = grossRevenueCents === null || netRevenueCents === null || grossRevenueCents <= 0
    ? null
    : ((grossRevenueCents - netRevenueCents) / grossRevenueCents) * 100;
  return {
    records: records.length,
    grossRevenueCents,
    netRevenueCents,
    recordedChannelFeesCents,
    effectiveDeductionPercent,
    operatingCostsCents,
    insuranceCostsCents,
    depreciationCents,
    operatingProfitCents,
    cashFlowCents,
    rentalDays,
    mileageKm,
    utilizationPercent: rentalDays === null || totalAvailableVehicleDays === null || totalAvailableVehicleDays <= 0
      ? null : rentalDays / totalAvailableVehicleDays * 100,
    netRevenuePerRentalDayCents: ratioPerDay(netRevenueCents, rentalDays),
    operatingProfitPerRentalDayCents: ratioPerDay(operatingProfitCents, rentalDays),
  };
}

function equivalentGrossDailyRateCents(own: ActualChannelMetrics, targetProfitPerDayCents: number | null): number | null {
  if (targetProfitPerDayCents === null || own.rentalDays === null || own.rentalDays <= 0 || own.grossRevenueCents === null || own.grossRevenueCents <= 0 || own.netRevenueCents === null || own.netRevenueCents < 0) return null;
  if (own.operatingCostsCents === null || own.insuranceCostsCents === null || own.depreciationCents === null) return null;
  const netYield = own.netRevenueCents / own.grossRevenueCents;
  if (!(netYield > 0)) return null;
  const dailyNonPlatformCost = (own.operatingCostsCents + own.insuranceCostsCents + own.depreciationCents) / own.rentalDays;
  return Math.max(0, Math.ceil((targetProfitPerDayCents + dailyNonPlatformCost) / netYield));
}

/**
 * Summarize actual Direct/Turo/other rental records. Recorded channel fees are
 * disclosed separately; they are never subtracted here because net revenue is
 * already fee-adjusted by the ledger's rental revenue calculation.
 */
export function compareActualRentalChannels(
  bookings: ActualChannelBooking[],
  totalAvailableVehicleDays: number | null,
): ChannelProfitabilityResults {
  const groups: Record<RentalChannel, ActualChannelBooking[]> = { direct: [], turo: [], other: [] };
  let invalidSourceRecordCount = 0;
  for (const booking of bookings) {
    const channel = channelOf(booking.bookingSource);
    if (!channel) {
      invalidSourceRecordCount += 1;
      continue;
    }
    groups[channel].push(booking);
  }
  const availableDays = nonNegativeFinite(totalAvailableVehicleDays) ? totalAvailableVehicleDays : null;
  const channels = {
    direct: channelMetrics(groups.direct, availableDays),
    turo: channelMetrics(groups.turo, availableDays),
    other: channelMetrics(groups.other, availableDays),
  };
  return {
    channels,
    invalidSourceRecordCount,
    directDailyRateNeededToMatchTuroProfitCents: equivalentGrossDailyRateCents(channels.direct, channels.turo.operatingProfitPerRentalDayCents),
    turoDailyRateNeededToMatchDirectProfitCents: equivalentGrossDailyRateCents(channels.turo, channels.direct.operatingProfitPerRentalDayCents),
  };
}
