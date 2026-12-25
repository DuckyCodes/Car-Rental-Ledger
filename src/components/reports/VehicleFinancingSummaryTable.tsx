import { money, num } from "../../model";
import type { Car, VehicleFinancingLedger, VehiclePerformance } from "../../model";

export function VehicleFinancingSummaryTable({
  cars,
  performanceFor,
  ledgers,
}: {
  cars: Car[];
  performanceFor: (car: Car) => VehiclePerformance;
  ledgers: Record<number, VehicleFinancingLedger>;
}) {
  if (!cars.length) return <p className="empty-inline">No vehicles to report.</p>;
  return <div className="table-wrap" role="region" aria-label="Per-vehicle financing and profitability" tabIndex={0}>
    <table><thead><tr>
      <th>Vehicle / VIN</th><th>Purchase price</th><th>Acquisition costs</th><th>Original principal</th>
      <th>Estimated outstanding principal</th><th>Monthly payment</th><th>Posted principal paid (selected period)</th>
      <th>Posted interest paid (selected period)</th><th>Legacy finance expenses awaiting reconciliation</th><th>Remaining scheduled payments</th><th>Maturity</th>
      <th>Rental revenue</th><th>Operating expenses</th><th>Cash-flow proxy (estimate)</th><th>Estimated accounting result</th>
    </tr></thead><tbody>{cars.map((car) => {
      const performance = performanceFor(car);
      const ledger = ledgers[car.identification];
      const postedPrincipal = performance.principal;
      const postedInterest = performance.interestPaid;
      const legacyFinanceAmount = (ledger?.legacy_expenses || []).reduce((sum, expense) => sum + Math.abs(num(expense.amount)), 0);
      const acquisitionCosts = num(car.vehicle_sales_taxes) + num(car.vehicle_registration_fees) + num(car.vehicle_administration_fees);
      return <tr key={car.identification}>
        <td><strong>{car.name}</strong><small className="cell-sub">{car.vin || "VIN not entered"}</small></td>
        <td>{money(num(car.purchase_price))}</td><td>{money(acquisitionCosts)}</td><td>{money(num(car.loan_original_amount))}</td>
        <td>{performance.loanBalance == null ? "Unavailable" : money(performance.loanBalance)}<small className="cell-sub">{performance.loanBalanceSource || "Balance source unavailable"}</small></td>
        <td>{money(num(car.loan_monthly_payment))}</td><td>{money(postedPrincipal)}</td><td>{money(postedInterest)}</td><td>{money(legacyFinanceAmount)}<small className="cell-sub">Not counted as posted</small></td>
        <td>{money(performance.remainingLoanPayments)}</td><td>{car.loan_maturity_date || "—"}</td>
        <td>{money(performance.revenue)}</td><td>{money(performance.operatingCosts)}</td><td>{money(performance.cashFlow)}</td><td>{money(performance.estimatedProfit)}</td>
      </tr>;
    })}</tbody></table>
    <p className="cell-sub">Principal is a financing outflow and is excluded from accounting result. Posted principal and interest include only posted loan transactions and posted principal/interest expense payments. Cash-flow proxy uses earned rental revenue and incurred operating costs, not actual rental receipts or expense payments; use fleet cash flow for posted business-account cash.</p>
  </div>;
}
