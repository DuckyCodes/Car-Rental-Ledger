import { useEffect, useMemo, useState } from "react";
import { NumericInput } from "../../NumericInput";
import type { Car, Expense, FleetAvailabilityBlock, Rental, VehicleFinancingLedger } from "../../../model";
import { calculateDashboardFinancials } from "../../../dashboardFinancials";
import { calculateMaintenanceReserve, calculateTargetProgress } from "../../../planningModels";
import { findVehiclesAvailableDuring } from "../../../fleetCalendar";

type TargetForm = { revenue: string; profit: string; cashFlow: string; utilization: string };
type ReserveForm = { historical: string; historicalKm: string; annualKm: string; rentalDays: string; tireCost: string; tireKm: string; serviceCost: string; serviceKm: string; repairs: string; contingency: string };
type PersistedPlanning = { monthly: TargetForm; annual: TargetForm; reserve: ReserveForm; incrementalRevenue: string; incrementalCashCost: string; incrementalEconomicCost: string };

type Props = {
  cars: Car[];
  rentals: Rental[];
  expenses: Expense[];
  availabilityBlocks: FleetAvailabilityBlock[];
  dashboardCashData: { transactions?: any[]; cancelledRentalIds?: number[]; recognizedRentalRevenue?: any[]; switchPriceTerms?: any[]; otherCashFlows?: any[]; rentalInstallments?:any[]; rentalBalances?:any[]; confirmedRentalReceipts?:any[]; managementBalanceConfirmations?:any[]; ownerConfirmedInsuranceReimbursementCollections?:any[] };
  insuranceRecords?: any[];
  insuranceReimbursementTransactions?: any[];
  vehicleLoanLedgers?: Record<number, VehicleFinancingLedger>;
  rentalRevenue: (rental: Rental) => number;
  today: string;
  money: (amount: number) => string;
  selectedVehicleId: number | null;
  breakEvenAssumptions: { dailyRate: number; deductionRate: number; kmPerDay: number; variablePerDay: number; variablePerKm: number; depreciationPerKm: number };
};

const blankTargets = (): TargetForm => ({ revenue: "", profit: "", cashFlow: "", utilization: "" });
const blankReserve = (): ReserveForm => ({ historical: "", historicalKm: "", annualKm: "", rentalDays: "", tireCost: "", tireKm: "", serviceCost: "", serviceKm: "", repairs: "", contingency: "10" });
const blankPlanning = (): PersistedPlanning => ({ monthly: blankTargets(), annual: blankTargets(), reserve: blankReserve(), incrementalRevenue: "", incrementalCashCost: "", incrementalEconomicCost: "" });
const storageKey = (id: number | null) => `rental-ledger:planning:v1:${id ?? "fleet"}`;
const loadPlanning = (id: number | null): PersistedPlanning => {
  try {
    const raw = window.localStorage.getItem(storageKey(id));
    if (!raw) return blankPlanning();
    const parsed = JSON.parse(raw);
    const base = blankPlanning();
    return {
      monthly: { ...base.monthly, ...(parsed?.monthly || {}) },
      annual: { ...base.annual, ...(parsed?.annual || {}) },
      reserve: { ...base.reserve, ...(parsed?.reserve || {}) },
      incrementalRevenue: typeof parsed?.incrementalRevenue === "string" ? parsed.incrementalRevenue : "",
      incrementalCashCost: typeof parsed?.incrementalCashCost === "string" ? parsed.incrementalCashCost : "",
      incrementalEconomicCost: typeof parsed?.incrementalEconomicCost === "string" ? parsed.incrementalEconomicCost : "",
    };
  } catch { return blankPlanning(); }
};
const dollarsToCentsOrNull = (value: string) => value.trim() === "" || !Number.isFinite(Number(value)) ? null : Math.round(Number(value) * 100);
const numericOrNull = (value: string) => value.trim() === "" || !Number.isFinite(Number(value)) ? null : Number(value);
const monthEnd = (month: string) => {
  const [year, number] = month.split("-").map(Number);
  return new Date(Date.UTC(year, number, 0)).toISOString().slice(0, 10);
};
const addDays = (date: string, count: number) => new Date(Date.parse(`${date}T00:00:00Z`) + count * 86_400_000).toISOString().slice(0, 10);
const monthKeysThrough = (year: number, lastMonth: number) => Array.from({ length: lastMonth }, (_, index) => `${year}-${String(index + 1).padStart(2, "0")}`);

function TargetFields({ title, values, onChange }: { title: string; values: TargetForm; onChange: (key: keyof TargetForm, value: string) => void }) {
  return <fieldset className="planning-target-fields"><legend>{title}</legend><div className="form-grid">
    <label className="field"><span>Revenue target (CAD)</span><NumericInput min="0" step="0.01" value={values.revenue} onChange={event => onChange("revenue", event.target.value)} /></label>
    <label className="field"><span>Profit target (CAD)</span><NumericInput step="0.01" value={values.profit} onChange={event => onChange("profit", event.target.value)} /></label>
    <label className="field"><span>Cash-flow target (CAD)</span><NumericInput step="0.01" value={values.cashFlow} onChange={event => onChange("cashFlow", event.target.value)} /></label>
    <label className="field"><span>Utilization target (%)</span><NumericInput min="0" max="100" step="0.1" value={values.utilization} onChange={event => onChange("utilization", event.target.value)} /></label>
  </div></fieldset>;
}

export function BusinessPlanningPanel(props: Props) {
  const { cars, rentals, expenses, availabilityBlocks, dashboardCashData, vehicleLoanLedgers = {}, rentalRevenue, today, money, selectedVehicleId, breakEvenAssumptions } = props;
  const [targetVehicleId, setTargetVehicleId] = useState<number | null>(selectedVehicleId);
  const [form, setForm] = useState<PersistedPlanning>(() => loadPlanning(selectedVehicleId));
  useEffect(() => setTargetVehicleId(selectedVehicleId), [selectedVehicleId]);
  useEffect(() => setForm(loadPlanning(targetVehicleId)), [targetVehicleId]);
  const updateForm = (update: (current: PersistedPlanning) => PersistedPlanning) => setForm(current => {
    const next = update(current);
    try { window.localStorage.setItem(storageKey(targetVehicleId), JSON.stringify(next)); } catch { /* Browser storage may be disabled; the live calculations still work. */ }
    return next;
  });

  const month = today.slice(0, 7);
  const year = Number(month.slice(0, 4));
  const currentMonthNumber = Number(month.slice(5, 7));
  const vehicleId = targetVehicleId == null ? "all" : String(targetVehicleId);
  const actuals = useMemo(() => {
    const common = {
      cars, rentals, expenses, transactions: dashboardCashData.transactions || [],
      recognizedRentalRevenue: dashboardCashData.recognizedRentalRevenue || [],
      switchPriceTerms: dashboardCashData.switchPriceTerms || [],
      otherCashFlows: dashboardCashData.otherCashFlows || [], availabilityBlocks,
      rentalInstallments:dashboardCashData.rentalInstallments||[],rentalBalances:dashboardCashData.rentalBalances||[],confirmedRentalReceipts:dashboardCashData.confirmedRentalReceipts||[],managementBalanceConfirmations:dashboardCashData.managementBalanceConfirmations||[],
      ownerConfirmedInsuranceReimbursementCollections:dashboardCashData.ownerConfirmedInsuranceReimbursementCollections||[],
      insuranceRecords:props.insuranceRecords||[],insuranceReimbursementTransactions:props.insuranceReimbursementTransactions||[],
      vehicleLoanLedgers,
      cancelledRentalIds: dashboardCashData.cancelledRentalIds || [], today, vehicleId, rentalValue: rentalRevenue,
    };
    const current = calculateDashboardFinancials({ ...common, period: month });
    const annualMonths = monthKeysThrough(year, currentMonthNumber);
    const annualRows = annualMonths.map(period => calculateDashboardFinancials({ ...common, period }));
    const annual = {
      revenueCents: annualRows.reduce((sum, row) => sum + row.earnedCents, 0),
      profitCents: annualRows.reduce((sum, row) => sum + row.netOperatingResultCents, 0),
      cashFlowCents: annualRows.some(row => row.netCashFlowCents == null) ? null : annualRows.reduce((sum, row) => sum + (row.netCashFlowCents || 0), 0),
      rentalDays: annualRows.reduce((sum, row) => sum + row.occupiedRentalDays, 0),
      availableDaysToDate: annualRows.reduce((sum, row) => sum + row.availableVehicleDays, 0),
    };
    const rangeEnd = (period: "month" | "year") => period === "month" ? monthEnd(month) : `${year}-12-31`;
    const remainingDays = (period: "month" | "year") => {
      const end = rangeEnd(period);
      let count = 0;
      for (let date = addDays(today, 1); date <= end; date = addDays(date, 1)) {
        const result = findVehiclesAvailableDuring({ cars, rentals, blocks: availabilityBlocks, start: date, through: date, cancelledRentalIds: new Set(dashboardCashData.cancelledRentalIds || []) });
        if (result.invalidRentalIds.length) return null;
        count += targetVehicleId == null ? result.availableVehicleIds.length : Number(result.availableVehicleIds.includes(targetVehicleId));
      }
      return count;
    };
    const monthRemaining = remainingDays("month");
    const yearRemaining = remainingDays("year");
    return {
      month: { revenueCents: current.earnedCents, profitCents: current.netOperatingResultCents, cashFlowCents: current.netCashFlowCents, rentalDays: current.occupiedRentalDays,
        availableDays: current.availableVehicleDays + (current.bounds.end > today && monthRemaining !== null ? monthRemaining : 0), remainingDays: monthRemaining },
      year: { ...annual, availableDays: annual.availableDaysToDate + (today < `${year}-12-31` && yearRemaining !== null ? yearRemaining : 0), remainingDays: yearRemaining },
    };
  }, [cars, rentals, expenses, availabilityBlocks, dashboardCashData, vehicleLoanLedgers, rentalRevenue, today, vehicleId, targetVehicleId, month, year, currentMonthNumber]);

  const progressFor = (period: "monthly" | "annual") => {
    const draft = form[period];
    const actual = period === "monthly" ? actuals.month : actuals.year;
    const netDailyRevenueCents = Math.round(Math.max(0, breakEvenAssumptions.dailyRate * (1 - breakEvenAssumptions.deductionRate / 100)) * 100);
    const incrementalCashCostCents = Math.round(Math.max(0, breakEvenAssumptions.variablePerDay + breakEvenAssumptions.variablePerKm * breakEvenAssumptions.kmPerDay) * 100);
    const incrementalEconomicCostCents = incrementalCashCostCents + Math.round(Math.max(0, breakEvenAssumptions.depreciationPerKm * breakEvenAssumptions.kmPerDay) * 100);
    return calculateTargetProgress({
      actualRevenueCents: actual.revenueCents, targetRevenueCents: dollarsToCentsOrNull(draft.revenue),
      actualProfitCents: actual.profitCents, targetProfitCents: dollarsToCentsOrNull(draft.profit),
      actualCashFlowCents: actual.cashFlowCents, targetCashFlowCents: dollarsToCentsOrNull(draft.cashFlow),
      actualRentalDays: actual.rentalDays, targetUtilizationPercent: numericOrNull(draft.utilization),
      availableFleetDays: actual.availableDays, remainingAvailableFleetDays: actual.remainingDays,
      expectedRevenuePerAdditionalRentalDayCents: dollarsToCentsOrNull(form.incrementalRevenue) ?? netDailyRevenueCents,
      incrementalCashCostPerAdditionalRentalDayCents: dollarsToCentsOrNull(form.incrementalCashCost) ?? incrementalCashCostCents,
      incrementalEconomicCostPerAdditionalRentalDayCents: dollarsToCentsOrNull(form.incrementalEconomicCost) ?? incrementalEconomicCostCents,
    });
  };
  const monthlyProgress = progressFor("monthly");
  const annualProgress = progressFor("annual");
  const setTarget = (period: "monthly" | "annual", key: keyof TargetForm, value: string) => updateForm(current => ({ ...current, [period]: { ...current[period], [key]: value } }));
  const reserve = calculateMaintenanceReserve({
    historicalMaintenanceCents: dollarsToCentsOrNull(form.reserve.historical), historicalKm: numericOrNull(form.reserve.historicalKm),
    projectedKmPerYear: numericOrNull(form.reserve.annualKm), projectedRentalDaysPerYear: numericOrNull(form.reserve.rentalDays),
    tireCostCents: dollarsToCentsOrNull(form.reserve.tireCost), tireLifeKm: numericOrNull(form.reserve.tireKm),
    scheduledServiceCostCents: dollarsToCentsOrNull(form.reserve.serviceCost), serviceIntervalKm: numericOrNull(form.reserve.serviceKm),
    expectedRepairsCentsPerYear: dollarsToCentsOrNull(form.reserve.repairs), repairContingencyPercent: numericOrNull(form.reserve.contingency),
  });

  const renderProgress = (label: string, progress: ReturnType<typeof calculateTargetProgress>, actual: { revenueCents: number; profitCents: number; cashFlowCents: number | null; rentalDays: number }) => <div className="planning-progress">
    <h4>{label} performance</h4>
    <div className="financial-lines"><span>Revenue actual / target</span><b>{money(actual.revenueCents / 100)} / {form[label === "Monthly" ? "monthly" : "annual"].revenue ? money(Number(form[label === "Monthly" ? "monthly" : "annual"].revenue)) : "—"}</b><span>Revenue remaining</span><b>{progress.revenueRemainingCents == null ? "Unavailable" : money(progress.revenueRemainingCents / 100)}</b>
      <span>Profit actual / target</span><b>{money(actual.profitCents / 100)} / {form[label === "Monthly" ? "monthly" : "annual"].profit ? money(Number(form[label === "Monthly" ? "monthly" : "annual"].profit)) : "—"}</b><span>Profit remaining</span><b>{progress.profitRemainingCents == null ? "Unavailable" : money(progress.profitRemainingCents / 100)}</b>
      <span>Cash flow actual / target</span><b>{actual.cashFlowCents == null ? "Unavailable for vehicle-only view" : `${money(actual.cashFlowCents / 100)} / ${form[label === "Monthly" ? "monthly" : "annual"].cashFlow ? money(Number(form[label === "Monthly" ? "monthly" : "annual"].cashFlow)) : "—"}`}</b><span>Cash-flow remaining</span><b>{progress.cashFlowRemainingCents == null ? "Unavailable" : money(progress.cashFlowRemainingCents / 100)}</b>
      <span>Rental days actual</span><b>{actual.rentalDays.toFixed(1)}</b><span>Utilization actual / target</span><b>{progress.actualUtilizationPercent == null || progress.targetUtilizationPercent == null ? "Set target and availability" : `${progress.actualUtilizationPercent.toFixed(1)}% / ${progress.targetUtilizationPercent.toFixed(1)}%`}</b>
      <span>Additional rental days needed</span><b>{progress.additionalRentalDaysNeeded == null ? "Unavailable until targets and rate assumptions are set" : String(progress.additionalRentalDaysNeeded)}</b>
      <span>Achievable in remaining open days</span><b>{progress.achievableWithinRemainingDays == null ? "Unknown" : progress.achievableWithinRemainingDays ? "Yes" : "No"}</b></div>
  </div>;

  return <section className="panel business-planning-panel" aria-labelledby="planning-targets-heading">
    <div className="planning-panel-heading"><h3 id="planning-targets-heading">Profitability targets and maintenance reserve</h3><label>Target scope<select aria-label="Target scope" value={targetVehicleId ?? "fleet"} onChange={event => setTargetVehicleId(event.target.value === "fleet" ? null : Number(event.target.value))}><option value="fleet">Entire fleet</option>{cars.map(candidate => <option key={candidate.identification} value={candidate.identification}>{candidate.name}</option>)}</select></label></div>
    <p>Actual performance uses assignment-aware records through today. Rental-day estimates use the incremental assumptions you enter and are not a booking promise.</p>
    <div className="form-grid planning-incremental-fields">
      <label className="field"><span>Expected net revenue per added rental day (CAD)</span><NumericInput min="0" step="0.01" value={form.incrementalRevenue} placeholder={money(breakEvenAssumptions.dailyRate * (1 - breakEvenAssumptions.deductionRate / 100))} onChange={event => updateForm(current => ({ ...current, incrementalRevenue: event.target.value }))} /></label>
      <label className="field"><span>Incremental cash costs per rental day (CAD)</span><NumericInput min="0" step="0.01" value={form.incrementalCashCost} placeholder={money(breakEvenAssumptions.variablePerDay + breakEvenAssumptions.variablePerKm * breakEvenAssumptions.kmPerDay)} onChange={event => updateForm(current => ({ ...current, incrementalCashCost: event.target.value }))} /></label>
      <label className="field"><span>Incremental economic costs per rental day (CAD)</span><NumericInput min="0" step="0.01" value={form.incrementalEconomicCost} placeholder={money(breakEvenAssumptions.variablePerDay + breakEvenAssumptions.variablePerKm * breakEvenAssumptions.kmPerDay + breakEvenAssumptions.depreciationPerKm * breakEvenAssumptions.kmPerDay)} onChange={event => updateForm(current => ({ ...current, incrementalEconomicCost: event.target.value }))} /></label>
    </div><p className="cell-sub">Blank assumptions reuse the rate, platform deduction, variable costs, kilometres, and depreciation entered above for break-even.</p>
    <div className="planning-target-grid">
      <div><TargetFields title={`Monthly targets · ${month}`} values={form.monthly} onChange={(key, value) => setTarget("monthly", key, value)} />{renderProgress("Monthly", monthlyProgress, actuals.month)}</div>
      <div><TargetFields title={`Annual targets · ${year}`} values={form.annual} onChange={(key, value) => setTarget("annual", key, value)} />{renderProgress("Annual", annualProgress, actuals.year)}</div>
    </div>
    <details className="planning-reserve-details"><summary>Maintenance reserve estimate</summary>
      <p>Enter historical spend and forward-looking maintenance assumptions. These are recommendations only; they do not create expenses or record funds set aside.</p>
      <div className="form-grid">
        {([ ["historical", "Historical maintenance spend (CAD)"], ["historicalKm", "Kilometres in that history"], ["annualKm", "Expected kilometres / year"], ["rentalDays", "Expected rental days / year"], ["tireCost", "Tire replacement cost (CAD)"], ["tireKm", "Expected tire life (km)"], ["serviceCost", "Scheduled service cost (CAD)"], ["serviceKm", "Service interval (km)"], ["repairs", "Expected repairs / year (CAD)"], ["contingency", "Contingency (%)"] ] as const).map(([key, title]) => <label className="field" key={key}><span>{title}</span><NumericInput min="0" step={key.toLowerCase().includes("km") || key === "rentalDays" ? "1" : "0.01"} value={form.reserve[key]} onChange={event => updateForm(current => ({ ...current, reserve: { ...current.reserve, [key]: event.target.value } }))} /></label>)}
      </div>
      <div className="planning-reserve-result"><strong>Recommended reserve</strong><span>Per kilometre: {reserve.recommendedPerKmCents == null ? "Enter complete assumptions" : money(reserve.recommendedPerKmCents / 100)}</span><span>Per rental day: {reserve.recommendedPerRentalDayCents == null ? "Unavailable" : money(reserve.recommendedPerRentalDayCents / 100)}</span><span>Per month: {reserve.recommendedPerMonthCents == null ? "Unavailable" : money(reserve.recommendedPerMonthCents / 100)}</span><span>Per year: {reserve.recommendedPerYearCents == null ? "Unavailable" : money(reserve.recommendedPerYearCents / 100)}</span></div>
    </details>
    <small>Planning assumptions are saved in this browser. They remain separate from posted accounting and are not included in the SQLite backup.</small>
  </section>;
}

/** Compact monthly fleet target readout for existing dashboard and reports pages. */
export function FleetMonthlyTargetSummary({ context }: { context: any }) {
  if (context.vehicleFilter && context.vehicleFilter !== "all") return null;
  // This editor stores one current-month target set. A custom range must not
  // display that target beside actuals aggregated across a different period.
  if (context.reportMonthRange) return null;
  const targets = loadPlanning(null).monthly;
  const currentMonth = new Date().toISOString().slice(0, 7);
  const targetMonth = /^\d{4}-\d{2}$/.test(context.month) ? context.month : new Date().toISOString().slice(0, 7);
  // The editor currently stores one current-month target set. Never compare it
  // with a historical/custom report month where it would imply a false target.
  if (targetMonth !== currentMonth) return null;
  const dashboardCashData = context.dashboardCashData || {};
  const actuals = calculateDashboardFinancials({
    cars: context.cars || [], rentals: context.rentals || [], expenses: context.expenses || [],
    vehicleLoanLedgers: context.vehicleFinancingLedgers || {},
    transactions: dashboardCashData.transactions || [], recognizedRentalRevenue: dashboardCashData.recognizedRentalRevenue || [], switchPriceTerms: dashboardCashData.switchPriceTerms || [],
    otherCashFlows: dashboardCashData.otherCashFlows || [], rentalInstallments:dashboardCashData.rentalInstallments||[],rentalBalances:dashboardCashData.rentalBalances||[],confirmedRentalReceipts:dashboardCashData.confirmedRentalReceipts||[],managementBalanceConfirmations:dashboardCashData.managementBalanceConfirmations||[],availabilityBlocks: context.availabilityBlocks || [],
    cancelledRentalIds: dashboardCashData.cancelledRentalIds || [], period: targetMonth, today: context.today(),
    vehicleId: "all", rentalValue: context.rentalRevenue,
  });
  const fields: [keyof TargetForm, string, number | null][] = [
    ["revenue", "Revenue", actuals.earnedCents],
    ["profit", "Profit", actuals.netOperatingResultCents],
    ["cashFlow", "Cash flow", actuals.netCashFlowCents],
  ];
  const configured = fields.filter(([key]) => targets[key].trim() !== "");
  if (!configured.length) return null;
  return <section className="panel fleet-target-summary" aria-label="Monthly fleet targets">
    <div><strong>Monthly fleet targets · {targetMonth}</strong><small>Earned and posted actuals through today.</small></div>
    <div className="fleet-target-summary-values">{configured.map(([key, label, actual]) => {
      const target = Math.round(Number(targets[key]) * 100);
      const remainingCents = actual == null ? null : Math.max(0, target - actual);
      return <div key={key}><span>{label}</span><b>{actual == null ? "Unavailable" : `${context.money(actual / 100)} / ${context.money(target / 100)}`}</b><small>{remainingCents == null ? "Actual unavailable" : remainingCents > 0 ? `${context.money(remainingCents / 100)} remaining` : "Target met"}</small></div>;
    })}</div>
    <button type="button" className="secondary compact-button" onClick={() => context.setTab("Hypotheticals")}>Edit targets</button>
  </section>;
}
