import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { postedCashMovementForPeriod } from "../src/components/pages/AccountingPage";
import "./valuationRecordUsability.test.ts";

test("accounting cash movement is period-scoped and independent of ledger detail filters", () => {
  const journal = [
    { account_code: "1000", entry_date: "2026-12-01", debit_cents: 570000, credit_cents: 0 },
    { account_code: "1000", entry_date: "2026-12-01", debit_cents: 495000, credit_cents: 0 },
    { account_code: "1000", entry_date: "2026-12-01", debit_cents: 75000, credit_cents: 0 },
    { account_code: "1000", entry_date: "2026-12-21", debit_cents: 120000, credit_cents: 0 },
    { account_code: "1000", entry_date: "2026-12-25", debit_cents: 0, credit_cents: 570000 },
    { account_code: "1000", entry_date: "2026-11-20", debit_cents: 215300, credit_cents: 0 },
    { account_code: "4000", entry_date: "2026-12-25", debit_cents: 0, credit_cents: 153778 },
  ] as any;
  assert.equal(postedCashMovementForPeriod(journal, "2026-12-01", "2026-12-25"), 690000);
  assert.equal(postedCashMovementForPeriod(journal, "2026-11-01", "2026-12-25"), 905300);
});

test("accounting tables are labelled keyboard-focusable scroll regions", () => {
  const source = readFileSync(new URL("../src/components/pages/AccountingPage.tsx", import.meta.url), "utf8");
  const labels = [
    "Accounts receivable balances",
    "Accounts payable balances",
    "Vehicle accounting activity by vehicle",
    "Dated payment history",
    "Trial balance accounts",
    "General ledger journal details",
    "Classification and reconciliation review flags",
  ];

  for (const label of labels) {
    assert.ok(source.includes(`tabIndex={0} role="region" aria-label="${label}"`), `${label} can receive keyboard focus and has a name`);
  }

  const tableCount = (source.match(/<table>/g) || []).length;
  const labelledRegionCount = (source.match(/tabIndex=\{0\} role="region" aria-label=/g) || []).length;
  assert.equal(tableCount, labels.length, "each accounting table has a matching scroll region");
  assert.equal(labelledRegionCount, tableCount, "no accounting table is left in an unlabelled scroll area");

  const styles = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");
  assert.match(styles, /\.table-panel\{[^}]*overflow:auto/, "existing table-panel regions scroll when content is wider than the viewport");
  assert.match(source, /Posted accounts payable/);
  assert.match(source, /Legacy expense records remain outside these totals until reviewed and posted/);
});
