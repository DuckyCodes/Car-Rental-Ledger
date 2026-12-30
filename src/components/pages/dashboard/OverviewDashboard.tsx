import { OverviewMetrics } from "./overview/OverviewMetrics";
import { OverviewVisuals } from "./overview/OverviewVisuals";
import { OverviewControls } from "./overview/OverviewControls";
import { FleetMonthlyTargetSummary } from "./BusinessPlanningPanel";
import { CustomerCollectionReminders } from "./CustomerCollectionReminders";

/** Dashboard coordinator. Data preparation and visual sections are kept outside this entry point. */
export function OverviewDashboard({ context }: { context: any }) {
  return <>
    <div className="hint-box accounting-warning">Earned rental revenue is allocated across elapsed service days. Cash figures use posted payment records; expenses use incurred dates for profit and posted payment dates for cash. Forecasts are estimates.</div>
    <OverviewControls context={context} />
    <FleetMonthlyTargetSummary context={context} />
    <CustomerCollectionReminders context={context} />
    <OverviewMetrics context={context} />
    <OverviewVisuals context={context} />
  </>;
}
