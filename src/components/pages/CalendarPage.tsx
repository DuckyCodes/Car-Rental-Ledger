import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { addCalendarDays, addCalendarMonths, bookingSpanInRange, calendarAssignmentDateDescription, calendarRange, findVehiclesAvailableDuring, fleetCalendarRows, rentalFirstVehicleId, shiftRentalSchedule, startOfCalendarWeek } from "../../fleetCalendar";
import { isValidIsoDate } from "../../dateValidation";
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
  const [blocksLoaded, setBlocksLoaded] = useState(false);
  const [availabilityStart, setAvailabilityStart] = useState(todayValue);
  const [availabilityThrough, setAvailabilityThrough] = useState(todayValue);
  const [availabilitySearch, setAvailabilitySearch] = useState<{ start: string; through: string } | null>(null);
  const [availabilitySearchError, setAvailabilitySearchError] = useState("");
  const [rescheduleMode, setRescheduleMode] = useState(false);
  const [rescheduleRental, setRescheduleRental] = useState<Rental | null>(null);
  const [rescheduleError, setRescheduleError] = useState("");
  const [blockDraft, setBlockDraft] = useState<BlockDraft | null>(null);
  const originalBlockDraft = useRef<string | null>(null);
  const [blockError, setBlockError] = useState("");
  const [blockBusy, setBlockBusy] = useState(false);
  const range = view === "two_weeks" ? { start: startOfCalendarWeek(anchor), end: addCalendarDays(startOfCalendarWeek(anchor), 14) } : calendarRange(anchor, view);
  useEffect(() => {
    let active = true;
    api<AvailabilityBlock[]>("/availability-blocks").then((rows) => { if (active) { setBlocks(Array.isArray(rows) ? rows : []); setBlocksLoaded(true); } })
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
  const availabilityResult = availabilitySearch && blocksLoaded ? findVehiclesAvailableDuring({
    cars,
    rentals,
    blocks,
    start: availabilitySearch.start,
    through: availabilitySearch.through,
    cancelledRentalIds: new Set(context.dashboardCashData?.cancelledRentalIds || []),
  }) : null;
  const navigate = (direction: number) => setAnchor((current) => view === "month" ? addCalendarMonths(current, direction) : addCalendarDays(current, direction * (view === "two_weeks" ? 14 : 7)));
  const label = `${days[0]} – ${addCalendarDays(range.end, -1)}`;
  const rescheduleVehicleId = rescheduleRental ? rentalFirstVehicleId(rescheduleRental) : null;
  const searchAvailability = (event: FormEvent) => {
    event.preventDefault();
    setAvailabilitySearchError("");
    if (!isValidIsoDate(availabilityStart) || !isValidIsoDate(availabilityThrough)) {
      setAvailabilitySearchError("Choose valid calendar dates to search vehicle availability.");
      return;
    }
    if (availabilityThrough < availabilityStart) {
      setAvailabilitySearchError("The availability end date must be on or after the start date.");
      return;
    }
    if (!blocksLoaded) {
      setAvailabilitySearchError("Availability blocks are still loading, so available vehicles cannot be confirmed yet.");
      return;
    }
    setAvailabilitySearch({ start: availabilityStart, through: availabilityThrough });
  };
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
  const refreshBlocks = async () => {
    setBlocksLoaded(false);
    const rows = await api<AvailabilityBlock[]>("/availability-blocks");
    setBlocks(Array.isArray(rows) ? rows : []);
    setBlocksLoaded(true);
  };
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
  const selectBooking = (rental: Rental) => {
    if (!rescheduleMode && !rescheduleRental) { openEdit("rental", rental); return; }
    setRescheduleMode(false);
    setRescheduleRental(rental);
    setVehicleFilter(String(rentalFirstVehicleId(rental)));
    setRescheduleError("");
  };
  const cancelReschedule = () => {
    setRescheduleMode(false);
    setRescheduleRental(null);
    setRescheduleError("");
  };
  const chooseCalendarDate = (vehicleId: number, startDate: string) => {
    if (!rescheduleRental) { openNewRental({ vehicle_identification: vehicleId, start_date: startDate, end_date: addCalendarDays(startDate, 1) }); return; }
    if (vehicleId !== rentalFirstVehicleId(rescheduleRental)) {
      setRescheduleError("Choose the new start date on the rental’s first vehicle row. The existing vehicle-switch timeline will move with it.");
      return;
    }
    try {
      const moved = shiftRentalSchedule(rescheduleRental, startDate, new Set(cars.map((car) => car.identification)));
      if (!moved.dayDelta) { setRescheduleError("Choose a different start date to reschedule this rental."); return; }
      const summary = {
        rental_identification: rescheduleRental.identification,
        previous_start_date: rescheduleRental.start_date,
        previous_end_date: rescheduleRental.end_date,
        next_start_date: moved.rental.start_date,
        next_end_date: moved.rental.end_date,
        day_delta: moved.dayDelta,
        previous_assignments: moved.previousAssignments,
        next_assignments: moved.nextAssignments,
      };
      cancelReschedule();
      openEdit("rental", { ...moved.rental, __calendarReschedulePreview: summary });
    } catch (error: any) {
      setRescheduleError(error.message || "Could not build a safe reschedule draft.");
    }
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
      <div className="calendar-controls"><button type="button" className="secondary" onClick={() => setAnchor(todayValue)}>Today</button><button type="button" className="secondary" aria-label="Previous period" onClick={() => navigate(-1)}>‹</button><button type="button" className="secondary" aria-label="Next period" onClick={() => navigate(1)}>›</button><select aria-label="Calendar view" value={view} onChange={(event) => setView(event.target.value as View)}><option value="week">Week</option><option value="two_weeks">2 weeks</option><option value="month">Month</option></select><select aria-label="Filter vehicle" value={vehicleFilter} onChange={(event) => setVehicleFilter(event.target.value)}><option value="all">All vehicles</option>{cars.map((car) => <option key={car.identification} value={car.identification}>{car.name || car.make_model}</option>)}</select><select aria-label="Filter booking status" value={statusFilter} onChange={(event) => setStatusFilter(event.target.value as StatusFilter)}><option value="all">All statuses</option><option value="active">Active</option><option value="upcoming">Upcoming</option><option value="completed">Completed</option></select><button type="button" className="secondary" aria-pressed={rescheduleMode || Boolean(rescheduleRental)} onClick={() => rescheduleMode || rescheduleRental ? cancelReschedule() : (setRescheduleMode(true), setRescheduleError(""))}>{rescheduleMode || rescheduleRental ? "Cancel reschedule" : "Reschedule booking"}</button><button type="button" className="secondary" disabled={!cars.length} onClick={() => openBlockEditor(emptyBlock(vehicleFilter === "all" ? (cars[0]?.identification || 0) : Number(vehicleFilter), todayValue))}>Block time</button></div>
    </div>
    <details className="calendar-availability-search">
      <summary>Find vehicles available for dates</summary>
      <form className="calendar-availability-search-controls" onSubmit={searchAvailability}>
        <label>Available from<input type="date" required value={availabilityStart} onChange={(event) => setAvailabilityStart(event.target.value)} /></label>
        <label>Available through<input type="date" required min={availabilityStart} value={availabilityThrough} onChange={(event) => setAvailabilityThrough(event.target.value)} /></label>
        <button type="submit" className="primary" disabled={!blocksLoaded}>{blocksLoaded ? "Search availability" : "Loading blocks…"}</button>
        {availabilitySearch && <button type="button" className="secondary" onClick={() => { setAvailabilitySearch(null); setAvailabilitySearchError(""); }}>Clear results</button>}
      </form>
      {!blocksLoaded && <p className="calendar-availability-note">Search waits for saved maintenance, cleaning, and personal-use blocks to load.</p>}
      {availabilitySearchError && <p className="error-banner" role="alert">{availabilitySearchError}</p>}
      {availabilityResult && <div className="calendar-availability-results">
        <p role="status">{availabilityResult.availableVehicleIds.length} vehicle{availabilityResult.availableVehicleIds.length === 1 ? "" : "s"} available for every date from {availabilitySearch!.start} through {availabilitySearch!.through}.</p>
        {availabilityResult.invalidRentalIds.length > 0 && <p className="error-banner" role="alert">Availability could not be confirmed because these rentals have invalid assignment history: {availabilityResult.invalidRentalIds.map((id) => `#${id}`).join(", ")}.</p>}
        {availabilityResult.availableVehicleIds.length > 0 && <ul>{availabilityResult.availableVehicleIds.map((identification) => {
          const car = cars.find((item) => item.identification === identification)!;
          return <li key={identification}><span>{car.name || car.make_model}</span><button type="button" className="secondary small" onClick={() => openNewRental({ vehicle_identification: identification, start_date: availabilitySearch!.start, end_date: addCalendarDays(availabilitySearch!.through, 1) })}>Create booking draft</button></li>;
        })}</ul>}
        <p className="calendar-availability-note">Booking drafts use the searched dates as pickup through the day before return. The rental form and server still validate availability before saving.</p>
      </div>}
    </details>
    <p className="calendar-range" aria-live="polite">{label}</p>
    {rescheduleMode && <div className="calendar-reschedule-hint" role="status">Choose the rental booking you want to move. Its complete vehicle timeline and service distances will be preserved.<button type="button" className="secondary small" onClick={cancelReschedule}>Cancel</button></div>}
    {rescheduleRental && <div className="calendar-reschedule-hint" role="status"><span>Rental #{rescheduleRental.identification} ({rescheduleRental.renter || "renter not named"}) currently runs {rescheduleRental.start_date} to {rescheduleRental.end_date}. Choose the new start date in the {cars.find((car) => car.identification === rescheduleVehicleId)?.name || `Vehicle #${rescheduleVehicleId}`} row; all vehicle-switch dates move together.</span><button type="button" className="secondary small" onClick={cancelReschedule}>Cancel</button></div>}
    {rescheduleError && <p className="error-banner" role="alert">{rescheduleError}</p>}
    <p id="calendar-scroll-help" className="calendar-scroll-help">Use the date buttons to start a booking. Scroll horizontally to see later dates on desktop or mobile.</p>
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
    <div className="calendar-scroll" role="region" aria-label="Fleet availability calendar" aria-describedby="calendar-scroll-help" tabIndex={0}><div className="calendar-grid" style={{ display: "grid", gridTemplateColumns: `170px repeat(${days.length}, var(--calendar-day-column-width, 56px))`, gridAutoRows: "minmax(42px, auto)" }}>
      <div className="calendar-vehicle-head">Vehicle</div>{days.map((day) => <time className={`calendar-day-head ${day === todayValue ? "is-today" : ""}`} key={day} dateTime={day} aria-label={new Date(`${day}T12:00:00`).toLocaleDateString(undefined, { weekday: "long", year: "numeric", month: "long", day: "numeric" })}><span>{new Date(`${day}T12:00:00`).toLocaleDateString(undefined, { weekday: "short" })}</span><b>{day.slice(8)}</b></time>)}
      {rows.map(({ car, bookings }, rowIndex) => <CalendarVehicleRow key={car.identification} car={car} rowIndex={rowIndex} bookings={bookings.filter((booking) => statusFilter === "all" || booking.status === statusFilter)} blocks={blocks.filter((block) => block.vehicle_identification === car.identification)} days={days} range={range} selectionMode={rescheduleMode} rescheduleTarget={rescheduleVehicleId === car.identification} rescheduleRentalId={rescheduleRental?.identification} onSelectBooking={selectBooking} onChooseDate={chooseCalendarDate} onSelectBlock={(block) => { const { identification, vehicle_identification, block_type, start_date, end_date, title, notes } = block; openBlockEditor({ identification, vehicle_identification, block_type, start_date, end_date, title, notes }); }} />)}
    </div></div>
    <div className="calendar-legend" aria-label="Calendar legend">{(["active", "upcoming", "completed"] as const).map((status) => <span key={status}><i className={`calendar-status-${status}`} aria-hidden="true" />{status === "active" ? "Active rental" : status === "upcoming" ? "Confirmed / upcoming" : "Completed"}</span>)}{(["maintenance", "cleaning", "personal_use", "other"] as const).map((type) => <span key={type}><i className={`availability-block-swatch availability-block--${type}`} aria-hidden="true" />{type === "personal_use" ? "Personal use" : type[0].toUpperCase() + type.slice(1)}</span>)}<span>Unoccupied cells: available</span></div>
  </section>;
}

function CalendarVehicleRow({ car, bookings, blocks, days, range, rowIndex, selectionMode, rescheduleTarget, rescheduleRentalId, onSelectBooking, onChooseDate, onSelectBlock }: {
  car: Car; bookings: ReturnType<typeof fleetCalendarRows>["rows"][number]["bookings"]; blocks: AvailabilityBlock[]; days: string[]; range: { start: string; end: string }; rowIndex: number;
  selectionMode: boolean; rescheduleTarget: boolean; rescheduleRentalId?: number;
  onSelectBooking: (rental: Rental) => void; onChooseDate: (vehicleId: number, startDate: string) => void; onSelectBlock: (block: AvailabilityBlock) => void;
}) {
  const firstTrack = rowIndex * 2 + 2;
  return <><div className="calendar-vehicle" style={{ gridColumn: 1, gridRow: `${firstTrack} / span 2` }}><strong>{car.name || car.make_model}</strong><small>{car.make_model}</small></div>
    {days.map((day, index) => <button type="button" key={day} disabled={selectionMode || (Boolean(rescheduleRentalId) && !rescheduleTarget)} className={`calendar-cell ${rescheduleTarget ? "calendar-cell--reschedule-target" : ""}`} style={{ gridColumn: index + 2, gridRow: `${firstTrack} / span 2` }} aria-label={rescheduleRentalId ? `Move rental #${rescheduleRentalId} to start on ${day} in ${car.name || car.make_model}` : selectionMode ? `Choose a booking before selecting a new date` : `${car.name || car.make_model} available on ${day}; create booking`} title={rescheduleRentalId ? `Move rental #${rescheduleRentalId} to ${day}` : selectionMode ? "Choose a booking to reschedule first" : `Create a booking for ${car.name || car.make_model} on ${day}`} onClick={() => onChooseDate(car.identification, day)} />)}
    {bookings.map((booking) => {
      const span = bookingSpanInRange(booking.assignment, range);
      if (!span.durationDays) return null;
      const title = `Rental #${booking.rental.identification}, ${booking.rental.renter || "renter not named"}, ${car.name || car.make_model}, ${booking.status}, ${calendarAssignmentDateDescription(booking.rental, booking.assignment)}`;
      const selectionLabel = selectionMode ? `Select rental #${booking.rental.identification} to reschedule` : "Edit rental";
      return <button type="button" key={`${booking.rental.identification}-${booking.assignment.start_date}`} className={`calendar-booking calendar-status-${booking.status}`} style={{ gridRow: firstTrack, gridColumn: `${span.offsetDays + 2} / span ${span.durationDays}` }} title={`${title}; ${selectionLabel}`} aria-label={`${title}; ${selectionLabel}`} onClick={() => onSelectBooking(booking.rental)}><strong>{booking.rental.renter || `Rental #${booking.rental.identification}`}</strong><small>#{booking.rental.identification} · {booking.status}</small></button>;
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
