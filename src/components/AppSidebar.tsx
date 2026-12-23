import {
  CarFront,
  ChartNoAxesCombined,
  Gauge,
  LayoutDashboard,
  Receipt,
  Settings2,
  Wallet,
  FlaskConical,
  BookOpenCheck,
  CalendarDays,
} from "lucide-react";
import type { Tab } from "../model";

type Props = {
  tab: Tab;
  setTab: (tab: Tab) => void;
  openData: () => void;
};

const navigation = [
  {
    label: "OPERATIONS",
    items: [
      ["Overview", LayoutDashboard, "Dashboard"],
      ["Calendar", CalendarDays, "Fleet Calendar"],
      ["Cars", CarFront, "Vehicles"],
      ["Rentals", Wallet, "Bookings"],
      ["Expenses", Receipt, "Transactions"],
    ],
  },
  {
    label: "FINANCIAL MANAGEMENT",
    items: [
      ["Reports", ChartNoAxesCombined, "Reports & Profitability"],
      ["Hypotheticals", FlaskConical, "Scenario Planner"],
      ["Valuations", Gauge, "Depreciation"],
      ["Accounting", BookOpenCheck, "Accounting"],
    ],
  },
] as const;

export function AppSidebar({ tab, setTab, openData }: Props) {
  return (
    <aside className="sidebar">
      <div className="brand">
        <div className="brand-icon"><CarFront size={23} /></div>
        <div>
          <strong>Car Rental Ledger</strong>
          <span>LOCAL FINANCE TRACKER</span>
        </div>
      </div>
      {navigation.map((group) => (
        <div className="nav-group" key={group.label}>
          <div className="nav-label">{group.label}</div>
          <nav aria-label={group.label.toLocaleLowerCase()}>
            {group.items.map(([key, Icon, label]) => (
              <button
                key={key}
                className={`nav-item ${tab === key ? "active" : ""}`}
                aria-current={tab === key ? "page" : undefined}
                onClick={() => setTab(key)}
              >
                <Icon size={18} />
                <span>{label}</span>
              </button>
            ))}
          </nav>
        </div>
      ))}
      <div className="sidebar-bottom">
        <div className="local-badge">
          <span className="status-dot" />
          <div>
            <strong>Local database</strong>
            <span>Your data stays on this computer</span>
          </div>
        </div>
        <button className="nav-item" onClick={openData}>
          <Settings2 size={18} /> Data & backups
        </button>
      </div>
    </aside>
  );
}
