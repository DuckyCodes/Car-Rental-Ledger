import { useEffect, useMemo, useState } from "react";
import { CalculationModal, Metric, Empty, Modal, requestModalClose } from "./components/Ui";
import { useUnsavedChangesInOtherTabs } from "./hooks/useUnsavedTabChanges";
import { requestRegisteredNavigationClose } from "./navigationCloseGuard";
import {
  Activity,
  ArrowDownToLine,
  Plus,
  Upload,
  Wrench,
  X,
} from "lucide-react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import {
  blankCar,
  blankRental,
  blankExpense,
  today,
  money,
  num,
  dateDiff,
  monthKey,
  API,
} from "./model";
import type { Car, Rental, Expense, Valuation, PublicMarketEstimate, AccountingEntity, FleetAvailabilityBlock, VehicleFinancingLedger, Tab } from "./model";
import { useLedgerCalculations } from "./hooks/useLedgerCalculations";
import type { VehicleInsurancePremium } from "./insurancePlanning";
import { ExpensePaymentSelector } from "./components/pages/ExpensePaymentSelector";
import { download } from "./utils/download";
import { api } from "./api";
import { OverviewPage } from "./components/pages/OverviewPage";
import { CarsPage } from "./components/pages/CarsPage";
import { RentalsPage } from "./components/pages/RentalsPage";
import { ExpensesPage } from "./components/pages/ExpensesPage";
import { ValuationsPage } from "./components/pages/ValuationsPage";
import { ReportsPage } from "./components/pages/ReportsPage";
import { HypotheticalsPage } from "./components/pages/HypotheticalsPage";
import { AccountingPage } from "./components/pages/AccountingPage";
import { CalendarPage } from "./components/pages/CalendarPage";
import { RentalPaymentPanel } from "./components/pages/RentalPaymentPanel";
import { AppSidebar } from "./components/AppSidebar";
import {
  CarForm,
  RentalForm,
  ExpenseForm,
  ValuationForm,
} from "./components/forms";
function App() {
  const [tab, setTab] = useState<Tab>("Overview");
  const hasUnsavedChangesInOtherTabs = useUnsavedChangesInOtherTabs();
  const [depreciationCarIdentification, setDepreciationCarIdentification] =
    useState(0);
  const [cars, setCars] = useState<Car[]>([]);
  const [vehicleFinancingLedgers, setVehicleFinancingLedgers] = useState<Record<number, VehicleFinancingLedger>>({});
  const [rentals, setRentals] = useState<Rental[]>([]);
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [insuranceRecords, setInsuranceRecords] = useState<any[]>([]);
  const [insurancePremiums, setInsurancePremiums] = useState<VehicleInsurancePremium[]>([]);
  const [insuranceReimbursementTransactions, setInsuranceReimbursementTransactions] = useState<any[]>([]);
  const [insuranceCashPayments, setInsuranceCashPayments] = useState<any[]>([]);
  const [dashboardCashData, setDashboardCashData] = useState<{ transactions: any[]; cancelledRentalIds: number[]; recognizedRentalRevenue: any[]; switchPriceTerms: any[]; otherCashFlows: any[]; rentalInstallments: any[]; rentalBalances: any[]; confirmedRentalReceipts: any[]; managementBalanceConfirmations: any[]; ownerConfirmedInsuranceReimbursementCollections: any[] }>({ transactions: [], cancelledRentalIds: [], recognizedRentalRevenue: [], switchPriceTerms: [], otherCashFlows: [], rentalInstallments: [], rentalBalances: [], confirmedRentalReceipts: [], managementBalanceConfirmations: [], ownerConfirmedInsuranceReimbursementCollections: [] });
  const [valuations, setValuations] = useState<Valuation[]>([]);
  const [availabilityBlocks, setAvailabilityBlocks] = useState<FleetAvailabilityBlock[]>([]);
  const [entities, setEntities] = useState<AccountingEntity[]>([]);
  const [publicEstimates, setPublicEstimates] = useState<Record<number, PublicMarketEstimate | null>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [modal, setModal] = useState("");
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [editing, setEditing] = useState<any>(null);
  const [newRentalDraft, setNewRentalDraft] = useState<any>(null);
  const [paymentRentalId, setPaymentRentalId] = useState<number | null>(null);
  const [paymentEntryInitiallyOpen, setPaymentEntryInitiallyOpen] = useState(false);
  const [insuranceRecordToReview, setInsuranceRecordToReview] = useState<number | null>(null);
  const [paymentTarget, setPaymentTarget] = useState<"rental" | "expense">("rental");
  const [search, setSearch] = useState("");
  const [month, setMonth] = useState(today().slice(0, 7));
  const [reportMonthRange, setReportMonthRange] = useState<{ startMonth: string; endMonth: string } | null>(null);
  const [allTimeBasis, setAllTimeBasis] = useState<"full-month" | "through-today">("full-month");
  const [carFilter, setCarFilter] = useState("all");
  const [vehicleFilter, setVehicleFilter] = useState("all");
  const [calculationDetails, setCalculationDetails] = useState<{
    title: string;
    definition: string;
    formula: string;
    items: { label: string; value: string }[];
  } | null>(null);
  const {
    carName,
    rentalGrossRevenue,
    rentalRevenue,
    rentalRevenueForSelectedPeriod,
    rentalTuroAdjustments,
    rentalEarnings,
    rentalPlatformCosts,
    expenseAppliesToMonth,
    expenseAppliesToSelectedPeriod,
    expenseIncludedInPeriod,
    recurringMonthsThroughToday,
    expenseAmountForPeriod,
    rentalDistance,
    rentalDistanceForSelectedPeriod,
    rentalDaysForSelectedPeriod,
    totalDepreciation,
    totalVehicleKilometres,
    decliningBalanceValue,
    rentalDepreciation,
    rentalDepreciationForSelectedPeriod,
    daysInMonth,
    rentalDaysInMonth,
    insuranceConfigured,
    loanScheduleSummary,
    insuranceCostForMonth,
    insuranceCostForSelectedPeriod,
    insuranceBreakdownForDateRange,
    insuranceBreakdownForMonth,
    insuranceGrossCostForMonth,
    renterCoveredInsuranceForMonth,
    insuranceGrossCostForSelectedPeriod,
    renterCoveredInsuranceForSelectedPeriod,
    insuranceFinancingCostForSelectedPeriod,
    insuranceScheduledCashForSelectedPeriod,
    loanConfigured,
    loanBreakdownForMonth,
    loanBreakdownThroughMonth,
    loanStateThroughMonth,
    totalLoanBalance,
    totalOriginalLoan,
    totalLoanPrincipalPaid,
    totalLoanRemainingPayments,
    automaticFinanceForMonth,
    automaticPrincipalForMonth,
    automaticInterestForMonth,
    automaticLoanBreakdownForMonth,
    automaticLoanBreakdownForSelectedPeriod,
    automaticLoanBreakdownThroughToday,
    insuranceCostThroughToday,
    vehicleCostSummary,
    isManualFinanceEntry,
    isManualPrincipalEntry,
    isManualInterestEntry,
    depreciationDescription,
    expensesFor,
    carExpenses,
    allocatedMonthly,
    visibleExpenses,
    monthRentals,
    completedMonthRentals,
    revenue,
    platformCosts,
    completedPlatformCosts,
    completedRevenue,
    automaticInsurance,
    automaticFinance,
    automaticPrincipal,
    automaticInterest,
    monthExpenses,
    cashExpenses,
    cashExpenseBreakdown,
    completedInsuranceReimbursementsReceived,
    principal,
    monthKm,
    rentalDays,
    distanceTrackedRentals,
    distanceTrackedKilometres,
    distanceTrackedRevenue,
    distanceTrackedRentalDays,
    revenueTrackedRentals,
    revenueTrackedTotal,
    revenueTrackedDays,
    averageRentalRevenue,
    averageKilometres,
    averageRevenuePerRentalDay,
    averageDailyKilometres,
    averageBookingLength,
    revenuePerKilometre,
    estimatedDep,
    operatingProfit,
    cashProfitBeforePrincipal,
    profit,
    cashFlow,
    performanceCars,
    vehiclePerformanceFor,
    chartData,
    depreciationCar,
    depreciationChartData,
  } = useLedgerCalculations({
    cars,
    vehicleLoanLedgers: vehicleFinancingLedgers,
    dashboardTransactions: dashboardCashData.transactions || [],
    rentals,
    expenses,
    insuranceRecords,
    insurancePremiums,
    insuranceReimbursementTransactions,
    insuranceCashPayments,
    valuations,
    month,
    customMonthRange: tab === "Reports" ? reportMonthRange : null,
    allTimeBasis,
    vehicleFilter,
    search,
    carFilter,
    depreciationCarIdentification,
  });
  const refresh = async () => {
    setLoading(true);
    try {
      const [c, r, e, v, entityRows, insuranceRows, premiums, insuranceReimbursements, insurancePayments, dashboardTransactions, availabilityRows] = await Promise.all([
        api<Car[]>("/cars"),
        api<Rental[]>("/rentals"),
        api<Expense[]>("/expenses"),
        api<Valuation[]>("/valuations"),
        api<AccountingEntity[]>("/accounting/entities"),
        api<any[]>("/insurance-records"),
        api<VehicleInsurancePremium[]>("/vehicle-insurance-premiums"),
        api<any[]>("/insurance-reimbursement-transactions"),
        api<any[]>("/insurance-cash-payments"),
        api<{ transactions: any[]; cancelledRentalIds: number[]; recognizedRentalRevenue: any[]; switchPriceTerms: any[]; otherCashFlows: any[]; rentalInstallments: any[]; rentalBalances: any[]; confirmedRentalReceipts: any[]; managementBalanceConfirmations: any[]; ownerConfirmedInsuranceReimbursementCollections: any[] }>("/dashboard/cash-transactions"),
        api<FleetAvailabilityBlock[]>("/availability-blocks"),
      ]);
      setCars(c);
      setRentals(r);
      setExpenses(e);
      setValuations(v);
      setEntities(entityRows);
      setInsuranceRecords(insuranceRows);
      setInsurancePremiums(premiums);
      setInsuranceReimbursementTransactions(insuranceReimbursements);
      setInsuranceCashPayments(insurancePayments);
      setDashboardCashData(dashboardTransactions);
      setAvailabilityBlocks(Array.isArray(availabilityRows) ? availabilityRows : []);
      const ledgers = await Promise.all(c.map(async (car) => {
        try { return [car.identification, await api<VehicleFinancingLedger>(`/cars/${car.identification}/financing-ledger`)] as const; }
        catch { return [car.identification, { transactions: [], reconciliations: [], documents: [], revisions: [] }] as const; }
      }));
      setVehicleFinancingLedgers(Object.fromEntries(ledgers));
      const estimates = await Promise.all(
        c.map(async (car) => {
          try {
            return [
              car.identification,
              await api<PublicMarketEstimate>(
                `/market-estimate?vehicle_identification=${car.identification}`,
              ),
            ] as const;
          } catch {
            return [car.identification, null] as const;
          }
        }),
      );
      setPublicEstimates(Object.fromEntries(estimates));
      setError("");
    } catch (e: any) {
      setError(e.message + " — make sure the local server is running.");
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    refresh();
  }, []);
  const openNew = (which: string) => {
    setError("");
    setEditing(null);
    setNewRentalDraft(null);
    setModal(which);
  };
  const openNewRental = (draft: any) => { setError(""); setEditing(null); setNewRentalDraft(draft); setModal("rental"); };
  const openEdit = (which: string, row: any) => {
    setError("");
    setNewRentalDraft(null);
    setEditing(row);
    setModal(which);
  };
  const navigateToTab = (nextTab: Tab) => {
    if (!requestRegisteredNavigationClose()) return;
    if (!requestModalClose()) return;
    setTab(nextTab);
  };
  useEffect(() => {
    if (tab !== "Rentals" || insuranceRecordToReview === null) return;
    const section = document.getElementById("insurance-management") as HTMLDetailsElement | null;
    const row = document.querySelector<HTMLElement>(`[data-insurance-record-id="${insuranceRecordToReview}"]`);
    if (section && row) {
      section.open = true;
      row.scrollIntoView({ behavior: "smooth", block: "center" });
      row.focus({ preventScroll: true });
    }
    setInsuranceRecordToReview(null);
  }, [tab, insuranceRecordToReview]);
  async function save(table: string, data: any) {
    try {
      if (editing?.identification)
        await api(`/${table}/${editing.identification}`, {
          method: "PUT",
          body: JSON.stringify(data),
        });
      else
        await api(`/${table}`, { method: "POST", body: JSON.stringify(data) });
      setModal("");
      setEditing(null);
      setNewRentalDraft(null);
      await refresh();
    } catch (e: any) {
      setError(e.message);
    }
  }
  async function remove(table: string, identification: number) {
    if (!confirm("Delete this record? This cannot be undone.")) return;
    try {
      await api(`/${table}/${identification}`, { method: "DELETE" });
      await refresh();
    } catch (e: any) {
      setError(e.message);
    }
  }
  async function uploadReceipt(file: File) {
    if (file.size > 10 * 1024 * 1024)
      throw new Error("Receipt must be under 10 MB");
    const data = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
    return api<{ path: string }>("/receipt", {
      method: "POST",
      body: JSON.stringify({ name: file.name, data }),
    });
  }
  const exportCsv = () => {
    const rows = [
      [
        "Date",
        "Car",
        "Rental ID",
        "Category",
        "Description",
        "Amount CAD",
        "Treatment",
        "Receipt path",
      ],
      ...visibleExpenses.map((e) => [
        e.date,
        carName(e.vehicle_identification),
        e.rental_identification || "",
        e.category,
        e.description,
        e.category === "Reimbursement — insurance received"
          ? -Math.abs(e.amount)
          : Math.abs(e.amount),
        e.treatment,
        e.receipt_path,
      ]),
    ];
    const csv = rows
      .map((row) =>
        row.map((v) => `"${String(v ?? "").replace(/"/g, '""')}"`).join(","),
      )
      .join("\r\n");
    download("rental-expenses.csv", csv, "text/csv");
  };
  const backup = async () => {
    try {
      const r = await fetch(API + "/backup");
      const contentType = r.headers.get("content-type") || "";
      const body = await r.text();
      if (!r.ok) {
        let message = `Backup export failed (HTTP ${r.status}).`;
        if (contentType.toLowerCase().includes("application/json")) {
          try { message = JSON.parse(body)?.error || message; } catch { /* Keep the clear HTTP fallback. */ }
        }
        throw new Error(message);
      }
      if (!contentType.toLowerCase().includes("application/json"))
        throw new Error("Backup export returned an unexpected response. No file was downloaded.");
      let data: any;
      try { data = JSON.parse(body); }
      catch { throw new Error("Backup export was not valid JSON. No file was downloaded."); }
      if (data?.version !== 2 || !data.tables || !Array.isArray(data.tables.cars) || !Array.isArray(data.tables.rentals) || !Array.isArray(data.tables.expenses) || !Array.isArray(data.tables.valuations) || !Array.isArray(data.tables.rental_switch_price_terms))
        throw new Error("Backup export is incomplete or incompatible. No file was downloaded.");
      const blob = new Blob([body], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "rental-ledger-backup.json";
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 0);
    } catch (e: any) {
      setError(e.message);
    }
  };
  const restore = async (file: File) => {
    try {
      const data = JSON.parse(await file.text());
      await api("/restore", { method: "POST", body: JSON.stringify(data) });
      await refresh();
      alert("Backup restored.");
    } catch (e: any) {
      setError("Could not restore backup: " + e.message);
    }
  };
  const openRentalPayment = (rentalId: number, options?: { startWithEntry?: boolean }) => {
    setPaymentTarget("rental");
    setPaymentRentalId(rentalId);
    setPaymentEntryInitiallyOpen(Boolean(options?.startWithEntry));
    setModal("payment");
  };
  const pageContext = {
    openRentalPayment,
    openInsuranceRecord: (insuranceId: number) => { setInsuranceRecordToReview(insuranceId); navigateToTab("Rentals"); },
    month,
    reportMonthRange,
    setReportMonthRange,
    allTimeBasis,
    vehicleFilter,
    setVehicleFilter,
    setAllTimeBasis,
    setMonth,
    monthRentals,
    chartData,
    setCalculationDetails,
    cars,
    vehicleFinancingLedgers,
    refreshData: refresh,
    rentals,
    expenses,
    insuranceRecords,
    insurancePremiums,
    setInsurancePremiums,
    insuranceReimbursementTransactions,
    insuranceCashPayments,
    dashboardCashData,
    availabilityBlocks,
    valuations,
    entities,
    publicEstimates,
    setTab: navigateToTab,
    openNew,
    openNewRental,
    openEdit,
    remove,
    carName,
    depreciationCar,
    depreciationChartData,
    setDepreciationCarIdentification,
    money,
    num,
    today,
    rentalGrossRevenue,
    rentalRevenue,
    rentalRevenueForSelectedPeriod,
    rentalTuroAdjustments,
    rentalEarnings,
    rentalDistance,
    rentalDistanceForSelectedPeriod,
    rentalDaysForSelectedPeriod,
    totalDepreciation,
    rentalDepreciation,
    expensesFor,
    carExpenses,
    rentalPlatformCosts,
    search,
    setSearch,
    carFilter,
    setCarFilter,
    visibleExpenses,
    exportCsv,
    backup,
    restore,
    editing,
    setEditing,
    setModal,
    save,
    refresh,
    API,
    revenue,
    completedRevenue,
    monthExpenses,
    cashExpenses,
    cashExpenseBreakdown,
    completedInsuranceReimbursementsReceived,
    averageRentalRevenue,
    averageKilometres,
    averageDailyKilometres,
    operatingProfit,
    cashProfitBeforePrincipal,
    profit,
    cashFlow,
    performanceCars,
    vehiclePerformanceFor,
    principal,
    monthKm,
    estimatedDep,
    averageRevenuePerRentalDay,
    averageBookingLength,
    revenuePerKilometre,
    rentalDays,
    distanceTrackedRentals,
    distanceTrackedKilometres,
    distanceTrackedRevenue,
    distanceTrackedRentalDays,
    revenueTrackedRentals,
    revenueTrackedTotal,
    revenueTrackedDays,
    loanBreakdownForMonth,
    loanBreakdownThroughMonth,
    loanStateThroughMonth,
    totalLoanBalance,
    totalOriginalLoan,
    totalLoanPrincipalPaid,
    totalLoanRemainingPayments,
    automaticLoanBreakdownForMonth,
    automaticLoanBreakdownForSelectedPeriod,
    automaticLoanBreakdownThroughToday,
    expenseAppliesToMonth,
    expenseAppliesToSelectedPeriod,
    expenseIncludedInPeriod,
    expenseAmountForPeriod,
    isManualFinanceEntry,
    isManualPrincipalEntry,
    isManualInterestEntry,
    insuranceCostForMonth,
    insuranceCostForSelectedPeriod,
    insuranceBreakdownForDateRange,
    insuranceBreakdownForMonth,
    insuranceGrossCostForMonth,
    renterCoveredInsuranceForMonth,
    insuranceGrossCostForSelectedPeriod,
    renterCoveredInsuranceForSelectedPeriod,
    insuranceFinancingCostForSelectedPeriod,
    insuranceScheduledCashForSelectedPeriod,
    insuranceCostThroughToday,
    insuranceConfigured,
    loanScheduleSummary,
    rentalDepreciationForSelectedPeriod,
    totalVehicleKilometres,
    depreciationDescription,
    vehicleCostSummary,
  };

  return (
    <div className="app-shell">
      <AppSidebar
        tab={tab}
        setTab={navigateToTab}
        openData={() => setModal("data")}
      />
      <main className="main">
        {hasUnsavedChangesInOtherTabs && <div className="hint-box accounting-warning" role="status">A record form in another Rental Ledger tab has unsaved changes. Finish or discard it before editing the same records here.</div>}
        <header className="topbar">
          <div>
            <div className="eyebrow">FLEET MANAGEMENT / FINANCES</div>
            <h1>
              {tab === "Overview"
                ? "Financial overview"
                : tab === "Cars"
                  ? "Your vehicles"
                  : tab === "Rentals"
                    ? "Rental bookings"
                    : tab === "Expenses"
                      ? "Expense ledger"
                      : tab === "Valuations"
                        ? "Vehicle valuations"
                        : tab === "Hypotheticals"
                          ? "Scenario Planner"
                          : tab === "Accounting"
                            ? "Corporate accounting"
                            : tab === "Calendar"
                              ? "Fleet calendar"
                          : "Reports & Profitability"}
            </h1>
          </div>
          <div className="top-actions">
            <span className="today-pill">
              {new Date().toLocaleDateString("en-CA", {
                month: "short",
                day: "numeric",
                year: "numeric",
              })}
            </span>
            <div className="add-menu-wrap">
              <button className="primary" aria-haspopup="menu" aria-expanded={addMenuOpen} onClick={() => setAddMenuOpen((open) => !open)}><Plus size={17} /> Add</button>
              {addMenuOpen && <div className="add-menu" role="menu" aria-label="Add or record">
                {[{ label: "Add vehicle", modal: "car" }, { label: "Add booking", modal: "rental" }, { label: "Add expense", modal: "expense" }, { label: "Add valuation", modal: "valuation" }].map((action) => <button key={action.modal} role="menuitem" onClick={() => { setAddMenuOpen(false); openNew(action.modal); }}>{action.label}</button>)}
                <button role="menuitem" onClick={() => { setAddMenuOpen(false); setPaymentRentalId(null); setPaymentTarget("rental"); setModal("payment"); }}>Record payment</button>
              </div>}
            </div>
          </div>
        </header>
        {error && (
          <div className="error-banner">
            <span>{error}</span>
            <button onClick={() => setError("")}>
              <X size={16} />
            </button>
          </div>
        )}
        <div className="content">
          {loading ? (
            <div className="loading">Loading your local ledger…</div>
          ) : (
            <>
              {tab === "Overview" && <OverviewPage context={pageContext} />}
              {tab === "Cars" && <CarsPage context={pageContext} />}
              {tab === "Rentals" && <RentalsPage context={pageContext} />}
              {tab === "Calendar" && <CalendarPage context={pageContext} />}
              {tab === "Expenses" && <ExpensesPage context={pageContext} />}
              {tab === "Valuations" && <ValuationsPage context={pageContext} />}
              {tab === "Reports" && <ReportsPage context={pageContext} />}
              {tab === "Accounting" && <AccountingPage entities={entities} />}
              {tab === "Hypotheticals" && <HypotheticalsPage context={pageContext} />}
            </>
          )}
        </div>
        <footer className="footer">
          <span>
            <span className="status-dot" /> Running locally · data stored in
            SQLite
          </span>
          <span>Car Rental Ledger v1.0 · CAD</span>
        </footer>
      </main>
      {modal && (
        <Modal
          title={
            modal === "car"
              ? editing
                ? "Edit vehicle"
                : "Add vehicle"
              : modal === "rental"
                ? editing
                  ? "Edit rental"
                  : "Add rental"
                : modal === "expense"
                  ? editing
                    ? "Edit expense"
                    : "Add expense"
                  : modal === "valuation"
                    ? editing
                      ? "Edit valuation"
                      : "Add market valuation"
                    : modal === "payment" ? "Record payment" : "Data & backups"
          }
          onClose={() => {
            setError("");
            setModal("");
            setEditing(null);
            setNewRentalDraft(null);
            setPaymentRentalId(null);
            setPaymentEntryInitiallyOpen(false);
            setPaymentTarget("rental");
          }}
        >
          {modal === "car" ? (
            <CarForm
              initial={editing || { ...blankCar, operating_entity_identification: entities.find((entity) => entity.entity_type === "corporation")?.identification || "" }}
              entities={entities}
              onSave={(d) => save("cars", d)}
              onCancel={requestModalClose}
            />
          ) : modal === "rental" ? (
            <RentalForm
              initial={
                editing || newRentalDraft || {
                  ...blankRental,
                  vehicle_identification: cars[0]?.identification || 0,
                  entity_identification: entities.find((entity) => entity.entity_type === "corporation")?.identification || "",
                }
              }
              cars={cars}
              entities={entities}
              saveError={error}
              onSave={(d) => save("rentals", d)}
              onCancel={requestModalClose}
            />
          ) : modal === "expense" ? (
            <ExpenseForm
              initial={editing || blankExpense}
              cars={cars}
              rentals={rentals}
              entities={entities}
              uploadReceipt={uploadReceipt}
              onSave={(d) => save("expenses", d)}
              onCancel={requestModalClose}
            />
          ) : modal === "valuation" ? (
            <ValuationForm
              initial={
                editing || {
                  vehicle_identification: cars[0]?.identification || 0,
                  date: today(),
                  odometer_km: cars[0]?.odometer_km || 0,
                  market_value: cars[0]?.current_value || 0,
                  notes: "",
                }
              }
              cars={cars}
              rentals={rentals}
              valuations={valuations}
              publicEstimates={publicEstimates}
              onSave={async (d) => {
                await save("valuations", d);
                const c = cars.find(
                  (x) => x.identification === Number(d.vehicle_identification),
                );
                if (c)
                  await api(`/cars/${c.identification}`, {
                    method: "PUT",
                    body: JSON.stringify({
                      ...c,
                      current_value: Number(d.market_value),
                      odometer_km: Number(d.odometer_km),
                    }),
                  });
                await refresh();
              }}
              onCancel={requestModalClose}
            />
          ) : modal === "payment" ? (
            <div className="form-stack">
              <div className="toolbar" role="group" aria-label="Payment record type">
                <button type="button" className={paymentTarget === "rental" ? "primary" : "secondary"} aria-pressed={paymentTarget === "rental"} onClick={() => setPaymentTarget("rental")}>Booking payment</button>
                <button type="button" className={paymentTarget === "expense" ? "primary" : "secondary"} aria-pressed={paymentTarget === "expense"} onClick={() => setPaymentTarget("expense")}>Expense payment</button>
              </div>
              {paymentTarget === "rental" ? <>
                <label className="field" htmlFor="payment-rental-selection"><span>Booking</span>
                  <select id="payment-rental-selection" value={paymentRentalId ?? ""} onChange={(event) => setPaymentRentalId(event.target.value ? Number(event.target.value) : null)}>
                    <option value="">Choose a booking</option>
                    {rentals.map((rental) => <option key={rental.identification} value={rental.identification}>#{rental.identification} · {rental.renter} · {carName(rental.vehicle_identification)} · {rental.start_date} – {rental.end_date}</option>)}
                  </select>
                </label>
                {paymentRentalId === null
                  ? <p className="cell-sub">{rentals.length ? "Choose the booking to view its payment ledger." : "Add a booking before recording a payment."}</p>
                  : <RentalPaymentPanel key={paymentRentalId} rentalId={paymentRentalId} entities={entities} onChanged={refresh} initiallyOpen={paymentEntryInitiallyOpen} />}
              </> : <ExpensePaymentSelector expenses={expenses} entities={entities} onChanged={refresh} />}
            </div>
          ) : (
            <div className="form-stack">
              <p>
                Keep a separate backup of your SQLite database and receipts. A
                JSON export backs up ledger records; receipt files should also
                be copied from the <code>data/receipts</code> folder.
              </p>
              <button className="primary full" onClick={backup}>
                <ArrowDownToLine size={16} /> Export full data backup (JSON)
              </button>
              <label className="secondary upload-button">
                <Upload size={16} /> Restore from JSON backup
                <input
                  type="file"
                  accept="application/json,.json"
                  onChange={(e) =>
                    e.target.files?.[0] && restore(e.target.files[0])
                  }
                />
              </label>
              <div className="note-box">
                <Activity size={16} />
                <span>
                  Store backups somewhere safe. Restoring replaces current
                  records. This app has no cloud sync, login, or remote access.
                </span>
              </div>
            </div>
          )}
        </Modal>
      )}
      {calculationDetails && (
        <CalculationModal
          {...calculationDetails}
          onClose={() => setCalculationDetails(null)}
        />
      )}
    </div>
  );
}
export default App;
