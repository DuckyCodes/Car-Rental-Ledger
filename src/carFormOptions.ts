type VehicleFinancialOptions = Record<string, unknown>;

const financialFields = [
  "loan_original_amount",
  "loan_annual_interest_rate",
  "loan_term_months",
  "loan_start_date",
  "loan_current_balance",
  "loan_balance_effective_date",
  "loan_monthly_payment",
  "loan_total_interest",
  "annual_decline_rate",
  "residual_value",
  "depreciation_per_km",
] as const;

const blankDefaults: Record<(typeof financialFields)[number], unknown> = {
  loan_original_amount: 0,
  loan_annual_interest_rate: 0,
  loan_term_months: 0,
  loan_start_date: "",
  loan_current_balance: 0,
  loan_balance_effective_date: "",
  loan_monthly_payment: 0,
  loan_total_interest: 0,
  annual_decline_rate: 0.2,
  residual_value: 0,
  depreciation_per_km: 0.15,
};

export function shouldOpenVehicleFinancialDetails(vehicle: VehicleFinancialOptions, isExistingVehicle = false): boolean {
  if (isExistingVehicle) return true;
  if (vehicle.depreciation_model && vehicle.depreciation_model !== "declining_balance") return true;
  return financialFields.some((field) => {
    const value = vehicle[field];
    return value !== undefined && value !== null && value !== "" && String(value) !== String(blankDefaults[field]);
  });
}
