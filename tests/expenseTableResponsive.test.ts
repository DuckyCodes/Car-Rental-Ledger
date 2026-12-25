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
