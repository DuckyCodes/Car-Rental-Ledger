import { dateDiff, money, num, today } from "../../model";
import type { Car, Expense, Rental } from "../../model";
import { isInsuranceExpense, isInsuranceReimbursement } from "../../financialCalculations";
import { hasPotentiallyDuplicateInsuranceExpenseRecords } from "../../insurancePlanning";

type CalculationDetails = {
  title: string;
  definition: string;
  formula: string;
  items: { label: string; value: string }[];
};

export type VehicleReportMileageReview = {
  rental_identification: number;
  vehicle_identification: number;
  source_kilometres: number;
  assigned_kilometres: number;
  discrepancy_kilometres: number;
  vehicle_segment_kilometres: number;
  vehicle_segment_estimated: boolean;
};

export function vehicleReportMileageSummary(
  rentals: Rental[],
  distanceForPeriod: (rental: Rental) => number,
  reviews: VehicleReportMileageReview[] = [],
): { totalKm: number; recordedKm: number; estimatedKm: number; mismatchRows: VehicleReportMileageReview[] } {
  const totalKm = rentals.reduce((sum, rental) => sum + distanceForPeriod(rental), 0);
  const estimatedKm = rentals.reduce((sum, rental) =>
    sum + ((rental as Rental & { mileageEstimated?: boolean }).mileageEstimated ? distanceForPeriod(rental) : 0), 0);
  return {
    totalKm,
    recordedKm: Math.max(0, totalKm - estimatedKm),
    estimatedKm,
    mismatchRows: reviews,
  };
}

type Props = {
  cars: Car[];
  rentals: Rental[];
  expenses: Expense[];
  month: string;
  calculationPeriod: string;
  rentalRevenueForPeriod: (rental: Rental) => number;
  rentalDistanceForPeriod: (rental: Rental) => number;
  rentalDaysForPeriod: (rental: Rental) => number;
  rentalDepreciationForPeriod: (rental: Rental) => number;
  vehicleDepreciationForPeriod: (car: Car) => number | null;
  rentalPlatformCosts: (rental: Rental) => number;
  totalVehicleKilometres: (car: Car) => number;
  expenseAppliesToSelectedPeriod: (expense: Expense) => boolean;
  expenseIncludedInPeriod: (expense: Expense, selectedMonth: string) => boolean;
  expenseAmountForPeriod: (expense: Expense, period: string) => number;
  isManualFinanceEntry: (expense: Expense) => boolean;
  insuranceCostForSelectedPeriod: (car: Car) => number;
  insuranceGrossCostForSelectedPeriod?: (car: Car) => number;
  renterCoveredInsuranceForSelectedPeriod?: (car: Car) => number;
  insuranceFinancingCostForSelectedPeriod?: (car: Car) => number;
  insuranceScheduledCashForSelectedPeriod?: (car: Car) => number;
  automaticLoanBreakdownForSelectedPeriod: (car: Car) => { payment: number; principal: number; interest: number };
  assignmentMileageReviewRows?: VehicleReportMileageReview[];
  showCalculation: (details: CalculationDetails) => void;
};

export function VehicleReportTable({
  cars,
  rentals,
  expenses,
  month,
  calculationPeriod,
  rentalRevenueForPeriod,
  rentalDistanceForPeriod,
  rentalDaysForPeriod,
  rentalDepreciationForPeriod,
  vehicleDepreciationForPeriod,
  rentalPlatformCosts,
  totalVehicleKilometres,
  expenseAppliesToSelectedPeriod,
  expenseIncludedInPeriod,
  expenseAmountForPeriod,
  isManualFinanceEntry,
  insuranceCostForSelectedPeriod,
  insuranceGrossCostForSelectedPeriod,
  renterCoveredInsuranceForSelectedPeriod,
  insuranceFinancingCostForSelectedPeriod,
  insuranceScheduledCashForSelectedPeriod,
  automaticLoanBreakdownForSelectedPeriod,
  assignmentMileageReviewRows = [],
  showCalculation,
}: Props) {
  const duplicateInsuranceVehicleNames = cars.filter((car) => hasPotentiallyDuplicateInsuranceExpenseRecords(expenses.filter((expense) =>
    expense.vehicle_identification === car.identification && isInsuranceExpense(expense) && expenseIncludedInPeriod(expense, month) && expenseAppliesToSelectedPeriod(expense),
  ))).map((car) => car.name);
  return (
    <div className="panel report-panel">
      <h3>Vehicle cost detail</h3>
      <p>Insurance values are management estimates from effective policies, recorded expense assumptions, or planning defaults. Scheduled installments are not payment evidence.</p>
      {duplicateInsuranceVehicleNames.length > 0 && <p className="report-note">Insurance records for {duplicateInsuranceVehicleNames.join(", ")} share identical source details. All are included until duplicate status is confirmed.</p>}
      <div className="table-wrap" role="region" aria-label="Vehicle cost detail table" tabIndex={0}>
        <table>
        <thead>
          <tr>
            <th>Vehicle</th>
            <th>Rental revenue</th>
            <th>Operating costs</th>
            <th>Loan principal</th>
            <th>Rental km (period)</th>
            <th>Rental days</th>
            <th>Current odometer</th>
            <th>Time-based / mileage depreciation</th>
            <th>Estimated profit</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {cars.map((car) => {
            const carRentals = rentals.filter(
              (rental) => rental.vehicle_identification === car.identification,
            );
            const revenue = carRentals.reduce(
              (sum, rental) => sum + rentalRevenueForPeriod(rental),
              0,
            );
            const carExpenses = expenses.filter(
              (expense) =>
                expense.vehicle_identification === car.identification &&
                expenseIncludedInPeriod(expense, month) &&
                expenseAppliesToSelectedPeriod(expense),
            );
            const loan = automaticLoanBreakdownForSelectedPeriod(car);
            const platformCosts = carRentals.reduce(
              (sum, rental) => sum + rentalPlatformCosts(rental),
              0,
            );
            const insuranceGross = insuranceGrossCostForSelectedPeriod?.(car) ?? insuranceCostForSelectedPeriod(car);
            const renterCovered = renterCoveredInsuranceForSelectedPeriod?.(car) ?? 0;
            const insuranceFinancingCost = insuranceFinancingCostForSelectedPeriod?.(car) ?? 0;
            const insuranceScheduledCash = insuranceScheduledCashForSelectedPeriod?.(car) ?? 0;
            const insurance = Math.max(0, insuranceGross - renterCovered);
            const reimbursements = carExpenses
              .filter(isInsuranceReimbursement)
              .reduce(
                (sum, expense) =>
                  sum + Math.abs(expenseAmountForPeriod(expense, calculationPeriod)),
                0,
              );
            const isOperatingExpense = (expense: Expense) =>
              expense.treatment !== "loan_principal" &&
              expense.treatment !== "capital" &&
              !isManualFinanceEntry(expense) &&
              !isInsuranceExpense(expense) &&
              !isInsuranceReimbursement(expense);
            const otherOperatingCosts = carExpenses
              .filter(isOperatingExpense)
              .reduce(
                (sum, expense) =>
                  sum + expenseAmountForPeriod(expense, calculationPeriod),
                0,
              );
            const operatingCosts = carExpenses
              .filter(isOperatingExpense)
              .reduce(
                (sum, expense) =>
                  sum + expenseAmountForPeriod(expense, calculationPeriod),
                platformCosts + insuranceGross - renterCovered,
              ) - reimbursements;
            const principal = carExpenses
              .filter(
                (expense) =>
                  expense.treatment === "loan_principal" &&
                  !isManualFinanceEntry(expense) &&
                  !isInsuranceReimbursement(expense),
              )
              .reduce(
                (sum, expense) =>
                  sum + expenseAmountForPeriod(expense, calculationPeriod),
                loan.principal,
              );
            const odometer = totalVehicleKilometres(car);
            const mileage = vehicleReportMileageSummary(
              carRentals,
              rentalDistanceForPeriod,
              assignmentMileageReviewRows.filter((row) => row.vehicle_identification === car.identification),
            );
            const rentalKm = mileage.totalKm;
            const rentalDays = carRentals.reduce(
              (sum, rental) => sum + rentalDaysForPeriod(rental),
              0,
            );
            const timeBasedDepreciation = vehicleDepreciationForPeriod(car);
            const depreciation = car.depreciation_model === "declining_balance"
              ? timeBasedDepreciation
              : month === "all"
                ? odometer * num(car.depreciation_per_km)
                : carRentals.reduce((sum, rental) => sum + rentalDepreciationForPeriod(rental), 0);
            const estimatedProfit = depreciation == null ? null : revenue - operatingCosts - loan.interest - insuranceFinancingCost - depreciation;

            return (
              <tr key={car.identification}>
                <td><strong>{car.name}</strong></td>
                <td>{money(revenue)}</td>
                <td>{money(operatingCosts)}<small className="cell-sub">Gross insurance estimate {money(insuranceGross)} · renter-covered {money(renterCovered)} · net premium estimate {money(insurance)} · loan interest {money(loan.interest)} · PD Protect finance interest {money(insuranceFinancingCost)} · scheduled PD Protect cash {money(insuranceScheduledCash)} (not paid)</small></td>
                <td>{money(principal)}</td>
                <td>
                  <strong>{rentalKm.toLocaleString()} km</strong>
                  <small className="cell-sub">{mileage.recordedKm.toLocaleString()} km recorded · {mileage.estimatedKm.toLocaleString()} km estimated</small>
                  {mileage.mismatchRows.length > 0 && <small className="cell-sub accounting-warning" role="status">
                    Review rental mileage: {mileage.mismatchRows.map((row) => `#${row.rental_identification}`).join(", ")}
                  </small>}
                </td>
                <td>{rentalDays.toLocaleString()}</td>
                <td>{odometer.toLocaleString()}</td>
                <td>{depreciation == null ? "Needs valid purchase date" : money(depreciation)}</td>
                <td className={estimatedProfit == null ? "" : estimatedProfit >= 0 ? "positive" : "negative"}>
                  {estimatedProfit == null ? "Unavailable" : money(estimatedProfit)}
                </td>
                <td>
                  <button
                    className="secondary small"
                    onClick={() =>
                      showCalculation({
                        title: `${car.name} — vehicle calculation`,
                        definition: car.depreciation_model === "declining_balance"
                          ? "Declining-balance depreciation is time-based over the selected reporting period and starts on the recorded vehicle purchase date. Missing or invalid purchase dates leave estimated profit unavailable. Loan principal affects cash flow but is excluded from estimated profit."
                          : "Mileage depreciation uses current odometer distance for all-time reports and rental distance for selected periods. Loan principal affects cash flow but is excluded from estimated profit.",
                        formula: car.depreciation_model === "declining_balance"
                          ? "Opening book value − closing book value using the annual declining-balance rate, floored at residual value"
                          : "Rental revenue − operating costs − mileage depreciation = estimated profit",
                        items: [
                          { label: "Rental revenue", value: money(revenue) },
                          { label: "Gross insurance estimate", value: money(insuranceGross) },
                          { label: "Renter-covered insurance", value: money(renterCovered) },
                          { label: "Net business insurance estimate", value: money(insurance) },
                          { label: "Insurance reimbursements", value: money(reimbursements) },
                          { label: "Other operating costs", value: money(otherOperatingCosts) },
                          { label: "Loan interest", value: money(loan.interest) },
                          { label: "PD Protect financing interest", value: money(insuranceFinancingCost) },
                          { label: "Operating costs total before interest", value: money(operatingCosts) },
                          { label: "Financing interest total", value: money(loan.interest + insuranceFinancingCost) },
                          { label: "Estimated profit after interest and depreciation", value: estimatedProfit == null ? "Unavailable" : money(estimatedProfit) },
                          { label: "Loan principal (cash only)", value: money(principal) },
                          { label: "Rental km in period", value: `${rentalKm.toLocaleString()} km` },
                          { label: "Recorded rental km", value: `${mileage.recordedKm.toLocaleString()} km` },
                          { label: "Estimated rental km", value: `${mileage.estimatedKm.toLocaleString()} km` },
                          { label: "Mileage mismatches to review", value: `${mileage.mismatchRows.length}` },
                          { label: "Current odometer", value: `${odometer.toLocaleString()} km` },
                          { label: car.depreciation_model === "declining_balance" ? "Annual declining-balance rate" : "Depreciation rate", value: car.depreciation_model === "declining_balance" ? `${Math.round(num(car.annual_decline_rate) * 100)}%` : `${money(num(car.depreciation_per_km))}/km` },
                          { label: "Time-based / mileage depreciation", value: depreciation == null ? "Needs valid purchase date" : money(depreciation) },
                          { label: "Estimated profit", value: estimatedProfit == null ? "Unavailable" : money(estimatedProfit) },
                        ],
                      })
                    }
                  >
                    See details
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
        </table>
      </div>
    </div>
  );
}
