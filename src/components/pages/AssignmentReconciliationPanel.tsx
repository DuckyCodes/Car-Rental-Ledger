import { useMemo, useState } from "react";
import { Modal } from "../Ui";
import { api } from "../../api";
import type { Car, Rental } from "../../model";

type Assignment = {
  vehicle_identification: number;
  start_date: string;
  end_date: string;
  kilometres?: number | null;
  start_km?: number | null;
  end_km?: number | null;
};

export type Preview = {
  current_assignments: Assignment[];
  proposed_assignments: Assignment[];
  by_month: { month: string; vehicle_identification: number | null; current_revenue_cents: number; target_revenue_cents: number; delta_cents: number }[];
  linked_expense_assignments: { expense_identification: number; service_date: string; current_vehicle_identification: number | null; target_vehicle_identification: number | null }[];
  expense_by_month: { month: string; expense_identification: number; account_code: string; vehicle_identification: number | null; current_expense_cents: number; target_expense_cents: number; delta_cents: number }[];
  blockers: string[];
  preview_hash: string;
};

const readAssignments = (rental: Rental): Assignment[] => {
  try {
    const saved = JSON.parse(rental.vehicle_assignments_json || "[]");
    if (Array.isArray(saved) && saved.length) return saved;
  } catch { /* Use the legacy single vehicle fields below. */ }
  return [{ vehicle_identification: rental.vehicle_identification, start_date: rental.start_date, end_date: rental.end_date }];
};

const money = (cents: number) => new Intl.NumberFormat(undefined, { style: "currency", currency: "CAD" }).format(cents / 100);
const shiftDate = (date: string, days: number) => {
  const value = new Date(`${date}T00:00:00.000Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
};

export function AssignmentReconciliationPanel({ rental, cars, onClose, onChanged }: { rental: Rental; cars: Car[]; onClose: () => void; onChanged: () => Promise<void> | void }) {
  const original = useMemo(() => readAssignments(rental), [rental]);
  const [segments, setSegments] = useState<Assignment[]>(() => original.map((row) => ({ ...row })));
  const [preview, setPreview] = useState<Preview | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [idempotencyKey, setIdempotencyKey] = useState("");
  const lastValidSwitchDate = shiftDate(rental.end_date, -1);
  const lastSegmentStart = segments[segments.length - 1]?.start_date || "";
  const canAddSwitch = rental.start_date < lastValidSwitchDate && Boolean(lastSegmentStart) && lastSegmentStart < lastValidSwitchDate;
  const carName = (id: number | null) => id == null ? "Unassigned" : cars.find((car) => car.identification === id)?.name || `Vehicle #${id}`;
  const timelineJson = () => JSON.stringify(segments.map((row, index) => ({
    ...row,
    start_date: index === 0 ? rental.start_date : row.start_date,
    end_date: index + 1 < segments.length ? segments[index + 1].start_date : rental.end_date,
  })));
  const changeSegments = (next: Assignment[]) => { setSegments(next); setPreview(null); setIdempotencyKey(""); setError(""); };
  const runPreview = async () => {
    setBusy(true); setError("");
    try {
      const result = await api<Preview>(`/rentals/${rental.identification}/assignment-reconciliation/preview`, { method: "POST", body: JSON.stringify({ vehicle_assignments_json: timelineJson() }) });
      setPreview(result); setIdempotencyKey("");
    } catch (e: any) { setError(e.message); setPreview(null); }
    finally { setBusy(false); }
  };
  const decide = async (decision: "approve" | "reject") => {
    if (!preview || reason.trim().length < 8) return;
    const key = idempotencyKey || `rental-assignment-${rental.identification}-${crypto.randomUUID()}`;
    setIdempotencyKey(key); setBusy(true); setError("");
    try {
      await api(`/rentals/${rental.identification}/assignment-reconciliation/decision`, { method: "POST", body: JSON.stringify({ decision, vehicle_assignments_json: timelineJson(), preview_hash: preview.preview_hash, idempotency_key: key, reason: reason.trim() }) });
      await onChanged();
      onClose();
    } catch (e: any) { setError(e.message); }
    finally { setBusy(false); }
  };
  return <Modal title={`Correct rental vehicle attribution · Rental #${rental.identification}`} onClose={onClose}>
    <div className="form-grid">
      <p className="wide">Use this workflow when saved vehicle handoff dates were wrong. Preview shows the revenue and linked expense changes by vehicle before approval. Approval adds balanced corrections and keeps original journal entries unchanged.</p>
      <div className="wide">
        <div className="section-divider">Proposed vehicle timeline</div>
        {segments.map((segment, index) => <div className="form-grid" key={`reconciliation-${index}`}>
          <label>Vehicle<select value={segment.vehicle_identification} onChange={(event) => changeSegments(segments.map((row, i) => i === index ? { ...row, vehicle_identification: Number(event.target.value) } : row))}>{cars.map((car) => <option key={car.identification} value={car.identification}>{car.name}</option>)}</select></label>
          {index > 0 && <label>Switch date<input type="date" min={shiftDate(rental.start_date, 1)} max={lastValidSwitchDate} value={segment.start_date} onChange={(event) => changeSegments(segments.map((row, i) => i === index ? { ...row, start_date: event.target.value } : row))}/></label>}
          {index > 0 && <button type="button" className="secondary" onClick={() => changeSegments(segments.filter((_, i) => i !== index))}>Remove switch</button>}
        </div>)}
        {cars.length > 1 && canAddSwitch && <button type="button" className="secondary" onClick={() => changeSegments([...segments, { vehicle_identification: cars.find((car) => car.identification !== segments[segments.length - 1]?.vehicle_identification)?.identification || cars[0].identification, start_date: "", end_date: rental.end_date }])}>Add vehicle switch</button>}
      </div>
      <div className="wide"><button type="button" className="primary" disabled={busy} onClick={runPreview}>{busy ? "Working…" : "Preview financial changes"}</button></div>
      {preview && <section className="panel wide" aria-live="polite">
        <h3>Monthly vehicle revenue impact</h3>
        <p>Current and proposed revenue are shown by vehicle. Each month must net to $0.00 for this correction to be approved.</p>
        {preview.blockers.length > 0 && <div className="error-banner" role="alert"><strong>Approval is blocked</strong><ul>{preview.blockers.map((blocker, index) => <li key={index}>{blocker}</li>)}</ul></div>}
        <div className="table-panel"><table><thead><tr><th>Month</th><th>Vehicle</th><th>Current</th><th>Proposed</th><th>Change</th></tr></thead><tbody>{preview.by_month.map((row, index) => <tr key={`${row.month}-${row.vehicle_identification}-${index}`}><td>{row.month}</td><td>{carName(row.vehicle_identification)}</td><td>{money(row.current_revenue_cents)}</td><td>{money(row.target_revenue_cents)}</td><td className={row.delta_cents < 0 ? "negative" : row.delta_cents > 0 ? "positive" : ""}>{row.delta_cents > 0 ? "+" : ""}{money(row.delta_cents)}</td></tr>)}</tbody></table></div>
        {preview.by_month.length === 0 && <p>No posted vehicle revenue changes were found. The timeline may still be corrected if there are no blockers.</p>}
        <h3>Linked expense vehicle attribution</h3>
        {preview.linked_expense_assignments.length > 0 ? <div className="table-panel"><table><thead><tr><th>Expense</th><th>Service date</th><th>Current vehicle</th><th>Proposed vehicle</th></tr></thead><tbody>{preview.linked_expense_assignments.map((row) => <tr key={row.expense_identification}><td>#{row.expense_identification}</td><td>{row.service_date || "No date"}</td><td>{carName(row.current_vehicle_identification)}</td><td>{carName(row.target_vehicle_identification)}</td></tr>)}</tbody></table></div> : <p>No linked expenses.</p>}
        <h3>Monthly P&amp;L expense impact</h3>
        {preview.expense_by_month.length > 0 ? <div className="table-panel"><table><thead><tr><th>Booked month</th><th>Expense</th><th>Account</th><th>Vehicle</th><th>Current</th><th>Proposed</th><th>Change</th></tr></thead><tbody>{preview.expense_by_month.map((row, index) => <tr key={`${row.expense_identification}-${row.month}-${row.account_code}-${row.vehicle_identification}-${index}`}><td>{row.month}</td><td>#{row.expense_identification}</td><td>{row.account_code}</td><td>{carName(row.vehicle_identification)}</td><td>{money(row.current_expense_cents)}</td><td>{money(row.target_expense_cents)}</td><td className={row.delta_cents < 0 ? "negative" : row.delta_cents > 0 ? "positive" : ""}>{row.delta_cents > 0 ? "+" : ""}{money(row.delta_cents)}</td></tr>)}</tbody></table></div> : <p>No posted supported P&amp;L expense changes were found.</p>}
      </section>}
      <label className="wide">Reason for decision<textarea required minLength={8} value={reason} onChange={(event) => { setReason(event.target.value); setIdempotencyKey(""); }} placeholder="Explain the corrected handoff date or why the proposed correction is rejected"/></label>
      {error && <p className="error-banner wide" role="alert">{error}{error.includes("changed after preview") || error.includes("409") ? " Run a fresh preview before deciding." : ""}</p>}
      <div className="wide"><button type="button" className="primary" disabled={busy || !preview || preview.blockers.length > 0 || reason.trim().length < 8} onClick={() => decide("approve")}>Approve revenue and expense correction</button><button type="button" className="secondary" disabled={busy || !preview || reason.trim().length < 8} onClick={() => decide("reject")}>Reject proposal</button></div>
    </div>
  </Modal>;
}
