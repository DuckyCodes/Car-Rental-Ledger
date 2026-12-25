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
          loan_amortization_months: num(d.loan_amortization_months),
          loan_payment_day: num(d.loan_payment_day),
          loan_balloon_payment: num(d.loan_balloon_payment),
          loan_contractual_total_interest: num(d.loan_contractual_total_interest),
          loan_contractual_total_repayments: num(d.loan_contractual_total_repayments),
          vehicle_sales_taxes: num(d.vehicle_sales_taxes),
          vehicle_registration_fees: num(d.vehicle_registration_fees),
          vehicle_administration_fees: num(d.vehicle_administration_fees),
          gross_acquisition_outlay: num(d.gross_acquisition_outlay),
          cash_down_payment: num(d.cash_down_payment),
          manufacturer_rebate: num(d.manufacturer_rebate),
          net_acquisition_outlay: num(d.net_acquisition_outlay),
          vin: String(d.vin || "").trim().toUpperCase() || null,
          loan_first_payment_date: d.loan_first_payment_date || null,
          loan_maturity_date: d.loan_maturity_date || null,
          loan_processing_delay_rule: d.loan_processing_delay_rule || "unresolved",
          loan_bank_holidays_json: JSON.stringify(String(d.loan_bank_holidays_json || "[]").split(/[\s,]+/).filter(Boolean).sort()),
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
      <Field label="VIN">
        <input
          value={d.vin || ""}
          maxLength={17}
          pattern="[A-HJ-NPR-Z0-9]{17}"
          title="Enter all 17 VIN characters; I, O and Q are not valid VIN characters."
          placeholder="17 character VIN"
          onChange={(e) => set("vin", e.target.value.toUpperCase())}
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
      <Field label="Sales taxes (CAD)"><NumericInput min="0" step="0.01" value={d.vehicle_sales_taxes || ""} onChange={(e) => set("vehicle_sales_taxes", e.target.value)} /></Field>
      <Field label="Registration fees (CAD)"><NumericInput min="0" step="0.01" value={d.vehicle_registration_fees || ""} onChange={(e) => set("vehicle_registration_fees", e.target.value)} /></Field>
      <Field label="Administration fees (CAD)"><NumericInput min="0" step="0.01" value={d.vehicle_administration_fees || ""} onChange={(e) => set("vehicle_administration_fees", e.target.value)} /></Field>
      <Field label="Gross acquisition outlay (CAD)"><NumericInput min="0" step="0.01" value={d.gross_acquisition_outlay || ""} onChange={(e) => set("gross_acquisition_outlay", e.target.value)} /></Field>
      <Field label="Cash down payment (CAD)"><NumericInput min="0" step="0.01" value={d.cash_down_payment || ""} onChange={(e) => set("cash_down_payment", e.target.value)} /></Field>
      <Field label="Manufacturer rebate (CAD)"><NumericInput min="0" step="0.01" value={d.manufacturer_rebate || ""} onChange={(e) => set("manufacturer_rebate", e.target.value)} /></Field>
      <Field label="Net acquisition outlay (CAD)"><NumericInput min="0" step="0.01" value={d.net_acquisition_outlay || ""} onChange={(e) => set("net_acquisition_outlay", e.target.value)} /></Field>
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
      <Field label="Legacy balance entry (CAD)">
        <NumericInput
          min="0"
          step="0.01"
          value={d.loan_current_balance ?? ""}
          onChange={(e) => set("loan_current_balance", e.target.value)}
        />
      </Field>
      <Field label="Legacy balance date">
        <input
          type="date"
          value={d.loan_balance_effective_date || ""}
          onChange={(e) => set("loan_balance_effective_date", e.target.value)}
        />
      </Field>
      <div className="field wide">
        <div className="hint-box">
          This saves a dated legacy balance entry. It remains unverified until
          you record a statement through the financing ledger's reconciliation
          form. Use that form to retain the statement reference and audit record.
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
      <Field label="Lender"><input value={d.loan_lender || ""} onChange={(e) => set("loan_lender", e.target.value)} /></Field>
      <Field label="Borrower"><input value={d.loan_borrower || ""} onChange={(e) => set("loan_borrower", e.target.value)} /></Field>
      <Field label="Co-borrower"><input value={d.loan_co_borrower || ""} onChange={(e) => set("loan_co_borrower", e.target.value)} /></Field>
      <Field label="Agreement reference"><input value={d.loan_agreement_reference || ""} onChange={(e) => set("loan_agreement_reference", e.target.value)} /></Field>
      <Field label="Rate type"><input value={d.loan_rate_type || ""} onChange={(e) => set("loan_rate_type", e.target.value)} /></Field>
      <Field label="Amortization (months)"><NumericInput min="0" step="1" value={d.loan_amortization_months || ""} onChange={(e) => set("loan_amortization_months", e.target.value)} /></Field>
      <Field label="Payment frequency"><input value={d.loan_payment_frequency || ""} onChange={(e) => set("loan_payment_frequency", e.target.value)} /></Field>
      <Field label="Payment day"><NumericInput min="1" max="31" step="1" value={d.loan_payment_day || ""} onChange={(e) => set("loan_payment_day", e.target.value)} /></Field>
      <Field label="First payment date"><input type="date" value={d.loan_first_payment_date || ""} onChange={(e) => set("loan_first_payment_date", e.target.value)} /></Field>
      <Field label="Maturity date"><input type="date" value={d.loan_maturity_date || ""} onChange={(e) => set("loan_maturity_date", e.target.value)} /></Field>
      <Field label="Balloon payment (CAD)"><NumericInput min="0" step="0.01" value={d.loan_balloon_payment || ""} onChange={(e) => set("loan_balloon_payment", e.target.value)} /></Field>
      <Field label="Contractual total interest (CAD)"><NumericInput min="0" step="0.01" value={d.loan_contractual_total_interest || ""} onChange={(e) => set("loan_contractual_total_interest", e.target.value)} /></Field>
      <Field label="Contractual total repayments (CAD)"><NumericInput min="0" step="0.01" value={d.loan_contractual_total_repayments || ""} onChange={(e) => set("loan_contractual_total_repayments", e.target.value)} /></Field>
      <Field label="Payment bank"><input value={d.loan_payment_bank || ""} onChange={(e) => set("loan_payment_bank", e.target.value)} /></Field>
      <Field label="Interest method"><input value={d.loan_interest_method || ""} onChange={(e) => set("loan_interest_method", e.target.value)} /></Field>
      <Field label="Weekend processing rule"><select value={d.loan_processing_delay_rule || "unresolved"} onChange={(e) => set("loan_processing_delay_rule", e.target.value)}><option value="unresolved">Unresolved (show contractual date)</option><option value="next_business_day">Next configured business day</option></select></Field>
      <Field label="Bank holidays (one YYYY-MM-DD per line)"><textarea value={String(d.loan_bank_holidays_json || "[]").replace(/[\[\]\"]+/g, "").replace(/,/g, "\n")} onChange={(e) => set("loan_bank_holidays_json", e.target.value)} placeholder="Add only lender-applicable dates" /></Field>
      <Field label="Rental use authorization"><input value={d.loan_rental_authorization_status || "unverified"} readOnly /></Field>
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
