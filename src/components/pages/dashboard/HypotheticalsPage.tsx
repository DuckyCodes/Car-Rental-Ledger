import { useMemo, useState } from "react";
import { NumericInput } from "../../NumericInput";
import type { FocusEvent } from "react";
import { Calculator } from "lucide-react";
import { money, num } from "../../../model";
import type { Car, Rental, VehicleFinancingLedger } from "../../../model";
import { DailyRateTester, expandPlanningRentalAssignments } from "../../reports/DailyRateTester";
import { calculateAcquisitionScenario, calculateBreakEven, calculateChannelRevenue } from "../../../scenarioPlanning";
import { BusinessPlanningPanel } from "./BusinessPlanningPanel";
import { CashReservePlanningPanel } from "./CashReservePlanningPanel";
import { KeepSellPlanner } from "./KeepSellPlanner";

type Context = {
  cars: Car[]; rentals: Rental[]; expenses: any[];
  insuranceRecords?: any[]; insuranceReimbursementTransactions?: any[];
  availabilityBlocks: any[];
  dashboardCashData: { transactions?: any[]; cancelledRentalIds?: number[]; recognizedRentalRevenue?: any[]; switchPriceTerms?: any[]; otherCashFlows?: any[]; rentalInstallments?:any[]; rentalBalances?:any[]; confirmedRentalReceipts?:any[]; managementBalanceConfirmations?:any[] };
  vehicleFinancingLedgers?: Record<number, VehicleFinancingLedger>;
  vehiclePerformanceFor: (car: Car) => { loanBalance: number | null; loanBalanceSource?: string };
  today: () => string;
  carExpenses: (id: number) => any[];
  insuranceCostForMonth: (car: Car, month: string) => number;
  automaticLoanBreakdownForMonth: (car: Car, month: string) => { payment: number; principal: number; interest: number };
  rentalGrossRevenue: (rental: Rental) => number;
  rentalRevenue: (rental: Rental) => number;
  rentalDistance: (rental: Rental) => number;
  insuranceConfigured: (vehicleId: number | null | undefined) => boolean;
  isManualFinanceEntry: (expense: any) => boolean;
  isManualInterestEntry: (expense: any) => boolean;
};

type Scenario = { label: string; days: number };
type AcquisitionDraft = { purchasePrice: string; downPayment: string; apr: string; termMonths: string; monthsHeld: string; salePrice: string; platformShare: string; platformFee: string };

const acquisitionDefaults = (car?: Car): AcquisitionDraft => {
  const purchasePrice = Math.max(0, num(car?.purchase_price));
  const currentValue = Math.max(0, num(car?.current_value));
  const loanPrincipal = Math.max(0, num(car?.loan_original_amount));
  const termMonths = Math.max(1, Math.round(num(car?.loan_term_months) || 60));
  return { purchasePrice: purchasePrice.toFixed(2), downPayment: Math.max(0, purchasePrice - loanPrincipal).toFixed(2),
    apr: String(num(car?.loan_annual_interest_rate)), termMonths: String(termMonths), monthsHeld: String(Math.min(termMonths, 36)),
    salePrice: (currentValue || purchasePrice * 0.65).toFixed(2), platformShare: "50", platformFee: "25" };
};

const selectOnFocus = (event: FocusEvent<HTMLInputElement>) => event.currentTarget.select();

function Inputs({ values, update, historicalDeduction }: { values: Record<string, string>; update: (key: string, value: string) => void; historicalDeduction: number }) {
  const fields = [
    ["dailyRate", "Daily rental rate (CAD)"],
    ["kmPerDay", "Expected km / day"],
    ["depreciation", "Depreciation / km"],
    ["deductions", "Platform deductions (%)"],
    ["usage", "Usage / utilization (%)"],
    ["variablePerDay", "Variable operating cost / rental day (CAD)"],
    ["variablePerKm", "Variable operating cost / km (CAD)"],
    ["targetProfit", "Target monthly economic profit (CAD)"],
  ];
  return <div className="form-grid">{fields.map(([key, label]) => (
    <label className="field" key={key}>
      <span>{label}</span>
      <NumericInput onFocus={selectOnFocus} step={key === "depreciation" || key === "deductions" || key.startsWith("variable") || key === "targetProfit" ? "0.01" : undefined} min={0} max={key === "usage" ? 100 : undefined} value={values[key]} placeholder={key === "deductions" ? historicalDeduction.toFixed(1) : undefined} onChange={(event) => update(key, event.target.value)} />
    </label>
  ))}</div>;
}

function ScenarioCard({ scenario }: { scenario: any }) {
  const metrics = [["Operating margin", `${scenario.operatingMargin.toFixed(1)}%`], ["Cash margin", `${scenario.cashMargin.toFixed(1)}%`], ["Revenue / km", money(scenario.revenuePerKm)], ["Cash / km", money(scenario.cashPerKm)]];
  return <section className="panel hypothetical-card">
    <h3>{scenario.label}</h3>
    <div className="hypothetical-revenue">{money(scenario.revenue)}<small>estimated net revenue</small></div>
    <div className="economics-row"><span>Operating cost incl. depreciation</span><strong>{money(scenario.operatingCost)}</strong></div>
    <div className="economics-row"><span>Cash cost incl. finance</span><strong>{money(scenario.cashCost)}</strong></div>
    <div className="hypothetical-metrics">{metrics.map(([label, value]) => <div key={label}><span>{label}</span><strong>{value}</strong></div>)}</div>
  </section>;
}

function calculateScenario(scenario: Scenario, dailyRate: number, kmPerDay: number, depreciation: number, deductionRate: number, costs: { operating: number; finance: number }) {
  const gross = dailyRate * scenario.days;
  const revenue = gross * (1 - deductionRate / 100);
  const kilometres = kmPerDay * scenario.days;
  const sharedCosts = (costs.operating + costs.finance) * scenario.days / 30;
  const operatingCost = sharedCosts + kilometres * depreciation;
  const cashCost = sharedCosts;
  return { ...scenario, revenue, operatingCost, cashCost, operatingMargin: revenue ? ((revenue - operatingCost) / revenue) * 100 : 0, cashMargin: revenue ? ((revenue - cashCost) / revenue) * 100 : 0, revenuePerKm: kilometres ? revenue / kilometres : 0, cashPerKm: kilometres ? (revenue - cashCost) / kilometres : 0 };
}

export function HypotheticalsPage({ context }: { context: Context }) {
  const { cars, rentals, expenses, carExpenses, insuranceCostForMonth, automaticLoanBreakdownForMonth, rentalGrossRevenue, rentalRevenue, rentalDistance, insuranceConfigured, isManualFinanceEntry, isManualInterestEntry } = context;
  const [carId, setCarId] = useState(cars[0]?.identification ?? 0);
  const [values, setValues] = useState({ dailyRate: "125", kmPerDay: "100", depreciation: "0.15", deductions: "", usage: "50", variablePerDay: "0", variablePerKm: "0", targetProfit: "1000" });
  const [acquisition, setAcquisition] = useState<AcquisitionDraft>(() => acquisitionDefaults(cars[0]));
  const month = new Date().toISOString().slice(0, 7);
  const car = cars.find((candidate) => candidate.identification === carId) ?? cars[0];
  const assignedRentalHistory = useMemo(() => expandPlanningRentalAssignments(
    rentals,
    new Set(cars.map((vehicle) => vehicle.identification)),
    rentalRevenue,
  ), [rentals, cars, rentalRevenue]);
  const update = (key: string, value: string) => setValues((current) => ({ ...current, [key]: value }));

  const costs = useMemo(() => {
    if (!car) return { operating: 0, finance: 0, financeInterest: 0 };
    const recurring = carExpenses(car.identification).filter((expense) => expense.recurring_monthly);
    const operatingExpenses = recurring.filter((expense) => !expense.category.startsWith("Finance") && expense.treatment !== "loan_principal").reduce((total, expense) => total + num(expense.amount), 0);
    const financeBreakdown = automaticLoanBreakdownForMonth(car, month);
    return { operating: insuranceCostForMonth(car, month) + operatingExpenses, finance: financeBreakdown.payment, financeInterest: financeBreakdown.interest };
  }, [car, month, carExpenses, insuranceCostForMonth, automaticLoanBreakdownForMonth]);

  const historicalDeduction = useMemo(() => {
    const completed = assignedRentalHistory.filter((rental) => rental.vehicle_identification === car?.identification && rental.end_date <= new Date().toISOString().slice(0, 10));
    const gross = completed.reduce((total, rental) => total + rentalGrossRevenue(rental), 0);
    const net = completed.reduce((total, rental) => total + rentalRevenue(rental), 0);
    return gross ? ((gross - net) / gross) * 100 : 0;
  }, [assignedRentalHistory, car, rentalGrossRevenue, rentalRevenue]);

  if (!car) return <div className="empty-state"><h3>Add a vehicle first</h3><p>Hypotheticals use your vehicle costs and depreciation settings.</p></div>;

  const usage = Math.min(100, Math.max(0, num(values.usage)));
  const deductionRate = values.deductions === "" ? historicalDeduction : num(values.deductions);
  const scenarios = [{ label: "3 days", days: 3 }, { label: "1 week", days: 7 }, { label: `1 month · ${((30 * usage) / 100).toFixed(1)} rental days`, days: (30 * usage) / 100 }];
  const results = scenarios.map((scenario) => calculateScenario(scenario, num(values.dailyRate), num(values.kmPerDay), num(values.depreciation), deductionRate, costs));
  const acquisitionResult = calculateAcquisitionScenario({ purchasePriceCents: Math.round(num(acquisition.purchasePrice) * 100),
    downPaymentCents: Math.round(num(acquisition.downPayment) * 100), annualInterestRatePercent: num(acquisition.apr),
    loanTermMonths: num(acquisition.termMonths), monthsHeld: num(acquisition.monthsHeld), expectedSalePriceCents: Math.round(num(acquisition.salePrice) * 100) });
  const channelResult = calculateChannelRevenue({ dailyRateCents: Math.round(num(values.dailyRate) * 100), projectedRentalDays: (30 * usage) / 100,
    platformFeePercent: num(acquisition.platformFee), platformBookingSharePercent: num(acquisition.platformShare) });
  const breakEven = calculateBreakEven({ dailyRateCents: Math.round(num(values.dailyRate) * 100), deductionRatePercent: deductionRate,
    expectedKmPerDay: num(values.kmPerDay), variableCashCostPerDayCents: Math.round(num(values.variablePerDay) * 100),
    variableCashCostPerKmCents: Math.round(num(values.variablePerKm) * 100), depreciationPerKmCents: Math.round(num(values.depreciation) * 100),
    monthlyFixedOperatingCents: Math.round(costs.operating * 100), monthlyFinanceCashCents: Math.round(costs.finance * 100),
    monthlyFinanceInterestCents: Math.round(costs.financeInterest * 100),
    targetMonthlyEconomicProfitCents: Math.round(num(values.targetProfit) * 100), availableVehicleDays: 30, projectedRentalDays: (30 * usage) / 100 });
  const financeForMonth = automaticLoanBreakdownForMonth(car, month);
  const expectedMonthlyRentalDays = 30 * usage / 100;
  const expectedMonthlyOperatingCash = (num(values.dailyRate) * (1 - deductionRate / 100) - num(values.variablePerDay) - num(values.variablePerKm) * num(values.kmPerDay)) * expectedMonthlyRentalDays - costs.operating;
  const expectedMonthlyDepreciation = car.depreciation_model === "declining_balance"
    ? Math.max(0, num(car.current_value) * num(car.annual_decline_rate) / 12)
    : Math.max(0, num(car.depreciation_per_km) * num(values.kmPerDay) * expectedMonthlyRentalDays);
  const monthlyMarketDecline = expectedMonthlyDepreciation;

  if (!car) return <section className="panel"><h2>Profitability hypotheticals</h2><p>Add a vehicle before running rental, financing, or sale scenarios.</p></section>;

  return <>
    <div className="toolbar"><div><h2>Profitability hypotheticals</h2><p>Test rental pricing, utilization, vehicle acquisition, and sale assumptions.</p></div><select aria-label="Scenario vehicle" value={car.identification} onChange={(event) => { const next = cars.find((candidate) => candidate.identification === Number(event.target.value)); setCarId(Number(event.target.value)); setAcquisition(acquisitionDefaults(next)); }}>{cars.map((candidate) => <option key={candidate.identification} value={candidate.identification}>{candidate.name}</option>)}</select></div>
    <div className="panel hypothetical-controls"><Inputs values={values} update={update} historicalDeduction={historicalDeduction} /><div className="note-box"><Calculator size={16} /><span>{usage}% utilization equals about {((30 * usage) / 100).toFixed(1)} rental days per month. Monthly operating costs {money(costs.operating)} · Finance cash payment {money(costs.finance)} · Estimated finance interest {money(costs.financeInterest)} · Historical deduction default {historicalDeduction.toFixed(1)}%</span></div></div>
    <section className="panel" aria-labelledby="break-even-heading"><h3 id="break-even-heading">Monthly break-even · hypothetical only</h3><p>Assumptions: 30 available vehicle days, entered rate/utilization, current monthly recurring operating costs, configured monthly finance payment and interest, and entered per-day/per-km costs. Platform deductions reduce rental revenue; depreciation and finance interest are economic costs, while the full finance payment is a cash cost. Rental days are shown to two decimal places and rates to the nearest cent.</p><div className="metrics">
      <div className="metric-card"><span className="metric-top">Cash-flow break-even</span><strong className="metric-value">{breakEven.cashBreakEvenDays == null ? "Not reachable" : `${breakEven.cashBreakEvenDays} rental days`}</strong><small>Required at the entered rate</small></div>
      <div className="metric-card"><span className="metric-top">Economic break-even</span><strong className="metric-value">{breakEven.economicBreakEvenDays == null ? "Not reachable" : `${breakEven.economicBreakEvenDays} rental days`}</strong><small>Includes depreciation and estimated interest</small></div>
      <div className="metric-card"><span className="metric-top">Cash break-even daily rate</span><strong className="metric-value">{breakEven.cashBreakEvenDailyRateCents == null ? "Not reachable" : money(breakEven.cashBreakEvenDailyRateCents / 100)}</strong><small>At 30 available days</small></div>
      <div className="metric-card"><span className="metric-top">Economic break-even daily rate</span><strong className="metric-value">{breakEven.economicBreakEvenDailyRateCents == null ? "Not reachable" : money(breakEven.economicBreakEvenDailyRateCents / 100)}</strong><small>At 30 available days; includes estimated depreciation</small></div>
      <div className="metric-card"><span className="metric-top">Utilization to break even</span><strong className="metric-value">{breakEven.economicBreakEvenUtilizationPercent == null ? "Not reachable" : `${breakEven.economicBreakEvenUtilizationPercent.toFixed(1)}%`}</strong><small>Economic break-even days ÷ 30 available days</small></div>
      <div className="metric-card"><span className="metric-top">Rental days for target profit</span><strong className="metric-value">{breakEven.targetProfitDays == null ? "Not reachable" : String(breakEven.targetProfitDays)}</strong><small>Target {money(num(values.targetProfit))} monthly economic profit</small></div>
      <div className="metric-card"><span className="metric-top">Economic result at entered utilization</span><strong className={`metric-value ${breakEven.projectedMonthlyEconomicProfitCents >= 0 ? "positive" : "negative"}`}>{money(breakEven.projectedMonthlyEconomicProfitCents / 100)}</strong><small>Hypothetical monthly result</small></div>
      <div className="metric-card"><span className="metric-top">Cash flow at entered utilization</span><strong className={`metric-value ${breakEven.projectedMonthlyCashFlowCents >= 0 ? "positive" : "negative"}`}>{money(breakEven.projectedMonthlyCashFlowCents / 100)}</strong><small>After configured finance payments</small></div>
    </div></section>
    <div className="hypothetical-grid">{results.map((scenario) => <ScenarioCard key={scenario.label} scenario={scenario} />)}</div>
    <BusinessPlanningPanel cars={cars} rentals={rentals} expenses={expenses} availabilityBlocks={context.availabilityBlocks} vehicleLoanLedgers={context.vehicleFinancingLedgers || {}}
      insuranceRecords={context.insuranceRecords||[]} insuranceReimbursementTransactions={context.insuranceReimbursementTransactions||[]}
      dashboardCashData={context.dashboardCashData} rentalRevenue={rentalRevenue} today={context.today()} money={money} selectedVehicleId={car.identification}
      breakEvenAssumptions={{ dailyRate: num(values.dailyRate), deductionRate, kmPerDay: num(values.kmPerDay), variablePerDay: num(values.variablePerDay), variablePerKm: num(values.variablePerKm), depreciationPerKm: num(values.depreciation) }} />
    <CashReservePlanningPanel money={money} />
    <details className="panel hypothetical-controls"><summary>Purchase, sale, and booking-channel scenarios</summary><p className="cell-sub">All results are hypothetical. Acquisition and sale cash figures exclude operating costs, taxes, and transaction fees.</p><div className="form-grid">
      {([["purchasePrice", "Purchase price (CAD)"], ["downPayment", "Down payment (CAD)"], ["apr", "Annual loan rate (%)"], ["termMonths", "Loan term (months)"], ["monthsHeld", "Months until sale"], ["salePrice", "Expected sale price (CAD)"], ["platformShare", "Bookings through platform (%)"], ["platformFee", "Platform fee (%)"]] as const).map(([key, label]) => <label className="field" key={key}><span>{label}</span><NumericInput min={key === "termMonths" ? "1" : "0"} max={key === "apr" || key === "platformShare" || key === "platformFee" ? "100" : key === "termMonths" || key === "monthsHeld" ? "600" : undefined} step={key === "apr" || key === "platformShare" || key === "platformFee" ? "0.1" : "1"} value={acquisition[key]} onChange={(event) => setAcquisition((current) => ({ ...current, [key]: event.target.value }))} /></label>)}
    </div><section className="financial-lines"><div><strong>Acquisition and exit</strong><span>Financed principal</span><b>{money(acquisitionResult.financedPrincipalCents / 100)}</b><span>Scheduled monthly payment</span><b>{money(acquisitionResult.scheduledMonthlyPaymentCents / 100)}</b><span>Interest through sale</span><b>{money(acquisitionResult.interestPaidCents / 100)}</b><span>Loan balance at sale</span><b>{money(acquisitionResult.loanBalanceAtSaleCents / 100)}</b><span>Sale equity after loan payoff</span><b>{money(acquisitionResult.saleEquityCents / 100)}</b></div><div><strong>Cash invested through sale</strong><span>Cash purchase net at sale</span><b>{money(acquisitionResult.cashPurchaseNetAtSaleCents / 100)}</b><span>Financed net at sale</span><b>{money(acquisitionResult.financedNetAtSaleCents / 100)}</b><span>Difference from financing interest</span><b>{money((acquisitionResult.financedNetAtSaleCents - acquisitionResult.cashPurchaseNetAtSaleCents) / 100)}</b></div><div><strong>Booking channel mix · {((30 * usage) / 100).toFixed(1)} rental days</strong><span>All direct net</span><b>{money(channelResult.allDirectNetRevenueCents / 100)}</b><span>All platform net</span><b>{money(channelResult.allPlatformNetRevenueCents / 100)}</b><span>Blended platform fees</span><b>{money(channelResult.platformFeesCents / 100)}</b><span>Blended net revenue</span><b>{money(channelResult.blendedNetRevenueCents / 100)}</b><span>Effective deduction</span><b>{channelResult.effectiveDeductionPercent.toFixed(1)}%</b></div></section>
      <KeepSellPlanner car={car} loanBalanceCents={context.vehiclePerformanceFor(car).loanBalance == null ? null : Math.round(context.vehiclePerformanceFor(car).loanBalance! * 100)} loanBalanceSource={context.vehiclePerformanceFor(car).loanBalanceSource || "Balance source unavailable"} defaults={{ operatingCash: expectedMonthlyOperatingCash, depreciation: expectedMonthlyDepreciation, interest: financeForMonth.interest, principal: financeForMonth.principal, monthlyDecline: monthlyMarketDecline }} money={money} />
    </details>
    <DailyRateTester cars={cars} rentals={assignedRentalHistory} expenses={expenses} rentalGrossRevenue={rentalGrossRevenue} rentalRevenue={rentalRevenue} rentalDistance={rentalDistance} insuranceCostForMonth={insuranceCostForMonth} insuranceConfigured={insuranceConfigured} isManualFinanceEntry={isManualFinanceEntry} automaticFinanceForMonth={automaticLoanBreakdownForMonth} />
  </>;
}
