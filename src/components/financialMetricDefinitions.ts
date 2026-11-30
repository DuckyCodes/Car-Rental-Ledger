import { money } from "../model";

export function cashFlowMetricDetails(values: {
  revenue: number;
  cashExpenses: number;
  insuranceReimbursements?: number;
  cashFlow: number;
  principal: number;
}) {
  const margin = values.revenue > 0 ? (values.cashFlow / values.revenue) * 100 : 0;
  return {
    title: "Booked cash-flow forecast after loan payments",
    definition: "Booked rental income and insurance reimbursements expected in the selected period, less cash expenses allocated to it, including loan principal.",
    formula: "Booked rental income + insurance reimbursements − cash expenses",
    items: [
      { label: "Booked rental income", value: money(values.revenue) },
      { label: "Insurance reimbursements received", value: money(values.insuranceReimbursements ?? 0) },
      { label: "Cash expenses", value: money(values.cashExpenses) },
      { label: "Cash flow", value: money(values.cashFlow) },
      { label: "Loan principal included", value: money(values.principal) },
    ],
    margin,
  };
}
