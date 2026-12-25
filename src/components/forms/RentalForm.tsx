import { useState } from "react";
import { useBeforeUnloadGuard } from "../../hooks/useBeforeUnloadGuard";
import { NumericInput } from "../NumericInput";
import { Upload } from "lucide-react";
import { Field, FormActions } from "../Ui";
import {
  blankCar,
  blankRental,
  blankExpense,
  categories,
  num,
  today,
} from "../../model";
import type { Car, Rental, Expense, Valuation } from "../../model";
import type { AccountingEntity } from "../../model";
import { calculateRentalContractCents } from "../../accountingCore";
import { calculateShortTermPrice } from "../../rentalModels";
import { shouldPersistVehicleAssignments, validateVehicleAssignments, type VehicleAssignment } from "../../rentalAssignments";

const initialAssignments = (initial: any): VehicleAssignment[] => {
  try {
    const parsed = JSON.parse(initial.vehicle_assignments_json || "[]");
    if (Array.isArray(parsed) && parsed.length) return parsed;
  } catch { /* invalid historical data is surfaced below and must be repaired before save */ }
  return [{ vehicle_identification: Number(initial.vehicle_identification || 0), start_date: initial.start_date || today(), end_date: initial.end_date || today() }];
};
const initialAssignmentError = (initial: any) => {
  const raw = initial.vehicle_assignments_json;
  if (raw == null || raw === "" || raw === "[]") return "";
  try { return Array.isArray(JSON.parse(raw)) ? "" : "Saved vehicle assignments are invalid. Rebuild the vehicle timeline before saving."; }
  catch { return "Saved vehicle assignments are malformed. Rebuild the vehicle timeline before saving."; }
};

export function RentalForm({
  initial,
  cars,
  entities,
  saveError,
  onSave,
  onCancel,
}: {
  initial: any;
  cars: Car[];
  entities: AccountingEntity[];
  saveError?: string;
  onSave: (d: any) => void;
  onCancel: () => void;
}) {
  const reschedulePreview = initial.__calendarReschedulePreview;
  const existingRental = Number(initial.identification) > 0;
  const lockExistingAssignments = existingRental && initialAssignmentError(initial) === "";
  const initialFormState = { ...blankRental, ...initial };
  const initialContractAmount =
    initial.contract_amount_cents == null
      ? ""
      : (Number(initial.contract_amount_cents) / 100).toFixed(2);
  const assignmentBaseline = initialAssignments(initial);
  const [d, setD] = useState(initialFormState);
  const [contractAmount, setContractAmount] = useState(initialContractAmount);
  const [contractConfirmed, setContractConfirmed] = useState(initial.contract_amount_cents != null);
  const [assignments, setAssignments] = useState<VehicleAssignment[]>(assignmentBaseline);
  const [assignmentError, setAssignmentError] = useState(() => initialAssignmentError(initial));
  const [assignmentEdited, setAssignmentEdited] = useState(false);
  useBeforeUnloadGuard(JSON.stringify(d) !== JSON.stringify(initialFormState)
    || contractAmount !== initialContractAmount
    || contractConfirmed !== (initial.contract_amount_cents != null)
    || JSON.stringify(assignments) !== JSON.stringify(assignmentBaseline));
  const set = (k: string, v: any) => setD((p: any) => ({ ...p, [k]: v }));
  const rentalDays = Math.max(
    1,
    Math.floor(
      (new Date(`${d.end_date}T12:00:00`).getTime() -
        new Date(`${d.start_date}T12:00:00`).getTime()) /
        86400000,
    ),
  );
  const rentalKilometres =
    num(d.manually_entered_total_kilometres) > 0
      ? num(d.manually_entered_total_kilometres)
      : Math.max(0, num(d.end_km) - num(d.start_km));
  const automaticExtraKmCharge =
    Math.max(
      0,
      rentalKilometres - num(d.included_km_per_day) * rentalDays,
    ) * num(d.extra_km_rate);
  const extraKmCharge = automaticExtraKmCharge + num(d.extra_km_revenue);
  const directDepositDeductions =
    num(d.on_trip_charging_fee) +
    num(d.post_trip_charging_fee) +
    num(d.ticket_fee) +
    num(d.late_fee) +
    num(d.add_on_fee) +
    num(d.drop_off_fee) +
    num(d.damage_fee) +
    num(d.admin_fee) +
    extraKmCharge;
  const depositToReturn = Math.max(
    0,
    num(d.deposit_collected) - (d.rental_type === "monthly" ? 0 : directDepositDeductions),
  );
  return (
    <form
      className="form-grid"
      onSubmit={(e) => {
        e.preventDefault();
        if (assignmentError && !assignmentEdited) return;
        const sortedSwitches = assignments.slice(1).map((item) => ({ ...item })).sort((a, b) => a.start_date.localeCompare(b.start_date));
        const timeline: VehicleAssignment[] = [
          { ...(assignments[0] || {}), vehicle_identification: num(d.vehicle_identification), start_date: d.start_date, end_date: sortedSwitches[0]?.start_date || d.end_date },
          ...sortedSwitches.map((item, index) => ({ ...item, end_date: sortedSwitches[index + 1]?.start_date || d.end_date })),
        ];
        const checked = validateVehicleAssignments(d, timeline, new Set(cars.map((car) => car.identification)));
        if (!checked.valid) { setAssignmentError(checked.error); return; }
        setAssignmentError("");
        const payload = { ...d };
        delete payload.__calendarReschedulePreview;
        onSave({
          ...payload,
          rental_type: d.rental_type || "short_term",
          vehicle_identification: num(d.vehicle_identification),
          vehicle_assignments_json: shouldPersistVehicleAssignments(checked.assignments) ? JSON.stringify(checked.assignments) : "[]",
          start_km: num(d.start_km),
          end_km: num(d.end_km),
          manually_entered_total_kilometres: num(
            d.manually_entered_total_kilometres,
          ),
          commercial_insurance_used: d.commercial_insurance_used ? 1 : 0,
          daily_rate: d.rental_type === "monthly" ? 0 : num(d.daily_rate),
          weekly_rate: num(d.weekly_rate),
          monthly_rate: num(d.monthly_rate),
          included_km_per_month: num(d.included_km_per_month),
          carry_forward_cap_km: num(d.carry_forward_cap_km),
          excess_km_rate: num(d.excess_km_rate),
          billing_due_day: Math.min(28,Math.max(1,num(d.billing_due_day)||1)),
          weekly_discount_percent: num(d.weekly_discount_percent),
          use_weekly_package: d.rental_type === "monthly" ? 0 : Boolean(d.use_weekly_package),
          direct_total_income: d.rental_type === "monthly" ? 0 : num(d.direct_total_income),
          extra_km_rate: d.rental_type === "monthly" ? 0 : num(d.extra_km_rate),
          included_km_per_day: d.rental_type === "monthly" ? 0 : num(d.included_km_per_day),
          extra_km_revenue: d.rental_type === "monthly" ? 0 : num(d.extra_km_revenue),
          turo_gross_income: d.rental_type === "monthly" ? 0 : num(d.turo_gross_income),
          turo_discount: num(d.turo_discount),
          turo_fee: num(d.turo_fee),
          turo_provincial_sales_tax: num(d.turo_provincial_sales_tax),
          turo_goods_services_tax: num(d.turo_goods_services_tax),
          on_trip_charging_fee: num(d.on_trip_charging_fee),
          post_trip_charging_fee: num(d.post_trip_charging_fee),
          ticket_fee: num(d.ticket_fee),
          late_fee: num(d.late_fee),
          add_on_fee: num(d.add_on_fee),
          drop_off_fee: num(d.drop_off_fee),
          other_platform_fee: num(d.other_platform_fee),
          damage_fee: num(d.damage_fee),
          admin_fee: num(d.admin_fee),
          cleaning_fee: num(d.cleaning_fee),
          other_revenue: num(d.other_revenue),
          deposit_collected: num(d.deposit_collected),
          deposit_returned: depositToReturn,
          entity_identification: d.entity_identification ? num(d.entity_identification) : null,
          insurance_arrangement: d.insurance_arrangement || "included",
          insurance_included_in_rent: d.insurance_arrangement === "included" ? 1 : 0,
          insurance_fixed_monthly_contribution_cents: Math.round(num(d.insurance_fixed_monthly_contribution) * 100),
          insurance_actual_cost_passthrough: d.insurance_arrangement === "actual_cost_pass_through" ? 1 : 0,
          fsd_monthly_charge_cents: Math.round(num(d.fsd_monthly_charge) * 100),
          premium_connectivity_monthly_charge_cents: Math.round(num(d.premium_connectivity_monthly_charge) * 100),
          other_recurring_monthly_charge_cents: Math.round(num(d.other_recurring_monthly_charge) * 100),
          contract_amount_cents: contractConfirmed ? Math.round(Number(contractAmount || 0) * 100) : null,
          accounting_review_status: contractConfirmed && d.entity_identification ? "confirmed" : "unassigned",
        });
      }}
    >
      {saveError && <p className="error-banner wide" role="alert">{saveError} Your rental draft is still open; review the conflict or change the schedule before trying again.</p>}
      {reschedulePreview && <section className="calendar-reschedule-preview wide" aria-label="Reschedule preview">
        <strong>Reschedule preview · Rental #{reschedulePreview.rental_identification}</strong>
        <p>{reschedulePreview.previous_start_date}–{reschedulePreview.previous_end_date} moves to {reschedulePreview.next_start_date}–{reschedulePreview.next_end_date} ({reschedulePreview.day_delta > 0 ? `${reschedulePreview.day_delta} days later` : `${Math.abs(reschedulePreview.day_delta)} days earlier`}). Vehicle segments and recorded distances stay attached to their original assignments.</p>
        <div className="table-panel"><table><thead><tr><th>Vehicle</th><th>Current segment</th><th>Proposed segment</th></tr></thead><tbody>{reschedulePreview.previous_assignments.map((assignment: any, index: number) => <tr key={`${assignment.vehicle_identification}-${index}`}><td>{cars.find((car) => car.identification === Number(assignment.vehicle_identification))?.name || `Vehicle #${assignment.vehicle_identification}`}</td><td>{assignment.start_date}–{assignment.end_date}</td><td>{reschedulePreview.next_assignments[index]?.start_date}–{reschedulePreview.next_assignments[index]?.end_date}</td></tr>)}</tbody></table></div>
      </section>}
      {existingRental && <p className="field wide">For an existing booking, use the dedicated Switch vehicle action so availability, rate, payments, and the revised contract balance are previewed together. This form can still update segment odometer and distance readings.</p>}
      <Field label="Vehicle">
        <select
          required
          value={d.vehicle_identification}
          disabled={lockExistingAssignments}
          onChange={(e) => { setAssignmentEdited(true); setAssignmentError(""); set("vehicle_identification", e.target.value); setAssignments((current) => [{ ...(current[0] || {}), vehicle_identification: Number(e.target.value) }, ...current.slice(1)]); }}
        >
          {cars.map((c) => (
            <option key={c.identification} value={c.identification}>
              {c.name}
            </option>
          ))}
        </select>
      </Field>
      <div className="field wide"><div className="section-divider">Vehicle assignment timeline</div><p className="cell-sub">Dates use [start, end): the next vehicle starts on the switch date. Enter actual segment distance or odometer readings when known; blank values remain unknown.</p>
        {assignments.map((assignment, index) => <div className="form-grid" key={`assignment-${index}`}>
          <Field label={index === 0 ? "First vehicle" : `Vehicle ${index + 1}`}><select required value={index === 0 ? d.vehicle_identification : assignment.vehicle_identification} disabled={index === 0 || lockExistingAssignments} onChange={e => setAssignments(current => current.map((row, rowIndex) => rowIndex === index ? { ...row, vehicle_identification: Number(e.target.value) } : row))}>{cars.map(car => <option key={car.identification} value={car.identification}>{car.name}</option>)}</select></Field>
          {index > 0 && <Field label="Vehicle starts on"><input type="date" min={d.start_date} max={d.end_date} required disabled={lockExistingAssignments} value={assignment.start_date} onChange={e => { setAssignmentEdited(true); setAssignmentError(""); setAssignments(current => current.map((row, rowIndex) => rowIndex === index ? { ...row, start_date: e.target.value } : row)); }}/></Field>}
          <Field label="Actual distance for this segment (km; optional)"><NumericInput min="0" step="0.1" value={assignment.kilometres ?? ""} onChange={e => setAssignments(current => current.map((row, rowIndex) => rowIndex === index ? { ...row, kilometres: e.target.value === "" ? null : Number(e.target.value) } : row))}/></Field>
          <Field label="Starting odometer (km; optional)"><NumericInput min="0" step="0.1" value={assignment.start_km ?? ""} onChange={e => setAssignments(current => current.map((row, rowIndex) => rowIndex === index ? { ...row, start_km: e.target.value === "" ? null : Number(e.target.value) } : row))}/></Field>
          <Field label="Ending odometer (km; optional)"><NumericInput min="0" step="0.1" value={assignment.end_km ?? ""} onChange={e => setAssignments(current => current.map((row, rowIndex) => rowIndex === index ? { ...row, end_km: e.target.value === "" ? null : Number(e.target.value) } : row))}/></Field>
          {index > 0 && !lockExistingAssignments && <button type="button" className="secondary" onClick={() => setAssignments(current => current.filter((_, rowIndex) => rowIndex !== index))}>Remove this vehicle segment</button>}
        </div>)}
        {cars.length > 1 && !lockExistingAssignments && <button type="button" className="secondary" onClick={() => { setAssignmentEdited(true); setAssignmentError(""); setAssignments(current => [...current, { vehicle_identification: cars.find(car => car.identification !== Number(current[current.length - 1]?.vehicle_identification))?.identification || cars[0].identification, start_date: "", end_date: d.end_date, start_km: null, end_km: null, kilometres: null }]); }}>Add vehicle switch</button>}
        {assignmentError && <p className="error-banner" role="alert">{assignmentError}</p>}
      </div>
      {d.rental_type !== "monthly" && <Field label="Booking source">
        <select
          value={d.booking_source}
          onChange={(e) => set("booking_source", e.target.value)}
        >
          <option>Direct</option>
          <option>Turo</option>
          <option>Other platform</option>
        </select>
      </Field>}
      <Field label="Rental type"><select value={d.rental_type || "short_term"} onChange={e=>set("rental_type",e.target.value)}><option value="short_term">Daily / weekly booking</option><option value="monthly">Monthly contract</option></select></Field>
      {d.rental_type !== "monthly" ? <Field label="Operating entity">
        <select value={d.entity_identification || ""} onChange={(e) => set("entity_identification", e.target.value)}>
          <option value="">Unassigned / needs review</option>
          {entities.map((entity) => <option key={entity.identification} value={entity.identification}>{entity.name}</option>)}
        </select>
      </Field> : <details className="field wide"><summary>Accounting details (optional)</summary><Field label="Business entity"><select value={d.entity_identification || ""} onChange={(e) => set("entity_identification", e.target.value)}><option value="">Unassigned</option>{entities.map((entity) => <option key={entity.identification} value={entity.identification}>{entity.name}</option>)}</select></Field></details>}
      {d.rental_type !== "monthly" && d.booking_source === "Turo" && (
        <div className="field wide">
          <div className="section-divider">Turo booking details</div>
        </div>
      )}
      {d.rental_type !== "monthly" && d.booking_source === "Turo" && (
        <>
          <Field label="Turo gross trip income (CAD; includes fees, taxes and charging reimbursements)">
            <NumericInput
              min="0"
              step="0.01"
              value={d.turo_gross_income}
              onChange={(e) => set("turo_gross_income", e.target.value)}
            />
          </Field>
          <Field label="Turo discounts (reference only; excluded from totals)">
            <NumericInput
              min="0"
              step="0.01"
              value={d.turo_discount}
              onChange={(e) => set("turo_discount", e.target.value)}
            />
          </Field>
          <Field label="Turo fees (subtracted from trip earnings)">
            <NumericInput
              min="0"
              step="0.01"
              value={d.turo_fee}
              onChange={(e) => set("turo_fee", e.target.value)}
            />
          </Field>
          <Field label="Provincial sales tax (subtracted from trip earnings)">
            <NumericInput
              min="0"
              step="0.01"
              value={d.turo_provincial_sales_tax}
              onChange={(e) => set("turo_provincial_sales_tax", e.target.value)}
            />
          </Field>
          <Field label="Goods and services tax (subtracted from trip earnings)">
            <NumericInput
              min="0"
              step="0.01"
              value={d.turo_goods_services_tax}
              onChange={(e) => set("turo_goods_services_tax", e.target.value)}
            />
          </Field>
          <Field label="On-trip charging reimbursement (subtracted from trip earnings)">
            <NumericInput
              min="0"
              step="0.01"
              value={d.on_trip_charging_fee}
              onChange={(e) => set("on_trip_charging_fee", e.target.value)}
            />
          </Field>
          <Field label="Post-trip charging reimbursement (subtracted from trip earnings)">
            <NumericInput
              min="0"
              step="0.01"
              value={d.post_trip_charging_fee}
              onChange={(e) => set("post_trip_charging_fee", e.target.value)}
            />
          </Field>
          <Field label="Other Turo fees (reference only; excluded from totals)">
            <NumericInput
              min="0"
              step="0.01"
              value={d.other_platform_fee}
              onChange={(e) => set("other_platform_fee", e.target.value)}
            />
          </Field>
        </>
      )}
      {d.rental_type !== "monthly" && d.booking_source === "Direct" && (
        <>
          <div className="field wide"><div className="section-divider">Direct rental income</div></div>
          <Field label="Base direct rental income (CAD; overrides daily income, separately entered fees are added)">
            <NumericInput min="0" step="0.01" value={d.direct_total_income} onChange={(e) => set("direct_total_income", e.target.value)} />
          </Field>
          <div className="field wide"><div className="section-divider">Pass-through reimbursements (excluded from profit)</div></div>
          <Field label="On-trip charging fee (CAD; deducted from deposit)">
            <NumericInput min="0" step="0.01" value={d.on_trip_charging_fee} onChange={(e) => set("on_trip_charging_fee", e.target.value)} />
          </Field>
          <Field label="Post-trip charging fee (CAD; deducted from deposit)">
            <NumericInput min="0" step="0.01" value={d.post_trip_charging_fee} onChange={(e) => set("post_trip_charging_fee", e.target.value)} />
          </Field>
          <Field label="Tickets (CAD; deducted from deposit)">
            <NumericInput min="0" step="0.01" value={d.ticket_fee} onChange={(e) => set("ticket_fee", e.target.value)} />
          </Field>
          <div className="field wide"><div className="section-divider">Income-producing fees (deducted from deposit and included in profit)</div></div>
          <Field label="Late fee (CAD; deducted from deposit)">
            <NumericInput min="0" step="0.01" value={d.late_fee} onChange={(e) => set("late_fee", e.target.value)} />
          </Field>
          <Field label="Add-on fee (CAD; deducted from deposit)">
            <NumericInput min="0" step="0.01" value={d.add_on_fee} onChange={(e) => set("add_on_fee", e.target.value)} />
          </Field>
          <Field label="Drop-off fee (CAD; deducted from deposit)">
            <NumericInput min="0" step="0.01" value={d.drop_off_fee} onChange={(e) => set("drop_off_fee", e.target.value)} />
          </Field>
        </>
      )}
      <Field label="Renter / booking name">
        <input
          value={d.renter || ""}
          onChange={(e) => set("renter", e.target.value)}
          placeholder="Optional"
        />
      </Field>
      <Field label={d.rental_type === "monthly" ? "Contract start date" : "Rental start date"}>
        <input
          type="date"
          required
          value={d.start_date}
          onChange={(e) => set("start_date", e.target.value)}
        />
      </Field>
      <Field label={d.rental_type === "monthly" ? "Contract end date" : "Rental end date"}>
        <input
          type="date"
          required
          min={d.start_date}
          value={d.end_date}
          onChange={(e) => set("end_date", e.target.value)}
        />
      </Field>
      <details className="field wide"><summary>Availability override (administrator only)</summary><input value={d.availability_override_reason||""} onChange={e=>set("availability_override_reason",e.target.value)} placeholder="Leave blank to prevent overlapping reservations"/></details>
      {d.rental_type === "monthly" ? <>
        <div className="field wide"><div className="section-divider">Monthly rental terms</div></div>
        <Field label="Contract status"><input readOnly value={!initial.identification ? "Draft" : d.early_termination_date ? "Terminated" : d.start_date > today() ? "Upcoming" : d.end_date < today() ? "Completed" : "Active"}/></Field>
        <Field label="Monthly contracted price (CAD)"><NumericInput min="0" step="0.01" value={d.monthly_rate||0} onChange={e=>set("monthly_rate",e.target.value)}/></Field>
        <Field label="Included kilometres per contract month"><NumericInput min="0" value={d.included_km_per_month||0} onChange={e=>set("included_km_per_month",e.target.value)}/></Field>
        <Field label="Mileage rollover"><select value={d.carry_forward_policy&&d.carry_forward_policy!=="none"?"enabled":"disabled"} onChange={e=>set("carry_forward_policy",e.target.value==="disabled"?"none":"unlimited")}><option value="disabled">Disabled</option><option value="enabled">Enabled</option></select></Field>
        <Field label="Excess kilometre rate (CAD/km)"><NumericInput min="0" step="0.01" value={d.excess_km_rate||0} onChange={e=>set("excess_km_rate",e.target.value)}/></Field>
        <Field label="FSD monthly charge (CAD)"><NumericInput min="0" step="0.01" value={d.fsd_monthly_charge??(Number(d.fsd_monthly_charge_cents||0)/100)} onChange={e=>set("fsd_monthly_charge",e.target.value)}/></Field>
        <Field label="Premium Connectivity monthly charge (CAD)"><NumericInput min="0" step="0.01" value={d.premium_connectivity_monthly_charge??(Number(d.premium_connectivity_monthly_charge_cents||0)/100)} onChange={e=>set("premium_connectivity_monthly_charge",e.target.value)}/></Field>
        <Field label="Other recurring monthly charges (CAD)"><NumericInput min="0" step="0.01" value={d.other_recurring_monthly_charge??(Number(d.other_recurring_monthly_charge_cents||0)/100)} onChange={e=>set("other_recurring_monthly_charge",e.target.value)}/></Field>
        <div className="field wide"><div className="section-divider">Insurance arrangement</div></div>
        <Field label="How insurance is charged"><select value={d.insurance_arrangement||"included"} onChange={e=>{set("insurance_arrangement",e.target.value);set("insurance_included_in_rent",e.target.value==="included"?1:0);set("insurance_actual_cost_passthrough",e.target.value==="actual_cost_pass_through"?1:0);}}><option value="included">Insurance included in rental price</option><option value="fixed_contribution">Fixed monthly renter contribution</option><option value="actual_cost_pass_through">Actual monthly insurance cost passed through</option></select></Field>
        {d.insurance_arrangement==="fixed_contribution"&&<Field label="Fixed monthly insurance contribution (CAD)"><NumericInput min="0" step="0.01" value={d.insurance_fixed_monthly_contribution??(Number(d.insurance_fixed_monthly_contribution_cents||0)/100)} onChange={e=>set("insurance_fixed_monthly_contribution",e.target.value)}/></Field>}
        {d.insurance_arrangement==="actual_cost_pass_through"&&<Field label="Insurance pass-through terms" wide><textarea rows={2} value={d.insurance_terms||""} onChange={e=>set("insurance_terms",e.target.value)} placeholder="Describe how actual monthly premiums are charged under this contract"/></Field>}
        <div className="field wide"><div className="section-divider">Payment terms</div></div>
        <Field label="Monthly billing date"><NumericInput min="1" max="28" value={d.billing_due_day||1} onChange={e=>set("billing_due_day",e.target.value)}/></Field>
        <Field label="Security deposit collected (CAD)"><NumericInput min="0" step="0.01" value={d.deposit_collected||0} onChange={e=>set("deposit_collected",e.target.value)}/></Field>
        <Field label="Security deposit to return (CAD)"><input readOnly value={depositToReturn.toFixed(2)}/></Field>
        <Field label="Agreed contract total (CAD)"><NumericInput min="0" step="0.01" value={contractAmount} onChange={e=>{setContractAmount(e.target.value);setContractConfirmed(true);}} placeholder="Agreed total for the service period"/></Field>
        <Field label="Confirm contract amount for accounting"><input type="checkbox" checked={contractConfirmed} onChange={e=>setContractConfirmed(e.target.checked)}/></Field>
        <p className="cell-sub wide">Insurance included in rent is not added as separate income. Enter actual insurance premiums as vehicle expenses. Fixed contributions remain a separate contract term; only confirmed contract totals are recognized by the rental accounting workflow.</p>
      </> : <>
        <div className="field wide"><div className="section-divider">Short-term pricing</div></div>
        <Field label="Pricing method"><select value={d.use_weekly_package?"weekly":"daily"} onChange={e=>set("use_weekly_package",e.target.value==="weekly")}><option value="daily">Daily rate</option><option value="weekly">Weekly package</option></select></Field>
        <Field label="Weekly package rate (CAD)"><NumericInput min="0" step="0.01" value={d.weekly_rate||0} onChange={e=>set("weekly_rate",e.target.value)}/></Field>
        <Field label="Multi-day discount (%)"><NumericInput min="0" max="100" step="0.1" value={d.weekly_discount_percent||0} onChange={e=>set("weekly_discount_percent",e.target.value)}/></Field>
        <Field label="Start time"><input type="time" value={d.start_time||""} onChange={e=>set("start_time",e.target.value)}/></Field>
        <Field label="End time"><input type="time" value={d.end_time||""} onChange={e=>set("end_time",e.target.value)}/></Field>
      </>}
      {d.rental_type !== "monthly" && <>
      <Field label="Daily rental income (CAD)">
        <NumericInput
          min="0"
          step="0.01"
          value={d.daily_rate}
          onChange={(e) => set("daily_rate", e.target.value)}
        />
      </Field>
      {d.rental_type !== "monthly" && <div className="field wide hint-box">Estimated base booking price: CAD {calculateShortTermPrice({startDate:d.start_date,endDate:d.end_date,dailyRate:num(d.daily_rate),weeklyRate:num(d.weekly_rate),useWeeklyPackage:Boolean(d.use_weekly_package),weeklyDiscountPercent:num(d.weekly_discount_percent)}).toFixed(2)}. Weekly rates use full seven-day packages and the daily rate for remaining days.</div>}
      <Field label="Included km per rental day">
        <NumericInput
          min="0"
          value={d.included_km_per_day}
          onChange={(e) => set("included_km_per_day", e.target.value)}
        />
      </Field>
      <Field label="Extra km charge (CAD)">
        <NumericInput
          min="0"
          step="0.01"
          value={d.extra_km_rate}
          onChange={(e) => set("extra_km_rate", e.target.value)}
        />
      </Field>
      <Field label="Additional extra-km income (CAD)">
        <NumericInput
          min="0"
          step="0.01"
          value={d.extra_km_revenue}
          onChange={(e) => set("extra_km_revenue", e.target.value)}
        />
      </Field>
      <Field label="Other vehicle income (CAD)">
        <NumericInput
          min="0"
          step="0.01"
          value={d.other_revenue}
          onChange={(e) => set("other_revenue", e.target.value)}
        />
      </Field>
      </>}
      {d.rental_type !== "monthly" && <>
      <Field label="Agreed rental contract total (CAD)">
        <NumericInput min="0" step="0.01" value={contractAmount}
          onChange={(e) => { setContractAmount(e.target.value); setContractConfirmed(true); }}
          placeholder="Enter the agreed amount" />
      </Field>
      <Field label="Confirm this contract amount for accounting">
        <input type="checkbox" checked={contractConfirmed} onChange={(e) => setContractConfirmed(e.target.checked)} />
      </Field>
      <div className="field wide"><div className="hint-box">
        Only a confirmed contract amount and operating entity are posted to accrual accounting. Changes after payments or revenue posting require a dated contract adjustment, preserving the original payment history.
      </div></div>
      </>}
      {d.rental_type !== "monthly" && <>
      <div className="field wide"><div className="section-divider">Additional income-producing fees</div></div>
      <Field label="Damage / scratch fees (CAD; deducted from deposit and included in totals)">
        <NumericInput
          min="0"
          step="0.01"
          value={d.damage_fee}
          onChange={(e) => set("damage_fee", e.target.value)}
        />
      </Field>
      <Field label="Admin fee (CAD; deducted from deposit and included in totals)">
        <NumericInput
          min="0"
          step="0.01"
          value={d.admin_fee}
          onChange={(e) => set("admin_fee", e.target.value)}
        />
      </Field>
      <Field label="Cleaning fees (CAD)">
        <NumericInput
          min="0"
          step="0.01"
          value={d.cleaning_fee}
          onChange={(e) => set("cleaning_fee", e.target.value)}
        />
      </Field>
      <Field label="Security deposit collected (CAD)">
        <NumericInput
          min="0"
          step="0.01"
          value={d.deposit_collected}
          onChange={(e) => set("deposit_collected", e.target.value)}
        />
      </Field>
      <Field label="Security deposit to return (CAD)">
        <input
          type="text"
          readOnly
          value={depositToReturn.toFixed(2)}
        />
      </Field>
      </>}
      <div className="field wide">
        <div className="section-divider">
          Odometer readings (used for vehicle distance and depreciation)
        </div>
      </div>
      <Field label="Starting odometer (km)">
        <NumericInput
          min="0"
          value={d.start_km}
          onChange={(e) => set("start_km", e.target.value)}
        />
      </Field>
      <Field label="Ending odometer (km)">
        <NumericInput
          min="0"
          value={d.end_km}
          onChange={(e) => set("end_km", e.target.value)}
        />
      </Field>
      {d.rental_type !== "monthly" && <Field label="Rental km (manual override)">
        <NumericInput
          min="0"
          value={d.manually_entered_total_kilometres}
          onChange={(e) =>
            set("manually_entered_total_kilometres", e.target.value)
          }
        />
      </Field>}
      <Field label="Commercial insurance used for this rental">
        <input
          type="checkbox"
          checked={Boolean(d.commercial_insurance_used)}
          onChange={(e) =>
            set("commercial_insurance_used", e.target.checked ? 1 : 0)
          }
        />
      </Field>
      <Field label="Notes" wide>
        <textarea
          rows={2}
          value={d.notes || ""}
          onChange={(e) => set("notes", e.target.value)}
        />
      </Field>
      <div className="wide">
        <FormActions onCancel={onCancel} submit="Save rental" />
      </div>
    </form>
  );
}
