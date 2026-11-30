import { OverviewMetrics } from "./overview/OverviewMetrics";
import { OverviewVisuals } from "./overview/OverviewVisuals";
import { OverviewControls } from "./overview/OverviewControls";

/** Dashboard coordinator. Data preparation and visual sections are kept outside this entry point. */
export function OverviewDashboard({ context }: { context: any }) {
  return <>
    <div className="hint-box accounting-warning">This overview contains operational estimates based on rental and vehicle records. Use <strong>Accounting</strong> for posted cash activity, accrual statements, receivables, payables, and records awaiting classification.</div>
    <OverviewControls context={context} />
    <OverviewMetrics context={context} />
    <OverviewVisuals context={context} />
  </>;
}
