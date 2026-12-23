export type DashboardInsight = {
  kind: "earned-rental-unpaid" | "negative-result-estimate" | "forecast-cash-shortfall";
  amountCents: number;
};

export type DashboardInsightInputs = {
  earnedUnpaidCents: number | null;
  netOperatingResultCents: number | null;
  forecastCashFlowCents: number | null;
};

/** Return a short set of review prompts backed by current dashboard results. */
export function dashboardInsights(inputs: DashboardInsightInputs): DashboardInsight[] {
  const insights: DashboardInsight[] = [];
  if (inputs.earnedUnpaidCents !== null && Number.isFinite(inputs.earnedUnpaidCents) && inputs.earnedUnpaidCents > 0) {
    insights.push({ kind: "earned-rental-unpaid", amountCents: inputs.earnedUnpaidCents });
  }
  if (inputs.netOperatingResultCents !== null && Number.isFinite(inputs.netOperatingResultCents) && inputs.netOperatingResultCents < 0) {
    insights.push({ kind: "negative-result-estimate", amountCents: inputs.netOperatingResultCents });
  }
  if (inputs.forecastCashFlowCents !== null && Number.isFinite(inputs.forecastCashFlowCents) && inputs.forecastCashFlowCents < 0) {
    insights.push({ kind: "forecast-cash-shortfall", amountCents: inputs.forecastCashFlowCents });
  }
  return insights;
}
