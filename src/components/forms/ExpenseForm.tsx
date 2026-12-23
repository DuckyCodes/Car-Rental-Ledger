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
import { expenseTreatmentIsConsistent, suggestTreatmentForExpenseCategory } from "../../financialCalculations";
import { shouldOpenExpenseTaxDetails } from "../../expenseFormOptions";

export function ExpenseForm({
  initial,
  cars,
  rentals,
  entities,
  uploadReceipt,
  onSave,
  onCancel,
}: {
  initial: any;
  cars: Car[];
  rentals: Rental[];
  entities: AccountingEntity[];
  uploadReceipt: (f: File) => Promise<{ path: string }>;
  onSave: (d: any) => void;
  onCancel: () => void;
}) {
  const initialFormState = {
    ...blankExpense,
    ...initial,
    treatment: initial.identification ? initial.treatment : suggestTreatmentForExpenseCategory(initial.category || blankExpense.category),
    amount: Math.abs(num(initial.amount)),
    vehicle_identification: initial.vehicle_identification ?? "",
    rental_identification: initial.rental_identification ?? "",
  };
  const [d, setD] = useState(initialFormState);
  const [taxDetailsOpen, setTaxDetailsOpen] = useState(() => shouldOpenExpenseTaxDetails(initialFormState));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const initialAccountingConfirmed = initial.accounting_review_status === "confirmed";
  const [accountingConfirmed, setAccountingConfirmed] = useState(initialAccountingConfirmed);
  useBeforeUnloadGuard(JSON.stringify(d) !== JSON.stringify(initialFormState) || accountingConfirmed !== initialAccountingConfirmed);
  const [classificationConfirmed, setClassificationConfirmed] = useState(false);
  const isInsuranceReimbursement =
    d.category === "Reimbursement — insurance received";
  const isMissedFinancePayment = d.category.toLowerCase().includes("finance payment") && d.category.toLowerCase().includes("missed");
  const suggestedTreatment=suggestTreatmentForExpenseCategory(d.category);
  const classificationMismatch=!expenseTreatmentIsConsistent(d.category,d.treatment);
  const accountingFields = new Set(["category", "treatment", "entity_identification", "vehicle_identification", "rental_identification", "amount", "date", "incurred_date", "tax_amount_cents", "tax_treatment", "input_tax_credit_status", "gst_amount_cents", "pst_amount_cents"]);
  const set = (k: string, v: any) => {
    if (accountingFields.has(k) && String((d as any)[k] ?? "") !== String(v ?? "")) setAccountingConfirmed(false);
    setD((p: any) => ({ ...p, [k]: v }));
  };
  return (
    <form
      className="form-grid"
      onSubmit={(e) => {
        e.preventDefault();
        if(classificationMismatch&&!classificationConfirmed){setErr(`This category suggests ${suggestedTreatment.replace(/_/g," ")}. Correct the treatment or confirm that the current classification is intentional.`);return;}
        if(d.recurring_monthly&&d.recurring_start_date&&d.recurring_end_date&&d.recurring_end_date<d.recurring_start_date){setErr("Recurring end date cannot be earlier than its start date.");return;}
        for (const [label, value] of [["Tax", d.tax_amount_cents], ["GST", d.gst_amount_cents], ["PST", d.pst_amount_cents]] as const) {
          if (value !== "" && value != null && (!Number.isFinite(Number(value)) || Number(value) < 0)) { setErr(`${label} amount must be a non-negative number.`); return; }
        }
        setErr("");
        const editableExpense = { ...d };
        delete editableExpense.created_at;
        delete editableExpense.updated_at;
        delete editableExpense.deleted_at;
        onSave({
          ...editableExpense,
          vehicle_identification:
            d.vehicle_identification === ""
              ? null
              : num(d.vehicle_identification),
          rental_identification:
            d.rental_identification === ""
              ? null
              : num(d.rental_identification),
          amount: isInsuranceReimbursement ? -Math.abs(num(d.amount)) : Math.abs(num(d.amount)),
          recurring_monthly: isInsuranceReimbursement ? 0 : d.recurring_monthly ? 1 : 0,
          treatment: d.treatment,
          entity_identification: d.entity_identification ? num(d.entity_identification) : null,
          vendor: String(d.vendor || ""),
          incurred_date: d.incurred_date || null,
          tax_amount_cents: d.tax_amount_cents === "" || d.tax_amount_cents == null ? null : Math.round(Number(d.tax_amount_cents) * 100),
          tax_treatment: d.tax_treatment || "review",
          input_tax_credit_status:d.input_tax_credit_status||"pending_review",
          gst_amount_cents:d.gst_amount_cents===""||d.gst_amount_cents==null?null:Math.round(Number(d.gst_amount_cents)*100),
          pst_amount_cents:d.pst_amount_cents===""||d.pst_amount_cents==null?null:Math.round(Number(d.pst_amount_cents)*100),
          recurring_start_date:d.recurring_monthly?(d.recurring_start_date||d.date):null,
          recurring_end_date:d.recurring_monthly?(d.recurring_end_date||null):null,
          accounting_review_status: accountingConfirmed && d.entity_identification ? "confirmed" : "unassigned",
        });
      }}
    >
      <Field label="Payment / transaction date">
        <input
          type="date"
          required
          value={d.date}
          onChange={(e) => set("date", e.target.value)}
        />
      </Field>
      <Field label="Incurred date">
        <input type="date" value={d.incurred_date || ""} onChange={(e) => set("incurred_date", e.target.value || null)} />
        <small>The transaction date records payment. The incurred date records when the cost was incurred; accounting accruals use the incurred date when provided.</small>
      </Field>
      <Field label="Amount (CAD)">
        <NumericInput
          required
          min={isMissedFinancePayment ? "0" : "0.01"}
          step="0.01"
          value={d.amount}
          onChange={(e) => set("amount", e.target.value)}
        />
      </Field>
      <Field label="Category">
        <select
          value={d.category}
          onChange={(e) => {
            const category = e.target.value;
            set("category", category);
            if (shouldOpenExpenseTaxDetails({ ...d, category })) setTaxDetailsOpen(true);
            if(d.treatment!=="shareholder_advance")set("treatment",suggestTreatmentForExpenseCategory(category));
            setClassificationConfirmed(false);
          }}
        >
          {categories.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
      </Field>
      {isMissedFinancePayment&&<div className="field wide"><div className="hint-box">Record $0 for a missed installment. The forecast capitalizes that month's unpaid interest into the balance. Lender policies can differ, so verify against the next lender-confirmed balance.</div></div>}
      <Field label="Accounting treatment">
        <select
          value={d.treatment}
          onChange={(e) => {set("treatment", e.target.value);setClassificationConfirmed(false);}}
        >
          <option value="review">Needs breakdown / review</option>
          <option value="operating">Operating expense / interest</option>
          <option value="loan_principal">Loan principal (cash only)</option>
          <option value="capital">Capital asset / improvement</option>
          <option value="shareholder_advance">Shareholder advance / amount receivable</option>
          {isInsuranceReimbursement && (
            <option value="insurance_reimbursement">Insurance reimbursement</option>
          )}
        </select>
      </Field>
      {classificationMismatch&&<div className="field wide"><div className="hint-box"><strong>Classification needs review.</strong> Category “{d.category}” suggests “{suggestedTreatment.replace(/_/g," ") }”. The current “{String(d.treatment||"").replace(/_/g," ") }” classification is preserved. Correct it or explicitly confirm the current treatment before saving.</div><label><input type="checkbox" checked={classificationConfirmed} onChange={e=>setClassificationConfirmed(e.target.checked)}/> I confirm this different accounting treatment is intentional.</label></div>}
      <Field label="Business entity">
        <select value={d.entity_identification || ""} onChange={(e) => set("entity_identification", e.target.value)}>
          <option value="">Unassigned / needs review</option>
          {entities.map((entity) => <option key={entity.identification} value={entity.identification}>{entity.name}</option>)}
        </select>
      </Field>
      <Field label="Vendor">
        <input value={d.vendor || ""} onChange={(e) => set("vendor", e.target.value)} placeholder="Supplier / payee" />
      </Field>
      <div className="field wide">
        <details open={taxDetailsOpen} onToggle={(event) => setTaxDetailsOpen(event.currentTarget.open)}>
          <summary style={{ cursor: "pointer", fontWeight: 600, padding: "8px 0" }}>Tax details</summary>
          <div className="form-grid">
            <Field label="Tax amount (CAD)">
              <NumericInput min="0" step="0.01" value={d.tax_amount_cents == null ? "" : Number(d.tax_amount_cents) / 100} onChange={(e) => set("tax_amount_cents", e.target.value)} />
            </Field>
            <Field label="GST amount (CAD)"><NumericInput min="0" step="0.01" value={d.gst_amount_cents==null?"":Number(d.gst_amount_cents)/100} onChange={e=>set("gst_amount_cents",e.target.value)}/></Field>
            <Field label="PST amount (CAD)"><NumericInput min="0" step="0.01" value={d.pst_amount_cents==null?"":Number(d.pst_amount_cents)/100} onChange={e=>set("pst_amount_cents",e.target.value)}/></Field>
            <Field label="Tax treatment">
              <select value={d.tax_treatment || "review"} onChange={(e) => set("tax_treatment", e.target.value)}>
                <option value="review">Needs accountant review</option>
                <option value="taxable">Taxable sale / purchase</option>
                <option value="exempt">Exempt</option>
                <option value="zero_rated">Zero-rated</option>
                <option value="not_applicable">Not applicable</option>
                <option value="input_tax_credit_review">Potential input tax credit — review</option>
              </select>
            </Field>
            <Field label="Input tax credit status"><select value={d.input_tax_credit_status||"pending_review"} onChange={e=>set("input_tax_credit_status",e.target.value)}><option value="pending_review">Pending review</option><option value="eligible">Eligible</option><option value="not_eligible">Not eligible</option><option value="not_applicable">Not applicable</option></select><small>Tax credit eligibility requires review. The app does not automatically claim credits.</small></Field>
          </div>
        </details>
      </div>
      <Field label="Confirm entity and accounting classification">
        <input type="checkbox" checked={accountingConfirmed} onChange={(e) => setAccountingConfirmed(e.target.checked)} />
        <small>Entity selection does not confirm accounting. Check this only after reviewing the entity and treatment.</small>
      </Field>
      <Field label="Repeats every month">
        <input
          type="checkbox"
          checked={Boolean(d.recurring_monthly)}
          disabled={isInsuranceReimbursement}
          onChange={(e) => set("recurring_monthly", e.target.checked ? 1 : 0)}
        />
      </Field>
      {Boolean(d.recurring_monthly)&&<><div className="field wide"><div className="hint-box">This is a monthly forecast template. It does not create duplicate expense or payment records. The date range controls the months included in forecasts.</div></div><Field label="Recurring start date"><input type="date" required value={d.recurring_start_date||d.date} onChange={e=>set("recurring_start_date",e.target.value)}/></Field><Field label="Recurring end date (optional)"><input type="date" min={d.recurring_start_date||d.date} value={d.recurring_end_date||""} onChange={e=>set("recurring_end_date",e.target.value||null)}/></Field></>}
      <Field label="Vehicle">
        <select
          value={d.vehicle_identification}
          required={
            isInsuranceReimbursement ||
            d.category.toLowerCase().includes("finance payment")
          }
          onChange={(e) => {
            set("vehicle_identification", e.target.value);
            const linkedRental = rentals.find(
              (rental) => rental.identification === num(d.rental_identification),
            );
            if (
              linkedRental &&
              String(linkedRental.vehicle_identification) !== e.target.value
            )
              set("rental_identification", "");
          }}
        >
          <option value="">Unassigned / general</option>
          {cars.map((c) => (
            <option key={c.identification} value={c.identification}>
              {c.name}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Link to rental (optional)">
        <select
          value={d.rental_identification}
          onChange={(e) => {
            set("rental_identification", e.target.value);
            const r = rentals.find(
              (x) => x.identification === num(e.target.value),
            );
            if (r)
              set("vehicle_identification", String(r.vehicle_identification));
          }}
        >
          <option value="">Not linked to a specific rental</option>
          {rentals.map((r) => (
            <option key={r.identification} value={r.identification}>
              #{r.identification} · {r.renter || "Rental"} · {r.start_date}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Description" wide>
        <input
          value={d.description || ""}
          onChange={(e) => set("description", e.target.value)}
          placeholder="e.g. Monthly insurance premium"
        />
      </Field>
      <Field label="Receipt (PDF / JPG / PNG / WEBP)" wide>
        <div className="receipt-upload">
          <label className="upload-button secondary">
            <Upload size={16} />
            {busy
              ? "Uploading…"
              : d.receipt_path
                ? "Replace receipt"
                : "Choose receipt"}
            <input
              type="file"
              accept="application/pdf,image/jpeg,image/png,image/webp"
              disabled={busy}
              onChange={async (e) => {
                const f = e.target.files?.[0];
                if (!f) return;
                setBusy(true);
                setErr("");
                try {
                  const out = await uploadReceipt(f);
                  set("receipt_path", out.path);
                } catch (ex: any) {
                  setErr(ex.message);
                } finally {
                  setBusy(false);
                }
              }}
            />
          </label>
          <span>
            {d.receipt_path
              ? d.receipt_path.split("/").pop()
              : "No file selected"}
          </span>
        </div>
        {err && <small className="form-error">{err}</small>}
      </Field>
      <Field label="Notes" wide>
        <textarea
          rows={2}
          value={d.notes || ""}
          onChange={(e) => set("notes", e.target.value)}
        />
      </Field>
      <div className="wide">
        {err&&<p className="form-error">{err}</p>}
        <div className="hint-box">
          Loan principal reduces a loan liability, interest is an expense, and
          capital purchases are assets. If the corporation pays a personal
          vehicle cost, choose shareholder advance or leave it for review; do
          not classify personal loan principal as a corporate loan payment.
        </div>
        <FormActions onCancel={onCancel} submit="Save expense" />
      </div>
    </form>
  );
}
