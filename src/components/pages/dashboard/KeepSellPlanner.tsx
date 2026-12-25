import { useEffect, useState } from "react";
import { NumericInput } from "../../NumericInput";
import type { Car } from "../../../model";
import { calculateKeepSellScenario } from "../../../scenarioPlanning";

type Draft = { horizon: string; saleCost: string; operatingCash: string; depreciation: string; interest: string; principal: string; monthlyDecline: string; replacementDownPayment: string; replacementOperatingCash: string; replacementDepreciation: string; replacementInterest: string; replacementPrincipal: string; replacementFutureValue: string; replacementLoanBalance: string };
const keyFor = (id: number) => `rental-ledger:keep-sell:v1:${id}`;
const cents = (value: string) => value.trim() === "" || !Number.isFinite(Number(value)) ? null : Math.round(Number(value) * 100);
const initialDraft = (car: Car, defaults: { operatingCash: number; depreciation: number; interest: number; principal: number; monthlyDecline: number }): Draft => ({
  horizon: "24", saleCost: "5", operatingCash: defaults.operatingCash.toFixed(2), depreciation: defaults.depreciation.toFixed(2), interest: defaults.interest.toFixed(2), principal: defaults.principal.toFixed(2), monthlyDecline: defaults.monthlyDecline.toFixed(2),
  replacementDownPayment: "", replacementOperatingCash: "", replacementDepreciation: "", replacementInterest: "", replacementPrincipal: "", replacementFutureValue: "", replacementLoanBalance: "",
});

export function KeepSellPlanner({ car, defaults, money, loanBalanceCents, loanBalanceSource }: { car: Car; defaults: { operatingCash: number; depreciation: number; interest: number; principal: number; monthlyDecline: number }; money: (amount: number) => string; loanBalanceCents: number | null; loanBalanceSource: string }) {
  const [draft, setDraft] = useState<Draft>(() => {
    try { const raw = window.localStorage.getItem(keyFor(car.identification)); return raw ? { ...initialDraft(car, defaults), ...JSON.parse(raw) } : initialDraft(car, defaults); }
    catch { return initialDraft(car, defaults); }
  });
  useEffect(() => {
    try { const raw = window.localStorage.getItem(keyFor(car.identification)); setDraft(raw ? { ...initialDraft(car, defaults), ...JSON.parse(raw) } : initialDraft(car, defaults)); }
    catch { setDraft(initialDraft(car, defaults)); }
  }, [car.identification]);
  const update = (key: keyof Draft, value: string) => setDraft(current => {
    const next = { ...current, [key]: value };
    try { window.localStorage.setItem(keyFor(car.identification), JSON.stringify(next)); } catch { /* Forecast still works for this session. */ }
    return next;
  });
  const model = calculateKeepSellScenario({
    currentMarketValueCents: Math.round(Number(car.current_value || 0) * 100), currentLoanBalanceCents: loanBalanceCents,
    sellingCostPercent: Number(draft.saleCost), monthlyOperatingCashBeforeFinancingCents: cents(draft.operatingCash), monthlyDepreciationCents: cents(draft.depreciation),
    monthlyLoanInterestCents: cents(draft.interest), monthlyPrincipalPaydownCents: cents(draft.principal), horizonMonths: Number(draft.horizon), monthlyMarketValueDeclineCents: cents(draft.monthlyDecline),
    replacementDownPaymentCents: cents(draft.replacementDownPayment), replacementMonthlyOperatingCashBeforeFinancingCents: cents(draft.replacementOperatingCash),
    replacementMonthlyDepreciationCents: cents(draft.replacementDepreciation), replacementMonthlyLoanInterestCents: cents(draft.replacementInterest),
    replacementMonthlyPrincipalPaydownCents: cents(draft.replacementPrincipal), replacementFutureMarketValueCents: cents(draft.replacementFutureValue), replacementLoanBalanceAtHorizonCents: cents(draft.replacementLoanBalance),
  });
  const fields: [keyof Draft, string, string, string?][] = [
    ["horizon", "Comparison horizon (months)", "1"], ["saleCost", "Selling costs (%)", "0.1"], ["operatingCash", "Expected monthly operating cash before financing (CAD)", "0.01"],
    ["depreciation", "Monthly depreciation (CAD)", "0.01"], ["interest", "Monthly loan interest (CAD)", "0.01"], ["principal", "Monthly loan principal paid (CAD)", "0.01"], ["monthlyDecline", "Expected monthly market-value decline (CAD)", "0.01"],
  ];
  const replacementFields: [keyof Draft, string, string][] = [["replacementDownPayment", "Replacement down payment (CAD)", "0.01"], ["replacementOperatingCash", "Replacement monthly operating cash before financing (CAD)", "0.01"], ["replacementDepreciation", "Replacement monthly depreciation (CAD)", "0.01"], ["replacementInterest", "Replacement monthly loan interest (CAD)", "0.01"], ["replacementPrincipal", "Replacement monthly principal paid (CAD)", "0.01"], ["replacementFutureValue", "Replacement value at horizon (CAD)", "0.01"], ["replacementLoanBalance", "Replacement loan balance at horizon (CAD)", "0.01"]];
  const value = (amount: number | null) => amount == null ? "Unavailable" : money(amount / 100);
  return <details className="planning-reserve-details keep-sell-planner"><summary>Keep, sell, or replace · {car.name}</summary>
    <p>Uses current vehicle value and loan balance plus the assumptions below. Balance source: {loanBalanceSource}. Profit, cash flow, sale proceeds, and terminal wealth stay separate; this is an estimate, not a booked transaction.</p>
    <div className="form-grid">{fields.map(([key, label, step]) => <label className="field" key={key}><span>{label}</span><NumericInput min={key === "operatingCash" ? undefined : "0"} step={step} value={draft[key]} onChange={event => update(key, event.target.value)} /></label>)}</div>
    <div className="planning-scenario-results"><div><strong>Sell now</strong><span>Net proceeds after loan and selling costs</span><b>{value(model.sellNowNetProceedsCents)}</b><span>Return on current equity</span><b>{model.sellNowReturnOnCurrentEquityPercent == null ? "Unavailable" : `${model.sellNowReturnOnCurrentEquityPercent.toFixed(1)}%`}</b></div>
      <div><strong>Keep for {draft.horizon || "—"} months</strong><span>Operating profit</span><b>{value(model.keepHorizonOperatingProfitCents)}</b><span>Cash flow after interest and principal</span><b>{value(model.keepHorizonCashFlowCents)}</b><span>Net sale proceeds at horizon</span><b>{value(model.sellLaterNetProceedsCents)}</b><span>Total value at horizon</span><b>{value(model.keepTotalValueAtHorizonCents)}</b></div>
      <div><strong>Keep vs sell now</strong><span>Estimated advantage of keeping</span><b>{value(model.keepAdvantageVsSellNowCents)}</b><span>Return on current equity</span><b>{model.keepReturnOnCurrentEquityPercent == null ? "Unavailable" : `${model.keepReturnOnCurrentEquityPercent.toFixed(1)}%`}</b></div></div>
    <details><summary>Compare replacement assumptions</summary><div className="form-grid">{replacementFields.map(([key, label, step]) => <label className="field" key={key}><span>{label}</span><NumericInput min="0" step={step} value={draft[key]} onChange={event => update(key, event.target.value)} /></label>)}</div><div className="planning-scenario-results"><div><strong>Replacement</strong><span>Operating profit</span><b>{value(model.replacementOperatingProfitCents)}</b><span>Terminal equity</span><b>{value(model.replacementTerminalEquityCents)}</b><span>Total value at horizon</span><b>{value(model.replacementTotalValueAtHorizonCents)}</b><span>Return on current equity</span><b>{model.replacementReturnOnCurrentEquityPercent == null ? "Unavailable" : `${model.replacementReturnOnCurrentEquityPercent.toFixed(1)}%`}</b></div></div></details>
    <small>Assumptions save in this browser and do not alter SQLite or accounting records.</small>
  </details>;
}
