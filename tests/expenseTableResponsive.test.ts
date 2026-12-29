import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const source = (relativePath: string) => readFile(fileURLToPath(new URL(relativePath, import.meta.url)), "utf8");

test("expense table stays readable and keyboard-scrollable on narrow screens", async () => {
  const page = await source("../src/components/pages/ExpensesPage.tsx");
  const styles = await source("../src/styles.css");
  assert.match(page, /className="expense-table-hint"[^>]*>On smaller screens, swipe horizontally/);
  assert.match(page, /className="expense-table-scroll" role="region" aria-label="Expense records table" tabIndex=\{0\}/);
  assert.match(page, /Payment record/);
  assert.match(page, /No payment record · status unknown/);
  assert.match(page, /Posted business-account payments/);
  assert.doesNotMatch(page, /<span>Net cash outflow<\/span>/);
  assert.match(styles, /\.expense-record-table\{min-width:940px\}/);
  assert.match(styles, /\.expense-table-scroll:focus-visible\{outline:2px solid/);
  assert.match(styles, /@media\(max-width:650px\)\{[\s\S]*?\.expense-table-hint\{display:block/);
});

test("expense ledger prioritizes current costs and explains an empty filtered transaction list", async () => {
  const page = await source("../src/components/pages/ExpensesPage.tsx");
  assert.match(page, /Full monthly vehicle costs/);
  assert.match(page, /full cost including insurance/);
  assert.match(page, /owner share after renter coverage/);
  assert.match(page, /Scheduled loan installment\{row\.loanSplitMonth \? ` · due \$\{row\.loanSplitMonth\}` : " · vehicle loan settings"\}/);
  assert.match(page, /Source records in this plan/);
  assert.match(page, /this row is not evidence of a payment/);
  assert.match(page, /total_policy_cost_cents.*financing_term_months/);
  assert.match(page, /Installment total differs from disclosed scheduled payments/);
  assert.equal((page.match(/row\.recurringExpenses\.map/g) || []).length, 1);
  assert.match(page, /PD Protect interest estimate, included in installment/);
  assert.match(page, /No expense transactions are recorded for/);
  assert.match(page, /Choose All dates to see older records/);
  assert.ok(page.indexOf('className="expense-table-panel"') < page.indexOf('<summary>Recently deleted expenses</summary>'));
});

test("dashboard keeps key forecast results visible and moves optional details behind a disclosure", async () => {
  const overview = await source("../src/components/pages/dashboard/overview/OverviewMetrics.tsx");
  assert.match(overview, /Forecast profit after estimated interest/);
  assert.match(overview, /More cash-flow and insurance details/);
  assert.doesNotMatch(overview, /PD Protect scheduled installments/);
  assert.doesNotMatch(overview, /PD Protect financing-interest estimate/);
});
