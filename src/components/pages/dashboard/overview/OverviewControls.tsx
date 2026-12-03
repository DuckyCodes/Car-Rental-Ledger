import { today } from "../../../../model";
import type { PageContext } from "../OverviewTypes";

export function OverviewControls({ context }: { context: PageContext }) {
  const {
    month,
    allTimeBasis,
    setAllTimeBasis,
    setMonth,
    expenses,
    rentals,
    cars,
    vehicleFilter,
    setVehicleFilter,
  } = context;
  const availableMonths = Array.from(new Set([
    ...expenses.map((expense: any) => String(expense.date || "").slice(0, 7)),
    ...rentals.flatMap((rental: any) => {
      const result: string[] = [];
      const start = new Date(`${rental.start_date}T12:00:00`);
      const end = new Date(`${rental.end_date}T12:00:00`);
      while (start <= end) { result.push(start.toISOString().slice(0, 7)); start.setMonth(start.getMonth() + 1); }
      return result;
    }),
  ])).sort().reverse();
  const currentMonth = today().slice(0, 7);
  const [year, monthNumber] = currentMonth.split("-").map(Number);
  const previousMonth = new Date(Date.UTC(year, monthNumber - 2, 1)).toISOString().slice(0, 7);
  return <div className="toolbar">
    <div><h2>At a glance</h2><p>Track revenue, spending and vehicle economics.</p></div>
    <div className="period-controls">
      <select aria-label="Performance vehicle" value={vehicleFilter} onChange={(event) => setVehicleFilter(event.target.value)}>
        <option value="all">All vehicles</option>
        {cars.map((car: any) => <option key={car.identification} value={car.identification}>{car.name || `${car.make_model} ${car.year || ""}`.trim()}</option>)}
      </select>
      <select value={month} onChange={(event) => setMonth(event.target.value)}>
        <option value={today().slice(0, 7)}>This month</option>
        <option value={previousMonth}>Previous month</option>
        {availableMonths.map((availableMonth) => <option key={availableMonth} value={availableMonth}>{availableMonth}</option>)}
        <option value="all">All time</option>
      </select>
      {month === "all" && <select aria-label="All-time expense period" value={allTimeBasis} onChange={(event) => setAllTimeBasis(event.target.value)}>
        <option value="full-month">Include full current month</option>
        <option value="through-today">Through today (prorated)</option>
      </select>}
    </div>
  </div>;
}
