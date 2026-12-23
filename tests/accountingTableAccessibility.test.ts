import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import "./valuationRecordUsability.test.ts";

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
});
