import { money, num } from "../../model";
import type { Car } from "../../model";
import { vehicleEquityValue } from "../../reportPeriodRange";

export function VehicleEquityTable({ cars, loanBalanceFor, loanBalanceSourceFor }: { cars: Car[]; loanBalanceFor: (car: Car) => number | null; loanBalanceSourceFor?: (car: Car) => string }) {
  if (cars.length === 0) return <p className="empty-inline">Add a vehicle to view equity estimates.</p>;
  return <div className="vehicle-performance-table-wrap"><table className="vehicle-performance-table">
    <thead><tr><th>Vehicle</th><th>Current market value</th><th>Outstanding principal / balance source</th><th>Estimated equity</th></tr></thead>
    <tbody>{cars.map((car) => {
      const marketValue = num(car.current_value) > 0 ? num(car.current_value) : null;
      const debtKnown = num(car.loan_original_amount) > 0 || num(car.loan_current_balance) > 0 || Boolean(car.loan_balance_effective_date);
      const outstandingPrincipal = debtKnown ? loanBalanceFor(car) : null;
      const equity = vehicleEquityValue(marketValue, outstandingPrincipal);
      const label = car.name || `${car.make_model} ${car.year || ""}`.trim();
      return <tr key={car.identification}>
        <td><strong>{label}</strong></td>
        <td>{marketValue == null ? "Unavailable" : money(marketValue)}</td>
        <td>{outstandingPrincipal == null ? "Unavailable" : money(outstandingPrincipal)}{loanBalanceSourceFor && <small className="cell-sub">{loanBalanceSourceFor(car)}</small>}</td>
        <td className={equity == null ? "muted" : equity >= 0 ? "positive" : "negative"}>{equity == null ? "Unavailable" : money(equity)}</td>
      </tr>;
    })}</tbody>
  </table></div>;
}
