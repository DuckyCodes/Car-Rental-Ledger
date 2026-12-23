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
import { shouldOpenVehicleFinancialDetails } from "../../carFormOptions";

export function CarForm({
  initial,
  onSave,
  onCancel,
  entities,
}: {
  initial: any;
  onSave: (d: any) => void;
  onCancel: () => void;
  entities: AccountingEntity[];
}) {
  const initialFormState = { ...blankCar, ...initial };
  const [d, setD] = useState(initialFormState);
  const [financialDetailsOpen, setFinancialDetailsOpen] = useState(() =>
    shouldOpenVehicleFinancialDetails(initialFormState, Boolean(initial.identification)),
  );
  useBeforeUnloadGuard(JSON.stringify(d) !== JSON.stringify(initialFormState));
  const set = (k: string, v: any) => setD((p: any) => ({ ...p, [k]: v }));
  return (
    <form
      className="form-grid"
      onSubmit={(e) => {
        e.preventDefault();
        onSave({
          ...d,
          year: num(d.year),
          purchase_price: num(d.purchase_price),
          current_value: num(d.current_value),
          odometer_km: num(d.odometer_km),
          depreciation_per_km: num(d.depreciation_per_km),
          annual_decline_rate: num(d.annual_decline_rate),
          residual_value: num(d.residual_value),
          personal_insurance_monthly: num(d.personal_insurance_monthly),
          commercial_insurance_daily: num(d.commercial_insurance_daily),
          loan_original_amount: num(d.loan_original_amount),
          loan_annual_interest_rate: num(d.loan_annual_interest_rate),
          loan_term_months: num(d.loan_term_months),
          loan_start_date: d.loan_start_date || null,
          loan_current_balance: num(d.loan_current_balance),
          loan_balance_effective_date: d.loan_balance_effective_date || null,
          loan_monthly_payment: num(d.loan_monthly_payment),
          loan_total_interest: num(d.loan_total_interest),
          owner_entity_identification: d.owner_entity_identification ? num(d.owner_entity_identification) : null,
          operating_entity_identification: d.operating_entity_identification ? num(d.operating_entity_identification) : null,
          accounting_review_status: d.owner_entity_identification && d.operating_entity_identification ? "confirmed" : "unassigned",
        });
      }}
    >
      <Field label="Vehicle nickname">
        <input
          required
          value={d.name}
          placeholder="e.g. Model Y - White"
          onChange={(e) => set("name", e.target.value)}
        />
      </Field>
      <Field label="Make / model">
        <input
          value={d.make_model}
          onChange={(e) => set("make_model", e.target.value)}
        />
      </Field>
      <Field label="Trim">
        <input
          value={d.trim || ""}
          placeholder="e.g. Standard RWD"
          onChange={(e) => set("trim", e.target.value)}
        />
      </Field>
      <Field label="Province">
        <input
          value={d.province || ""}
          placeholder="e.g. BC"
          onChange={(e) => set("province", e.target.value.toUpperCase())}
        />
      </Field>
      <Field label="Postal code">
        <input
          value={d.postal_code || ""}
          placeholder="e.g. V6M 1N7"
          onChange={(e) => set("postal_code", e.target.value.toUpperCase())}
        />
      </Field>
      <Field label="Model year">
        <NumericInput
          value={d.year || ""}
          onChange={(e) => set("year", e.target.value)}
        />
      </Field>
      <Field label="Purchase date">
        <input
          type="date"
          value={d.purchase_date || ""}
          onChange={(e) => set("purchase_date", e.target.value)}
        />
      </Field>
      <Field label="Purchase price (CAD)">
        <NumericInput
          min="0"
          step="0.01"
          value={d.purchase_price}
          onChange={(e) => set("purchase_price", e.target.value)}
        />
      </Field>
      <Field label="Legal vehicle owner">
        <select value={d.owner_entity_identification || ""} onChange={(e) => set("owner_entity_identification", e.target.value)}>
          <option value="">Unassigned / needs review</option>
          {entities.map((entity) => <option key={entity.identification} value={entity.identification}>{entity.name}</option>)}
        </select>
      </Field>
      <Field label="Vehicle operating entity">
        <select value={d.operating_entity_identification || ""} onChange={(e) => set("operating_entity_identification", e.target.value)}>
          <option value="">Unassigned / needs review</option>
          {entities.map((entity) => <option key={entity.identification} value={entity.identification}>{entity.name}</option>)}
        </select>
      </Field>
      <div className="field wide">
        <div className="hint-box">
          Current value is tracked through estimated valuations. Add or update
          a valuation after saving the vehicle instead of entering a separate
          current-value number here.
        </div>
      </div>
      <Field label="Current odometer (km)">
        <NumericInput
          min="0"
          value={d.odometer_km}
          onChange={(e) => set("odometer_km", e.target.value)}
        />
      </Field>
      <Field label="Personal insurance per month (CAD)">
        <NumericInput
          min="0"
          step="0.01"
          value={d.personal_insurance_monthly}
          onChange={(e) => set("personal_insurance_monthly", e.target.value)}
        />
      </Field>
      <Field label="Commercial insurance per rental day (CAD)">
        <NumericInput
          min="0"
          step="0.01"
          value={d.commercial_insurance_daily}
          onChange={(e) => set("commercial_insurance_daily", e.target.value)}
        />
      </Field>
      <div className="field wide">
        <details open={financialDetailsOpen} onToggle={(event) => setFinancialDetailsOpen(event.currentTarget.open)}>
          <summary style={{ cursor: "pointer", fontWeight: 600, padding: "8px 0" }}>
            Finance and depreciation (optional)
            <span className="cell-sub">Add loan terms or depreciation estimates</span>
          </summary>
          <div className="form-grid">
      <Field label="Original loan amount (CAD)">
        <NumericInput
          min="0"
          step="0.01"
          value={d.loan_original_amount}
          onChange={(e) => set("loan_original_amount", e.target.value)}
        />
      </Field>
      <Field label="Annual interest rate (%)">
        <NumericInput
          min="0"
          step="0.01"
          value={d.loan_annual_interest_rate}
          onChange={(e) => set("loan_annual_interest_rate", e.target.value)}
        />
      </Field>
      <Field label="Loan term (months)">
        <NumericInput
          min="0"
          step="1"
          value={d.loan_term_months || ""}
          onChange={(e) => set("loan_term_months", e.target.value)}
        />
      </Field>
      <Field label="Loan payment start date">
        <input
          type="date"
          value={d.loan_start_date || ""}
          onChange={(e) => set("loan_start_date", e.target.value)}
        />
      </Field>
      <Field label="Current outstanding loan balance (CAD)">
        <NumericInput
          min="0"
          step="0.01"
          value={d.loan_current_balance ?? ""}
          onChange={(e) => set("loan_current_balance", e.target.value)}
        />
      </Field>
      <Field label="Balance effective date">
        <input
          type="date"
          value={d.loan_balance_effective_date || ""}
          onChange={(e) => set("loan_balance_effective_date", e.target.value)}
        />
      </Field>
      <div className="field wide">
        <div className="hint-box">
          Enter the balance shown by your lender (for example, Scotiabank) and
          the date it was accurate. The confirmed balance becomes the opening
          balance for amortization after that date. Earlier periods keep their
          original schedule and recorded payment splits.
        </div>
      </div>
      <Field label="Monthly loan payment (CAD)">
        <NumericInput
          min="0"
          step="0.01"
          value={d.loan_monthly_payment || ""}
          onChange={(e) => set("loan_monthly_payment", e.target.value)}
        />
      </Field>
      <Field label="Total loan interest (CAD)">
        <NumericInput
          min="0"
          step="0.01"
          value={d.loan_total_interest || ""}
          onChange={(e) => set("loan_total_interest", e.target.value)}
        />
      </Field>
      <div className="field wide">
        <div className="hint-box">
          When the loan amount, term, and start date are entered, principal and
          interest are calculated monthly. A lender total-interest figure
          overrides the APR estimate when no monthly payment is supplied. If you
          enter both a monthly payment and a total-interest figure, the monthly
          payment and APR determine the split. Recorded full payments replace
          that month’s scheduled payment; extra principal is added and lowers
          future interest.
        </div>
      </div>
      <Field label="Depreciation method">
        <select
          value={d.depreciation_model}
          onChange={(e) => set("depreciation_model", e.target.value)}
        >
          <option value="declining_balance">Age-based declining balance</option>
          <option value="mileage">Mileage-based estimate</option>
        </select>
      </Field>
      {d.depreciation_model === "declining_balance" ? (
        <>
          <Field label="Annual decline rate">
            <NumericInput
              min="0"
              max="1"
              step="0.01"
              value={d.annual_decline_rate}
              onChange={(e) => set("annual_decline_rate", e.target.value)}
            />
          </Field>
          <Field label="Residual value (CAD)">
            <NumericInput
              min="0"
              step="0.01"
              value={d.residual_value}
              onChange={(e) => set("residual_value", e.target.value)}
            />
          </Field>
        </>
      ) : (
        <Field label="Estimated depreciation / km (CAD)">
          <NumericInput
            min="0"
            step="0.01"
            value={d.depreciation_per_km}
            onChange={(e) => set("depreciation_per_km", e.target.value)}
          />
        </Field>
      )}
          </div>
        </details>
      </div>
      <Field label="Notes" wide>
        <textarea
          rows={2}
          value={d.notes || ""}
          onChange={(e) => set("notes", e.target.value)}
        />
      </Field>
      <div className="wide">
        <FormActions onCancel={onCancel} submit="Save vehicle" />
      </div>
    </form>
  );
}
