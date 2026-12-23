import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { addCalendarDays, addCalendarMonths, bookingSpanInRange, calendarRange, fleetCalendarRows, startOfCalendarWeek } from "../../fleetCalendar";
import type { Car, Rental } from "../../model";
import { api } from "../../api";
import "./CalendarPage.css";

type View = "week" | "two_weeks" | "month";
type StatusFilter = "all" | "active" | "upcoming" | "completed";
export type NewCalendarBooking = { vehicle_identification: number; start_date: string; end_date: string };
type BlockType = "maintenance" | "cleaning" | "personal_use" | "other";
type AvailabilityBlock = { identification: number; vehicle_identification: number; block_type: BlockType; start_date: string; end_date: string; title: string; notes: string; status: "active" | "cancelled" };
type BlockDraft = Omit<AvailabilityBlock, "identification" | "status"> & { identification?: number };

const emptyBlock = (vehicleId: number, start: string): BlockDraft => ({ vehicle_identification: vehicleId, block_type: "maintenance", start_date: start, end_date: addCalendarDays(start, 1), title: "", notes: "" });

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
  const [blocks, setBlocks] = useState<AvailabilityBlock[]>([]);
  const [blockDraft, setBlockDraft] = useState<BlockDraft | null>(null);
  const originalBlockDraft = useRef<string | null>(null);
  const [blockError, setBlockError] = useState("");
  const [blockBusy, setBlockBusy] = useState(false);
  const range = view === "two_weeks" ? { start: startOfCalendarWeek(anchor), end: addCalendarDays(startOfCalendarWeek(anchor), 14) } : calendarRange(anchor, view);
  useEffect(() => {
    let active = true;
    api<AvailabilityBlock[]>("/availability-blocks").then((rows) => { if (active) setBlocks(Array.isArray(rows) ? rows : []); })
      .catch((error: Error) => { if (active) setBlockError(`Could not load availability blocks: ${error.message}`); });
    return () => { active = false; };
  }, []);
  const days = useMemo(() => {
    const values: string[] = [];
    for (let date = range.start; date < range.end; date = addCalendarDays(date, 1)) values.push(date);
    return values;
  }, [range.start, range.end]);
  const result = fleetCalendarRows({ cars, rentals, start: range.start, end: range.end, today: todayValue, cancelledRentalIds: new Set(context.dashboardCashData?.cancelledRentalIds || []) });
  const rows = result.rows.filter((row) => vehicleFilter === "all" || String(row.car.identification) === vehicleFilter);
  const navigate = (direction: number) => setAnchor((current) => view === "month" ? addCalendarMonths(current, direction) : addCalendarDays(current, direction * (view === "two_weeks" ? 14 : 7)));
  const label = `${days[0]} – ${addCalendarDays(range.end, -1)}`;
  const openBlockEditor = (next: BlockDraft) => {
    if (blockDraft?.identification && blockDraft.identification === next.identification) return;
    const dirty = blockDraft != null && originalBlockDraft.current !== JSON.stringify(blockDraft);
    if (dirty && !window.confirm("Discard your unsaved availability block changes and switch blocks?")) return;
    originalBlockDraft.current = JSON.stringify(next);
    setBlockDraft(next);
    setBlockError("");
  };
  const closeBlockEditor = () => {
    const dirty = blockDraft != null && originalBlockDraft.current !== JSON.stringify(blockDraft);
    if (dirty && !window.confirm("Discard your unsaved availability block changes?")) return;
    originalBlockDraft.current = null;
    setBlockDraft(null);
  };
  const refreshBlocks = async () => { const rows = await api<AvailabilityBlock[]>("/availability-blocks"); setBlocks(Array.isArray(rows) ? rows : []); };
  const saveBlock = async (event: FormEvent) => {
    event.preventDefault();
    if (!blockDraft) return;
    setBlockBusy(true); setBlockError("");
    const { identification, ...payload } = blockDraft;
    try {
      await api<AvailabilityBlock>(identification ? `/availability-blocks/${identification}` : "/availability-blocks", { method: identification ? "PUT" : "POST", body: JSON.stringify(payload) });
      originalBlockDraft.current = null; setBlockDraft(null); await refreshBlocks();
    } catch (error: any) { setBlockError(error.message || "Could not save availability block"); }
    finally { setBlockBusy(false); }
  };
  const cancelBlock = async () => {
    if (!blockDraft?.identification) return;
    setBlockBusy(true); setBlockError("");
    try {
      const { identification, ...payload } = blockDraft;
      await api<AvailabilityBlock>(`/availability-blocks/${identification}`, { method: "PUT", body: JSON.stringify({ ...payload, status: "cancelled" }) });
      originalBlockDraft.current = null; setBlockDraft(null); await refreshBlocks();
    } catch (error: any) { setBlockError(error.message || "Could not cancel availability block"); }
    finally { setBlockBusy(false); }
  };
  return <section className="panel fleet-calendar" aria-labelledby="fleet-calendar-title">
    <div className="toolbar"><div><h2 id="fleet-calendar-title">Fleet calendar</h2><p>Vehicle rows show only their validated assignment dates. Dates use half-open booking intervals; same-day rentals occupy their service date.</p></div>
      <div className="calendar-controls"><button type="button" className="secondary" onClick={() => setAnchor(todayValue)}>Today</button><button type="button" className="secondary" aria-label="Previous period" onClick={() => navigate(-1)}>‹</button><button type="button" className="secondary" aria-label="Next period" onClick={() => navigate(1)}>›</button><select aria-label="Calendar view" value={view} onChange={(event) => setView(event.target.value as View)}><option value="week">Week</option><option value="two_weeks">2 weeks</option><option value="month">Month</option></select><select aria-label="Filter vehicle" value={vehicleFilter} onChange={(event) => setVehicleFilter(event.target.value)}><option value="all">All vehicles</option>{cars.map((car) => <option key={car.identification} value={car.identification}>{car.name || car.make_model}</option>)}</select><select aria-label="Filter booking status" value={statusFilter} onChange={(event) => setStatusFilter(event.target.value as StatusFilter)}><option value="all">All statuses</option><option value="active">Active</option><option value="upcoming">Upcoming</option><option value="completed">Completed</option></select><button type="button" className="secondary" disabled={!cars.length} onClick={() => openBlockEditor(emptyBlock(vehicleFilter === "all" ? (cars[0]?.identification || 0) : Number(vehicleFilter), todayValue))}>Block time</button></div>
    </div>
    <p className="calendar-range" aria-live="polite">{label}</p>
    <p id="calendar-scroll-help" className="calendar-scroll-help">Use the date buttons to start a booking. On narrow screens, scroll horizontally to see later dates.</p>
    {blockError && <p className="error-banner" role="alert">{blockError}</p>}
    {blockDraft && <form className="calendar-block-form" onSubmit={saveBlock} aria-label={blockDraft.identification ? "Edit availability block" : "Create availability block"}>
      <label>Vehicle<select required value={blockDraft.vehicle_identification} onChange={(event) => setBlockDraft({ ...blockDraft, vehicle_identification: Number(event.target.value) })}>{cars.map((car) => <option key={car.identification} value={car.identification}>{car.name || car.make_model}</option>)}</select></label>
      <label>Block type<select value={blockDraft.block_type} onChange={(event) => setBlockDraft({ ...blockDraft, block_type: event.target.value as BlockType })}><option value="maintenance">Maintenance</option><option value="cleaning">Cleaning</option><option value="personal_use">Personal use</option><option value="other">Other</option></select></label>
      <label>Start date<input required type="date" value={blockDraft.start_date} onChange={(event) => setBlockDraft({ ...blockDraft, start_date: event.target.value })} /></label>
      <label>End date<input required type="date" value={blockDraft.end_date} onChange={(event) => setBlockDraft({ ...blockDraft, end_date: event.target.value })} /></label>
      <label>Title<input value={blockDraft.title} maxLength={120} onChange={(event) => setBlockDraft({ ...blockDraft, title: event.target.value })} placeholder="Optional" /></label>
      <label>Notes<input value={blockDraft.notes} maxLength={500} onChange={(event) => setBlockDraft({ ...blockDraft, notes: event.target.value })} placeholder="Optional" /></label>
      <div className="calendar-block-actions"><button className="primary" disabled={blockBusy}>{blockBusy ? "Saving…" : "Save block"}</button><button type="button" className="secondary" disabled={blockBusy} onClick={closeBlockEditor}>Close</button>{blockDraft.identification && <button type="button" className="secondary" disabled={blockBusy} onClick={cancelBlock}>Cancel block</button>}</div>
    </form>}
    {result.invalidAssignments.length > 0 && <div className="error-banner" role="alert">{result.invalidAssignments.length} booking(s) have invalid vehicle assignments and are not shown. Review them before relying on calendar availability.<ul>{result.invalidAssignments.slice(0, 6).map((item) => <li key={item.rental_identification}>Rental #{item.rental_identification}: {item.reason}</li>)}</ul></div>}
    <div className="calendar-scroll" role="region" aria-label="Fleet availability calendar" aria-describedby="calendar-scroll-help" tabIndex={0}><div className="calendar-grid" style={{ display: "grid", gridTemplateColumns: `170px repeat(${days.length}, minmax(42px, 1fr))`, gridAutoRows: "minmax(42px, auto)" }}>
      <div className="calendar-vehicle-head">Vehicle</div>{days.map((day) => <time className={`calendar-day-head ${day === todayValue ? "is-today" : ""}`} key={day} dateTime={day} aria-label={new Date(`${day}T12:00:00`).toLocaleDateString(undefined, { weekday: "long", year: "numeric", month: "long", day: "numeric" })}><span>{new Date(`${day}T12:00:00`).toLocaleDateString(undefined, { weekday: "short" })}</span><b>{day.slice(8)}</b></time>)}
      {rows.map(({ car, bookings }, rowIndex) => <CalendarVehicleRow key={car.identification} car={car} rowIndex={rowIndex} bookings={bookings.filter((booking) => statusFilter === "all" || booking.status === statusFilter)} blocks={blocks.filter((block) => block.vehicle_identification === car.identification)} days={days} range={range} onSelectBooking={(rental) => openEdit("rental", rental)} onCreateBooking={openNewRental} onSelectBlock={(block) => { const { identification, vehicle_identification, block_type, start_date, end_date, title, notes } = block; openBlockEditor({ identification, vehicle_identification, block_type, start_date, end_date, title, notes }); }} />)}
    </div></div>
    <div className="calendar-legend" aria-label="Calendar legend">{(["active", "upcoming", "completed"] as const).map((status) => <span key={status}><i className={`calendar-status-${status}`} aria-hidden="true" />{status === "active" ? "Active rental" : status === "upcoming" ? "Confirmed / upcoming" : "Completed"}</span>)}{(["maintenance", "cleaning", "personal_use", "other"] as const).map((type) => <span key={type}><i className={`availability-block-swatch availability-block--${type}`} aria-hidden="true" />{type === "personal_use" ? "Personal use" : type[0].toUpperCase() + type.slice(1)}</span>)}<span>Unoccupied cells: available</span></div>
  </section>;
}

function CalendarVehicleRow({ car, bookings, blocks, days, range, rowIndex, onSelectBooking, onCreateBooking, onSelectBlock }: {
  car: Car; bookings: ReturnType<typeof fleetCalendarRows>["rows"][number]["bookings"]; blocks: AvailabilityBlock[]; days: string[]; range: { start: string; end: string }; rowIndex: number;
  onSelectBooking: (rental: Rental) => void; onCreateBooking: (booking: NewCalendarBooking) => void; onSelectBlock: (block: AvailabilityBlock) => void;
}) {
  const firstTrack = rowIndex * 2 + 2;
  return <><div className="calendar-vehicle" style={{ gridColumn: 1, gridRow: `${firstTrack} / span 2` }}><strong>{car.name || car.make_model}</strong><small>{car.make_model}</small></div>
    {days.map((day, index) => <button type="button" key={day} className="calendar-cell" style={{ gridColumn: index + 2, gridRow: `${firstTrack} / span 2` }} aria-label={`${car.name || car.make_model} available on ${day}; create booking`} title={`Create a booking for ${car.name || car.make_model} on ${day}`} onClick={() => onCreateBooking({ vehicle_identification: car.identification, start_date: day, end_date: addCalendarDays(day, 1) })} />)}
    {bookings.map((booking) => {
      const span = bookingSpanInRange(booking.assignment, range);
      if (!span.durationDays) return null;
      const title = `Rental #${booking.rental.identification}, ${booking.rental.renter || "renter not named"}, ${car.name || car.make_model}, ${booking.status}, ${span.start} through ${span.end}`;
      return <button type="button" key={`${booking.rental.identification}-${booking.assignment.start_date}`} className={`calendar-booking calendar-status-${booking.status}`} style={{ gridRow: firstTrack, gridColumn: `${span.offsetDays + 2} / span ${span.durationDays}` }} title={title} aria-label={title} onClick={() => onSelectBooking(booking.rental)}><strong>{booking.rental.renter || `Rental #${booking.rental.identification}`}</strong><small>#{booking.rental.identification} · {booking.status}</small></button>;
    })}
    {blocks.map((block) => {
      const span = bookingSpanInRange({ vehicle_identification: block.vehicle_identification, start_date: block.start_date, end_date: block.end_date }, range);
      if (!span.durationDays) return null;
      const label = block.title || (block.block_type === "personal_use" ? "Personal use" : block.block_type[0].toUpperCase() + block.block_type.slice(1));
      const title = `${label}, ${car.name || car.make_model}, ${span.start} through ${span.end}`;
      return <button type="button" key={block.identification} className={`calendar-block availability-block--${block.block_type}`} style={{ gridRow: firstTrack + 1, gridColumn: `${span.offsetDays + 2} / span ${span.durationDays}` }} title={title} aria-label={`${title}; edit availability block`} onClick={() => onSelectBlock(block)}><strong>{label}</strong></button>;
    })}
  </>;
}
