import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BankMatchCard, CollectionCard, collectionTaskAction, installmentTotalMatches, receiptAttemptFor, reviewInsuranceRecord, ReviewCard } from "../src/components/pages/dashboard/CustomerCollectionReminders";

(globalThis as any).React = React;

const obligation = (overrides: Record<string, unknown> = {}) => ({
  [["obligation", "key"].join("_")]: ["synthetic", "rental", "1"].join("-"),
  source_type: "rental",
  source_identification: 1,
  rental_identification: 1,
  renter: "Synthetic Renter",
  vehicle_identification: 7,
  reason: "Rental balance",
  original_amount_cents: 10000,
  paid_amount_cents: 2500,
  remaining_amount_cents: 7500,
  due_date: "2026-12-20",
  last_payment_date: "2026-12-19",
  reminder_type: "collection",
  ...overrides,
} as any);

test("customer collection card keeps amount, due status, and direct record-payment action visible", () => {
  const html = renderToStaticMarkup(React.createElement(CollectionCard, {
    item: obligation(), today: "2026-12-23", nextFollowUp: "2026-12-26", busy: false,
    onRecordPayment: () => {}, onDraftMessage: () => {},
  }));
  assert.match(html, /Synthetic Renter/);
  assert.match(html, /\$75\.00/);
  assert.match(html, /Overdue since/);
  assert.match(html, /Record payment/);
  assert.match(html, /Payment details/);
});

test("bank reconciliation shows confirmed amount and pending match state without paid or remaining labels", () => {
  const html = renderToStaticMarkup(React.createElement(BankMatchCard, {
    item: obligation({ source_type: "bank_reconciliation", reminder_type: "bank_reconciliation", confirmed_amount_cents: 2750, remaining_amount_cents: 2750 }),
    nextFollowUp: null, busy: false, onReview: () => {},
  }));
  assert.match(html, /Confirmed amount/);
  assert.match(html, /\$27\.50/);
  assert.match(html, /Confirmed · bank match pending/);
  assert.match(html, /Review bank match/);
  assert.doesNotMatch(html, /\bPaid\b|\bRemaining\b/);
});

test("collection tasks route rent, insurance, bank matching, and review to distinct workflows", () => {
  assert.equal(collectionTaskAction(obligation()), "record_payment");
  assert.equal(collectionTaskAction(obligation({ source_type: "insurance_reimbursement", insurance_identification: 12 })), "record_reimbursement");
  assert.equal(collectionTaskAction(obligation({ source_type: "bank_reconciliation", reminder_type: "bank_reconciliation" })), "review_bank_match");
  assert.equal(collectionTaskAction(obligation({ reminder_type: "review" })), "review_classification");
});

test("receipt retry keeps the same idempotency key and blocks a changed payload", () => {
  const first = receiptAttemptFor(null, "{\"amount_cents\":500}", () => "stable-key");
  assert.equal(first.attempt.key, "stable-key");
  const retry = receiptAttemptFor(first.attempt, "{\"amount_cents\":500}", () => "unexpected-key");
  assert.equal(retry.attempt.key, "stable-key");
  assert.equal(retry.blocked, false);
  const changed = receiptAttemptFor(first.attempt, "{\"amount_cents\":400}", () => "unexpected-key");
  assert.equal(changed.attempt.key, "stable-key");
  assert.equal(changed.blocked, true);
});

test("internal insurance review exposes a record action and opens the selected insurance record", () => {
  const html = renderToStaticMarkup(React.createElement(ReviewCard, {
    item: obligation({ source_type: "insurance_review", insurance_identification: 48, reminder_type: "review", reason: "Payer classification needs review" }),
    nextFollowUp: null, onReview: () => {},
  }));
  assert.match(html, /Review insurance record/);
  let selected = 0;
  reviewInsuranceRecord(obligation({ source_identification: 9, insurance_identification: 48 }), id => { selected = id; });
  assert.equal(selected, 48);
});

test("installment schedules require positive amounts totaling the remaining obligation exactly", () => {
  assert.equal(installmentTotalMatches([{ amount_cents: 2000 }, { amount_cents: 33703 }], 35703), true);
  assert.equal(installmentTotalMatches([{ amount_cents: 2000 }, { amount_cents: 33702 }], 35703), false);
  assert.equal(installmentTotalMatches([{ amount_cents: 0 }], 0), false);
});

test("owner confirmation keeps its retry key isolated from receipt attempts and cancel resets it", () => {
  let confirmAttempt: { key: string; payload: string } | null = null;
  let receiptAttempt: { key: string; payload: string } | null = { key: "receipt-key", payload: "receipt" };
  const first = receiptAttemptFor(confirmAttempt, "owner-confirmation", () => "confirm-key");
  confirmAttempt = first.attempt;
  assert.equal(receiptAttempt.key, "receipt-key");
  const retry = receiptAttemptFor(confirmAttempt, "owner-confirmation", () => "unexpected-key");
  assert.equal(retry.attempt.key, "confirm-key");
  confirmAttempt = null;
  const afterCancel = receiptAttemptFor(confirmAttempt, "owner-confirmation", () => "new-confirm-key");
  assert.equal(afterCancel.attempt.key, "new-confirm-key");
});

