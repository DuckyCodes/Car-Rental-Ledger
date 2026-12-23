import { useMemo, useState } from "react";
import { addCalendarDays, addCalendarMonths, bookingSpanInRange, calendarRange, fleetCalendarRows } from "../../fleetCalendar";
import type { Car, Rental } from "../../model";
import "./CalendarPage.css";

type View = "week" | "month";
type StatusFilter = "all" | "active" | "upcoming" | "completed";
export type NewCalendarBooking = { vehicle_identification: number; start_date: string; end_date: string };

type CalendarContext = {
  cars: Car[]; rentals: Rental[]; today: () => string;
  dashboardCashData?: { cancelledRentalIds?: number[] };
  openEdit: (which: string, row: any) => void;
  openNewRental: (draft: NewCalendarBooking) => void;
};

export function CalendarPage({ context }: { context: CalendarContext }) {
  const { cars, rentals, openEdit, openNewRental } = context;
  const todayValue = context.today();
  const [view, setView] = useState<View>("week");
  const [anchor, setAnchor] = useState(todayValue);
  const [vehicleFilter, setVehicleFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const range = calendarRange(anchor, view);
  const days = useMemo(() => {
    const values: string[] = [];
    for (let date = range.start; date < range.end; date = addCalendarDays(date, 1)) values.push(date);
    return values;
  }, [range.start, range.end]);
  const result = fleetCalendarRows({ cars, rentals, start: range.start, end: range.end, today: todayValue, cancelledRentalIds: new Set(context.dashboardCashData?.cancelledRentalIds || []) });
  const rows = result.rows.filter((row) => vehicleFilter === "all" || String(row.car.identification) === vehicleFilter);
  const navigate = (direction: number) => setAnchor((current) => view === "week" ? addCalendarDays(current, direction * 7) : addCalendarMonths(current, direction));
  const label = view === "week" ? `${days[0]} – ${addCalendarDays(days[days.length - 1], 0)}` : `${days[0]} – ${days[days.length - 1]}`;
  return <section className="panel fleet-calendar" aria-labelledby="fleet-calendar-title">
    <div className="toolbar"><div><h2 id="fleet-calendar-title">Fleet calendar</h2><p>Vehicle rows show only their validated assignment dates. Dates use half-open booking intervals; same-day rentals occupy their service date.</p></div>
      <div className="calendar-controls"><button type="button" className="secondary" onClick={() => setAnchor(todayValue)}>Today</button><button type="button" className="secondary" aria-label="Previous period" onClick={() => navigate(-1)}>‹</button><button type="button" className="secondary" aria-label="Next period" onClick={() => navigate(1)}>›</button><select aria-label="Calendar view" value={view} onChange={(event) => setView(event.target.value as View)}><option value="week">Week</option><option value="month">Month</option></select><select aria-label="Filter vehicle" value={vehicleFilter} onChange={(event) => setVehicleFilter(event.target.value)}><option value="all">All vehicles</option>{cars.map((car) => <option key={car.identification} value={car.identification}>{car.name || car.make_model}</option>)}</select><select aria-label="Filter booking status" value={statusFilter} onChange={(event) => setStatusFilter(event.target.value as StatusFilter)}><option value="all">All statuses</option><option value="active">Active</option><option value="upcoming">Upcoming</option><option value="completed">Completed</option></select></div>
    </div>
    <p className="calendar-range" aria-live="polite">{label}</p>
    {result.invalidAssignments.length > 0 && <div className="error-banner" role="alert">{result.invalidAssignments.length} booking(s) have invalid vehicle assignments and are not shown. Review them before relying on calendar availability.<ul>{result.invalidAssignments.slice(0, 6).map((item) => <li key={item.rental_identification}>Rental #{item.rental_identification}: {item.reason}</li>)}</ul></div>}
    <div className="calendar-scroll"><div className="calendar-grid" style={{ display: "grid", gridTemplateColumns: `170px repeat(${days.length}, minmax(42px, 1fr))`, gridAutoRows: "minmax(42px, auto)" }} role="grid" aria-label="Fleet availability calendar">
      <div className="calendar-vehicle-head" role="columnheader">Vehicle</div>{days.map((day) => <div className={`calendar-day-head ${day === todayValue ? "is-today" : ""}`} key={day} role="columnheader"><span>{new Date(`${day}T12:00:00`).toLocaleDateString(undefined, { weekday: "short" })}</span><b>{day.slice(8)}</b></div>)}
      {rows.map(({ car, bookings }, rowIndex) => <CalendarVehicleRow key={car.identification} car={car} rowIndex={rowIndex} bookings={bookings.filter((booking) => statusFilter === "all" || booking.status === statusFilter)} days={days} range={range} onSelectBooking={(rental) => openEdit("rental", rental)} onCreateBooking={openNewRental} />)}
    </div></div>
    <div className="calendar-legend" aria-label="Booking status legend">{(["active", "upcoming", "completed"] as const).map((status) => <span key={status}><i className={`calendar-status-${status}`} aria-hidden="true" />{status === "active" ? "Active rental" : status === "upcoming" ? "Confirmed / upcoming" : "Completed"}</span>)}<span>Unoccupied cells: available</span></div>
  </section>;
}

function CalendarVehicleRow({ car, bookings, days, range, rowIndex, onSelectBooking, onCreateBooking }: {
  car: Car; bookings: ReturnType<typeof fleetCalendarRows>["rows"][number]["bookings"]; days: string[]; range: { start: string; end: string }; rowIndex: number;
  onSelectBooking: (rental: Rental) => void; onCreateBooking: (booking: NewCalendarBooking) => void;
}) {
  return <><div className="calendar-vehicle" role="rowheader" style={{ gridColumn: 1, gridRow: rowIndex + 2 }}><strong>{car.name || car.make_model}</strong><small>{car.make_model}</small></div>
    {days.map((day, index) => <button type="button" key={day} className="calendar-cell" style={{ gridColumn: index + 2, gridRow: rowIndex + 2 }} aria-label={`${car.name || car.make_model} available on ${day}; create booking`} title={`Create a booking for ${car.name || car.make_model} on ${day}`} onClick={() => onCreateBooking({ vehicle_identification: car.identification, start_date: day, end_date: addCalendarDays(day, 1) })} />)}
    {bookings.map((booking) => {
      const span = bookingSpanInRange(booking.assignment, range);
      if (!span.durationDays) return null;
      const title = `Rental #${booking.rental.identification}, ${booking.rental.renter || "renter not named"}, ${car.name || car.make_model}, ${booking.status}, ${span.start} through ${span.end}`;
      return <button type="button" key={`${booking.rental.identification}-${booking.assignment.start_date}`} className={`calendar-booking calendar-status-${booking.status}`} style={{ gridRow: rowIndex + 2, gridColumn: `${span.offsetDays + 2} / span ${span.durationDays}` }} title={title} aria-label={title} onClick={() => onSelectBooking(booking.rental)}><strong>{booking.rental.renter || `Rental #${booking.rental.identification}`}</strong><small>#{booking.rental.identification} · {booking.status}</small></button>;
    })}
  </>;
}
