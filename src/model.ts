import { dateInTimeZone } from "./businessDate";

export type DepreciationModel = "mileage" | "declining_balance";
export type Car = {
  identification: number;
  name: string;
  make_model: string;
  trim: string;
  province: string;
  postal_code: string;
  vin?: string | null;
  year: number;
  purchase_date: string;
  purchase_price: number;
  current_value: number;
  odometer_km: number;
  depreciation_per_km: number;
  depreciation_model: DepreciationModel;
  annual_decline_rate: number;
  residual_value: number;
  personal_insurance_monthly: number;
  commercial_insurance_daily: number;
  loan_original_amount: number;
  loan_annual_interest_rate: number;
  loan_term_months: number;
  loan_start_date: string | null;
  loan_first_payment_date?: string | null;
  loan_payment_frequency?: string | null;
  loan_current_balance: number;
  loan_balance_effective_date: string | null;
  loan_monthly_payment: number;
  loan_total_interest: number;
  loan_lender?: string;
  loan_borrower?: string;
  loan_co_borrower?: string;
  loan_agreement_reference?: string;
  loan_rate_type?: string;
  loan_amortization_months?: number;
  loan_payment_day?: number;
  loan_maturity_date?: string | null;
  loan_balloon_payment?: number;
  loan_contractual_total_interest?: number;
  loan_contractual_total_repayments?: number;
  loan_payment_bank?: string;
  loan_interest_method?: string;
  loan_processing_delay_rule?: "unresolved" | "next_business_day";
  loan_bank_holidays_json?: string;
  loan_rental_authorization_status?: string;
  vehicle_sales_taxes?: number;
  vehicle_registration_fees?: number;
  vehicle_administration_fees?: number;
  gross_acquisition_outlay?: number;
  cash_down_payment?: number;
  manufacturer_rebate?: number;
  net_acquisition_outlay?: number;
  notes: string;
  owner_entity_identification?: number | null;
  operating_entity_identification?: number | null;
  accounting_review_status?: string;
};
export type VehicleLoanTransaction = {
  identification: number;
  vehicle_identification: number;
  transaction_date: string;
  transaction_type: "scheduled_payment" | "extra_principal" | "payoff" | "adjustment";
  principal_cents: number;
  interest_cents: number;
  fees_cents: number;
  expense_identification: number | null;
  funding_source?: "business_account" | "shareholder" | "unknown";
  status: "pending" | "posted" | "void";
  payment_reference: string;
  notes: string;
  idempotency_key: string;
};
export type VehicleFinancingLedger = {
  transactions: VehicleLoanTransaction[];
  legacy_expenses: { identification: number; date: string; category: string; description: string; amount: number; treatment: string }[];
  reconciliations: { identification: number; vehicle_identification: number; effective_date: string; balance_cents: number; source_reference: string; notes: string }[];
  documents: { identification: number; vin: string; lender: string; agreement_reference: string; document_sha256: string; filename: string; revision_number: number }[];
  revisions: { identification: number; revision_number: number; action: string; previous_payload: string | null; new_payload: string; reason: string; created_at: string }[];
};
export type Rental = {
  identification: number;
  rental_type?: "monthly" | "short_term";
  vehicle_identification: number;
  vehicle_assignments_json?: string;
  booking_source: string;
  renter: string;
  start_date: string;
  end_date: string;
  start_km: number;
  end_km: number;
  manually_entered_total_kilometres: number;
  commercial_insurance_used: number;
  daily_rate: number;
  direct_total_income: number;
  extra_km_rate: number;
  included_km_per_day: number;
  extra_km_revenue: number;
  turo_gross_income: number;
  turo_discount: number;
  turo_fee: number;
  turo_provincial_sales_tax: number;
  turo_goods_services_tax: number;
  on_trip_charging_fee: number;
  post_trip_charging_fee: number;
  ticket_fee: number;
  late_fee: number;
  add_on_fee: number;
  drop_off_fee: number;
  other_platform_fee: number;
  damage_fee: number;
  admin_fee: number;
  cleaning_fee: number;
  other_revenue: number;
  deposit_collected: number;
  deposit_returned: number;
  notes: string;
  entity_identification?: number | null;
  contract_amount_cents?: number | null;
  weekly_rate?: number;
  monthly_rate?: number;
  included_km_per_month?: number;
  carry_forward_policy?: "none" | "unlimited" | "capped";
  carry_forward_cap_km?: number;
  excess_km_rate?: number;
  billing_frequency?: "monthly" | "weekly" | "one_time";
  insurance_responsibility?: "owner" | "renter" | "shared";
  insurance_arrangement?: "included" | "fixed_contribution" | "actual_cost_pass_through";
  insurance_included_in_rent?: number | boolean;
  insurance_fixed_monthly_contribution_cents?: number;
  insurance_actual_cost_passthrough?: number | boolean;
  insurance_terms?: string;
  fsd_monthly_charge_cents?: number;
  premium_connectivity_monthly_charge_cents?: number;
  other_recurring_monthly_charge_cents?: number;
  start_time?: string;
  end_time?: string;
  weekly_discount_percent?: number;
  use_weekly_package?: number | boolean;
  accounting_review_status?: string;
  revenue_allocation_method?: "calendar_month" | "service_days";
};
export type VehiclePerformance = {
  car: Car;
  bookings: number;
  revenue: number;
  otherRentalIncome: number;
  completedRevenue: number;
  operatingCosts: number;
  operatingProfit: number;
  operatingMargin: number;
  financingInterest: number;
  completedOperatingProfit: number;
  completedOperatingMargin: number;
  cashExpenses: number;
  insuranceReimbursements: number;
  principal: number;
  principalPaid: number;
  interestPaid: number;
  feesPaid: number;
  loanBalance: number | null;
  loanBalanceSource?: string;
  remainingLoanPayments: number;
  cashFlow: number;
  cashFlowMargin: number;
  completedCashFlow: number;
  completedCashFlowMargin: number;
  rentalKm: number;
  estimatedRentalKm: number;
  rentalDays: number;
  completedRentalDays: number;
  bookedDaysPercentage: number;
  averageRentalRevenue: number;
  averageKilometres: number;
  averageRevenuePerRentalDay: number;
  averageDailyKilometres: number;
  averageBookingLength: number;
  revenuePerKilometre: number;
  currentOdometer: number;
  depreciation: number;
  completedDepreciation: number;
  completedNetIncome: number;
  estimatedProfit: number;
  profitMargin: number;
  utilization: number;
  averageRevenuePerDay: number;
};
export type Expense = {
  identification: number;
  vehicle_identification: number | null;
  rental_identification: number | null;
  date: string;
  category: string;
  description: string;
  amount: number;
  treatment: string;
  recurring_monthly: number;
  receipt_path: string;
  notes: string;
  entity_identification?: number | null;
  account_identification?: number | null;
  vendor?: string;
  incurred_date?: string | null;
  tax_amount_cents?: number | null;
  tax_treatment?: string;
  input_tax_credit_status?: "pending_review" | "eligible" | "not_eligible" | "not_applicable";
  gst_amount_cents?: number | null;
  pst_amount_cents?: number | null;
  recurring_start_date?: string | null;
  recurring_end_date?: string | null;
  accounting_review_status?: string;
};
export type AccountingEntity = {
  identification: number;
  name: string;
  entity_type: "corporation" | "shareholder" | "other";
  active: number;
};
export type FleetAvailabilityBlock = {
  identification: number;
  vehicle_identification: number;
  block_type: "maintenance" | "cleaning" | "personal_use" | "other";
  start_date: string;
  end_date: string;
  title: string;
  notes: string;
  status: "active" | "cancelled";
  created_at?: string;
  updated_at?: string;
};
export type Valuation = {
  identification: number;
  vehicle_identification: number;
  date: string;
  odometer_km: number;
  market_value: number;
  notes: string;
};
export type PublicMarketEstimate = {
  marketValue: number;
  annualDepreciationRate: number;
  projectedValues: { years: number; value: number }[];
  comparableCount: number;
  comparables: { name: string; price: number; kilometres: number; url: string }[];
  asOf: string;
  sourceUrl: string;
  sourceName: string;
  trendSourceUrl: string;
  trendDescription: string;
  postalCode: string;
  province: string;
  referenceSources: { name: string; url: string; purpose: string }[];
};
export type Tab =
  | "Overview"
  | "Cars"
  | "Rentals"
  | "Calendar"
  | "Expenses"
  | "Valuations"
  | "Reports"
  | "Accounting"
  | "Hypotheticals";
export const API = "/api";
export const today = () => dateInTimeZone(new Date());
export const money = (n: number) =>
  new Intl.NumberFormat("en-CA", {
    style: "currency",
    currency: "CAD",
    maximumFractionDigits: 2,
  }).format(n || 0);
export const num = (v: any) => Number(v) || 0;
export const dateDiff = (a: string, b: string) =>
  Math.max(
    1,
    Math.floor(
      (new Date(b + "T12:00:00").getTime() -
        new Date(a + "T12:00:00").getTime()) /
        86400000,
    ),
  );
export const monthKey = (s: string) => String(s || "").slice(0, 7);
export const monthsBetween = (start: string, end: string) => {
  const months: string[] = [];
  const cursor = new Date(`${monthKey(start)}-01T12:00:00`);
  const last = new Date(`${monthKey(end)}-01T12:00:00`);
  if (Number.isNaN(cursor.getTime()) || Number.isNaN(last.getTime())) return months;
  while (cursor <= last) {
    months.push(`${cursor.getFullYear()}-${String(cursor.getMonth() + 1).padStart(2, "0")}`);
    cursor.setMonth(cursor.getMonth() + 1);
  }
  return months;
};
export const blankCar = {
  name: "",
  make_model: "Tesla Model Y",
  trim: "Standard RWD",
  province: "BC",
  postal_code: "V6M 1N7",
  vin: null,
  year: new Date().getFullYear(),
  purchase_date: today(),
  purchase_price: 0,
  current_value: 0,
  odometer_km: 0,
  depreciation_model: "declining_balance" as DepreciationModel,
  depreciation_per_km: 0.15,
  annual_decline_rate: 0.2,
  residual_value: 0,
  personal_insurance_monthly: 0,
  commercial_insurance_daily: 0,
  loan_original_amount: 0,
  loan_annual_interest_rate: 0,
  loan_term_months: 0,
  loan_start_date: "",
  loan_current_balance: 0,
  loan_balance_effective_date: "",
  loan_monthly_payment: 0,
  loan_total_interest: 0,
  loan_lender: "",
  loan_borrower: "",
  loan_co_borrower: "",
  loan_agreement_reference: "",
  loan_rate_type: "",
  loan_amortization_months: 0,
  loan_payment_frequency: "",
  loan_payment_day: 0,
  loan_first_payment_date: "",
  loan_maturity_date: "",
  loan_balloon_payment: 0,
  loan_contractual_total_interest: 0,
  loan_contractual_total_repayments: 0,
  loan_payment_bank: "",
  loan_interest_method: "",
  loan_processing_delay_rule: "unresolved" as const,
  loan_bank_holidays_json: "[]",
  loan_rental_authorization_status: "unverified",
  vehicle_sales_taxes: 0,
  vehicle_registration_fees: 0,
  vehicle_administration_fees: 0,
  gross_acquisition_outlay: 0,
  cash_down_payment: 0,
  manufacturer_rebate: 0,
  net_acquisition_outlay: 0,
  notes: "",
};
export const blankRental = {
  rental_type: "short_term" as const,
  vehicle_identification: 0,
  booking_source: "Direct",
  renter: "",
  start_date: today(),
  end_date: today(),
  start_km: 0,
  end_km: 0,
  manually_entered_total_kilometres: 0,
  commercial_insurance_used: 0,
  daily_rate: 0,
  weekly_rate: 0,
  monthly_rate: 0,
  included_km_per_month: 0,
  carry_forward_policy: "none" as const,
  carry_forward_cap_km: 0,
  excess_km_rate: 0,
  billing_frequency: "monthly" as const,
  insurance_responsibility: "owner" as const,
  insurance_arrangement: "included" as const,
  insurance_included_in_rent: 1,
  insurance_fixed_monthly_contribution_cents: 0,
  insurance_actual_cost_passthrough: 0,
  insurance_terms: "",
  fsd_monthly_charge_cents: 0,
  premium_connectivity_monthly_charge_cents: 0,
  other_recurring_monthly_charge_cents: 0,
  start_time: "",
  end_time: "",
  weekly_discount_percent: 0,
  direct_total_income: 0,
  extra_km_rate: 0.5,
  included_km_per_day: 200,
  extra_km_revenue: 0,
  turo_gross_income: 0,
  turo_discount: 0,
  turo_fee: 0,
  turo_provincial_sales_tax: 0,
  turo_goods_services_tax: 0,
  on_trip_charging_fee: 0,
  post_trip_charging_fee: 0,
  ticket_fee: 0,
  late_fee: 0,
  add_on_fee: 0,
  drop_off_fee: 0,
  other_platform_fee: 0,
  damage_fee: 0,
  admin_fee: 0,
  cleaning_fee: 0,
  other_revenue: 0,
  deposit_collected: 0,
  deposit_returned: 0,
  notes: "",
};
export const blankExpense = {
  vehicle_identification: "",
  rental_identification: "",
  date: today(),
  category: "Insurance — fixed",
  description: "",
  amount: 0,
  treatment: "operating",
  recurring_monthly: 0,
  recurring_start_date: "",
  recurring_end_date: "",
  input_tax_credit_status: "pending_review" as const,
  gst_amount_cents: null as number | null,
  pst_amount_cents: null as number | null,
  receipt_path: "",
  notes: "",
};
export const categories = [
  "Insurance — fixed",
  "Reimbursement — insurance received",
  "Finance payment — full payment",
  "Finance payment — principal",
  "Extra finance payment — principal",
  "Finance payment — interest",
  "Finance payment — missed / deferment",
  "Registration & licensing — fixed",
  "Parking / storage — fixed",
  "Charging / fuel",
  "Maintenance & repairs",
  "Tires",
  "Cleaning / detailing",
  "Parking & tolls",
  "Payment processing",
  "Supplies",
  "Damage / scratch repair",
  "Admin / service costs",
  "Other monthly expense",
  "Capital purchase / improvement",
];
