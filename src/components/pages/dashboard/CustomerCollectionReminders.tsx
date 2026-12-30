import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../../api";
import { NumericInput } from "../../NumericInput";

type Obligation = {
  obligation_key: string;
  source_type: string;
  source_identification: number;
  rental_identification: number | null;
  renter: string;
  vehicle_identification: number | null;
  reason: string;
  original_amount_cents: number;
  paid_amount_cents: number;
  remaining_amount_cents: number;
  due_date: string | null;
  last_payment_date: string | null;
  confirmed_amount_cents?: number;
  confirmed_transaction_date?: string | null;
  confirmed_payment_method?: string | null;
  insurance_identification?: number | null;
  last_payment_status?: string | null;
  reminder_type: string;
};
type Payload = {
  today: string;
  settings: any;
  summary: Record<string, number>;
  collection_items: Obligation[];
  bank_reconciliation_items: Obligation[];
  review_items: Obligation[];
  reminders: any[];
  recent_partial_payments: any[];
  upcoming_followups: any[];
};
type Context = {
  openRentalPayment?: (rentalId: number, options?: { startWithEntry?: boolean }) => void;
  openInsuranceReimbursement?: (insuranceId: number, view?: "receipt" | "bank-match") => void;
  openInsuranceRecord?: (insuranceId: number) => void;
};

const money = (cents: number) => `$${(cents / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const date = (value: string | null) => value ? new Date(`${value}T12:00:00`).toLocaleDateString() : "No agreed date";
const insuranceObligation = (item: Pick<Obligation, "source_type" | "insurance_identification">) => item.source_type === "insurance_reimbursement" || item.insurance_identification != null;
export function collectionTaskAction(item: Pick<Obligation, "source_type" | "reminder_type" | "insurance_identification">) {
  if (item.reminder_type === "bank_reconciliation") return "review_bank_match" as const;
  if (item.reminder_type === "review") return "review_classification" as const;
  return insuranceObligation(item) ? "record_reimbursement" as const : "record_payment" as const;
}

export function receiptAttemptFor(current: { key: string; payload: string } | null, payload: string, createKey: () => string) {
  if (current && current.payload !== payload) return { attempt: current, blocked: true };
  if (current) return { attempt: current, blocked: false };
  return { attempt: { key: createKey(), payload }, blocked: false };
}
export function reviewInsuranceRecord(item: Pick<Obligation, "source_identification" | "insurance_identification">, open: (insuranceId: number) => void) {
  const insuranceId = Number(item.insurance_identification || item.source_identification);
  if (insuranceId > 0) open(insuranceId);
}
export function installmentTotalMatches(installments: Array<{ amount_cents: number }>, remaining_cents: number) {
  return installments.length > 0 && installments.every(row => Number.isSafeInteger(row.amount_cents) && row.amount_cents > 0)
    && installments.reduce((sum, row) => sum + row.amount_cents, 0) === remaining_cents;
}

function nextFollowUpFor(item: Obligation, data: Payload) {
  return data.reminders?.find((state: any) => state.obligation_key === item.obligation_key && state.status === "active")?.next_follow_up_date || null;
}

export function CollectionCard({ item, today, nextFollowUp, busy, onRecordPayment, onDraftMessage, onPlan }: {
  item: Obligation;
  today: string;
  nextFollowUp: string | null;
  busy: boolean;
  onRecordPayment: () => void;
  onDraftMessage: () => void;
  onPlan?: () => void;
}) {
  const status = !item.due_date
    ? "No agreed due date · follow-up only"
    : item.due_date < today
      ? `Overdue since ${date(item.due_date)}`
      : item.due_date === today
        ? "Due today"
        : `Due ${date(item.due_date)}`;
  const paymentLabel = collectionTaskAction(item) === "record_reimbursement" ? "Record reimbursement" : "Record payment";

  return <article className="collection-task-card">
    <div className="collection-task-main">
      <div>
        <strong>{item.renter}</strong>
        <span className="cell-sub">{item.vehicle_identification ? `Vehicle #${item.vehicle_identification}` : "Vehicle unassigned"}{item.rental_identification ? ` · Rental #${item.rental_identification}` : ""}</span>
      </div>
      <strong className="collection-task-amount">{money(item.remaining_amount_cents)}</strong>
    </div>
    <p>{insuranceObligation(item) ? "Insurance reimbursement" : item.reason}</p>
    <div className="collection-task-meta"><span>{status}</span><span>Next follow-up {date(nextFollowUp)}</span></div>
    {item.last_payment_status === "confirmed_unreconciled" && <p className="cell-sub">A confirmed payment is awaiting bank matching. It has already reduced this customer balance.</p>}
    <div className="button-row collection-task-actions">
      <button type="button" className="primary" disabled={busy} onClick={onRecordPayment}>
        {paymentLabel}
      </button>
      <button type="button" className="secondary" disabled={busy} onClick={onDraftMessage}>Draft message</button>
      {insuranceObligation(item) && onPlan && <button type="button" className="secondary" disabled={busy} onClick={onPlan}>Payment plan</button>}
      <details className="collection-task-details">
        <summary>Payment details</summary>
        <dl>
          <div><dt>Original amount</dt><dd>{money(item.original_amount_cents)}</dd></div>
          <div><dt>Confirmed or posted</dt><dd>{money(item.paid_amount_cents)}</dd></div>
          <div><dt>Due date</dt><dd>{date(item.due_date)}</dd></div>
          <div><dt>Last payment date</dt><dd>{date(item.last_payment_date)}</dd></div>
        </dl>
      </details>
    </div>
  </article>;
}

export function BankMatchCard({ item, nextFollowUp, busy, onReview }: {
  item: Obligation;
  nextFollowUp: string | null;
  busy: boolean;
  onReview: () => void;
}) {
  return <article className="collection-task-card collection-task-card-muted">
    <div className="collection-task-main">
      <div><strong>{item.renter}</strong><span className="cell-sub">{item.vehicle_identification ? `Vehicle #${item.vehicle_identification}` : "Vehicle unassigned"}{item.rental_identification ? ` · Rental #${item.rental_identification}` : ""}</span></div>
      <div className="collection-task-amount"><span>Confirmed amount</span><strong>{money(item.confirmed_amount_cents ?? item.remaining_amount_cents)}</strong></div>
    </div>
    <p>{insuranceObligation(item) ? "Insurance reimbursement confirmed" : item.reason}</p>
    <div className="collection-task-meta"><span>Confirmed · bank match pending</span><span>{item.last_payment_date ? `Payment date ${date(item.last_payment_date)}` : "Payment date not recorded"}</span></div>
    <div className="button-row collection-task-actions">
      <button type="button" className="secondary" disabled={busy} onClick={onReview}>Review bank match</button>
      <span className="cell-sub">Next follow-up {date(nextFollowUp)}</span>
    </div>
  </article>;
}

export function ReviewCard({ item, nextFollowUp, onReview, onConfirm }: { item: Obligation; nextFollowUp: string | null; onReview?: () => void; onConfirm?: () => void }) {
  return <article className="collection-task-card collection-task-card-muted">
    <div className="collection-task-main">
      <div><strong>{item.renter}</strong><span className="cell-sub">{item.vehicle_identification ? `Vehicle #${item.vehicle_identification}` : "Vehicle unassigned"}{item.rental_identification ? ` · Rental #${item.rental_identification}` : ""}</span></div>
      <strong className="collection-task-amount">{money(item.remaining_amount_cents)}</strong>
    </div>
    <p>{item.reason}</p>
    <div className="collection-task-meta"><span>Internal review · not a customer payment request</span><span>Next review {date(nextFollowUp)}</span></div>
    {(onReview || onConfirm) && <div className="button-row collection-task-actions">{onReview && <button type="button" className="secondary" onClick={onReview}>Review insurance record</button>}{onConfirm && <button type="button" className="primary" onClick={onConfirm}>Confirm customer obligation</button>}</div>}
  </article>;
}

function InsuranceBankMatchDialog({ item, onClose, onMatched }: { item: Obligation; onClose: () => void; onMatched: () => void | Promise<void> }) {
  const [obligation, setObligation] = useState<any>(null);
  const [confirmation, setConfirmation] = useState<any>(null);
  const [candidates, setCandidates] = useState<any[]>([]);
  const [selected, setSelected] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [voidReason, setVoidReason] = useState("");
  const voidAttempt = useRef<{ key: string; payload: string } | null>(null);
  const insuranceId = Number(item.insurance_identification || 0);
  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        if (!insuranceId) throw new Error("Insurance record is unavailable for this bank-match task.");
        const [obligationResult, reimbursementRows] = await Promise.all([
          api<{ obligation: any }>(`/insurance-records/${insuranceId}/reimbursement-obligation`),
          api<any[]>(`/insurance-records/${insuranceId}/reimbursements`),
        ]);
        const receipt = obligationResult.obligation?.receipt_confirmations?.find((row: any) => Number(row.identification) === Number(item.source_identification));
        if (!receipt) throw new Error("The confirmed receipt was not found. Refresh the collection list and try again.");
        if (!active) return;
        setObligation(obligationResult.obligation);
        setConfirmation(receipt);
        const matches = (reimbursementRows || []).filter((row: any) => row.status === "posted"
          && Number(row.amount_cents) === Number(receipt.amount_cents)
          && (!receipt.confirmed_transaction_date || row.transaction_date === receipt.confirmed_transaction_date)
          && (!receipt.confirmed_payment_method || row.payment_method === receipt.confirmed_payment_method)
          && (!receipt.confirmed_reference || row.transaction_reference === receipt.confirmed_reference));
        setCandidates(matches);
        if (matches.length === 1) setSelected(String(matches[0].identification));
      } catch (e: any) { if (active) setError(e.message || "Could not load reimbursement matches"); }
    };
    void load();
    return () => { active = false; };
  }, [insuranceId, item.source_identification]);
  const match = async () => {
    if (!obligation || !confirmation || !selected) return;
    setBusy(true); setError("");
    try {
      await api(`/insurance-reimbursement-obligations/${obligation.identification}/receipt-confirmations/${confirmation.identification}/match`, {
        method: "POST", body: JSON.stringify({ reimbursement_identification: Number(selected) }),
      });
      await onMatched();
    } catch (e: any) { setError(e.message || "Could not match this reimbursement"); }
    finally { setBusy(false); }
  };
  const voidConfirmation = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!obligation || !confirmation || confirmation.status !== "confirmed_unreconciled") return;
    const reason = voidReason.trim();
    if (reason.length < 8) { setError("Enter a reason of at least 8 characters."); return; }
    const payload = JSON.stringify({ reason });
    const attempt = receiptAttemptFor(voidAttempt.current, payload, () => crypto.randomUUID());
    voidAttempt.current = attempt.attempt;
    if (attempt.blocked) { setError("This correction may already have been saved. Cancel and reopen before changing the reason."); return; }
    setBusy(true); setError("");
    try {
      await api(`/insurance-reimbursement-obligations/${obligation.identification}/receipt-confirmations/${confirmation.identification}/void`, { method: "POST", body: JSON.stringify({ ...JSON.parse(payload), idempotency_key: attempt.attempt.key }) });
      voidAttempt.current = null;
      await onMatched();
    } catch (e: any) { setError(e.message || "Could not void the mistaken confirmation"); }
    finally { setBusy(false); }
  };
  return <div className="modal-backdrop" role="presentation" onClick={() => !busy && onClose()}><section className="modal" role="dialog" aria-modal="true" aria-labelledby="insurance-bank-match-title" onClick={event => event.stopPropagation()}>
    <h3 id="insurance-bank-match-title">Match confirmed reimbursement</h3>
    <p>This payment was already confirmed by the customer. Matching links it to an existing posted insurance reimbursement and does not create another payment.</p>
    {error && <p className="error-text" role="alert">{error}</p>}
    {confirmation && <p><strong>Confirmed amount:</strong> {money(Number(confirmation.amount_cents))} · <strong>Date:</strong> {date(confirmation.confirmed_transaction_date || null)} · <strong>Method:</strong> {confirmation.confirmed_payment_method || "Not recorded"}</p>}
    {!error && confirmation && <>{candidates.length ? <label className="field"><span>Existing posted reimbursement</span><select value={selected} onChange={event => setSelected(event.target.value)}><option value="">Choose an exact matching payment</option>{candidates.map(row => <option key={row.identification} value={row.identification}>{date(row.transaction_date)} · {money(Number(row.amount_cents))} · {row.payment_method || "Method not recorded"}</option>)}</select></label> : <p className="cell-sub">No exact posted reimbursement matches the confirmed amount and any recorded date or method. Record or reconcile actual payment evidence first.</p>}</>}
    <div className="button-row"><button type="button" className="primary" disabled={busy || !selected || !confirmation} onClick={() => void match()}>{busy ? "Matching…" : "Match existing reimbursement"}</button><button type="button" className="secondary" disabled={busy} onClick={onClose}>Close</button></div>
    {confirmation?.status === "confirmed_unreconciled" && <details className="collection-task-details"><summary>Correction for a mistaken confirmation</summary><p>This voids the unmatched confirmation, restores the customer obligation to collections, and does not change cash or create a payment.</p><form className="form-grid" onSubmit={voidConfirmation}><label className="field wide"><span>Reason for voiding</span><textarea required minLength={8} maxLength={1000} value={voidReason} onChange={event => setVoidReason(event.target.value)} /></label><div className="wide button-row"><button className="secondary" type="submit" disabled={busy || voidReason.trim().length < 8}>{busy ? "Saving…" : "Void mistaken confirmation"}</button><button type="button" className="secondary" disabled={busy} onClick={() => { voidAttempt.current = null; setVoidReason(""); }}>Cancel correction</button></div></form></details>}
  </section></div>;
}

export function CustomerCollectionReminders({ context }: { context: Context }) {
  const [data, setData] = useState<Payload | null>(null), [error, setError] = useState(""), [busy, setBusy] = useState(false), [draft, setDraft] = useState<string | null>(null);
  const [insuranceReceiptItem, setInsuranceReceiptItem] = useState<Obligation | null>(null);
  const receiptAttempt = useRef<{ key: string; payload: string } | null>(null);
  const [receiptDraft, setReceiptDraft] = useState({ amount: "", confirmed_transaction_date: "", confirmed_payment_method: "", confirmed_reference: "", notes: "" });
  const [bankMatchItem, setBankMatchItem] = useState<Obligation | null>(null);
  const [confirmItem, setConfirmItem] = useState<Obligation | null>(null);
  const [confirmReason, setConfirmReason] = useState("");
  const [planItem, setPlanItem] = useState<Obligation | null>(null);
  const [planRemaining, setPlanRemaining] = useState(0);
  const [planIdentification, setPlanIdentification] = useState<number | undefined>();
  const [planReason, setPlanReason] = useState("");
  const [installments, setInstallments] = useState<Array<{ amount: string; due_date: string }>>([]);
  const confirmAttempt = useRef<{ key: string; payload: string } | null>(null);
  const planAttempt = useRef<{ key: string; payload: string } | null>(null);
  const load = useCallback(async () => {
    try { const next = await api<Payload>("/customer-collections/sync", { method: "POST" }); setData(next); setError(""); }
    catch (e: any) { setError(e.message || "Could not load collection reminders"); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const action = async (id: number, body: any) => {
    setBusy(true);
    try { await api(`/customer-collection-reminders/${id}/actions`, { method: "POST", body: JSON.stringify({ ...body, idempotency_key: crypto.randomUUID() }) }); await load(); }
    catch (e: any) { setError(e.message || "Could not update reminder"); }
    finally { setBusy(false); }
  };
  const followup = (id: number) => { const value = window.prompt("Set a follow-up date (YYYY-MM-DD)", data?.today); if (value === null || !value.trim()) return; void action(id, { action: "set_follow_up", date: value.trim() }); };
  const snooze = (id: number, suggestedDate: string) => { const value = window.prompt("Snooze until (YYYY-MM-DD)", suggestedDate); if (value === null || !value.trim()) return; void action(id, { action: "snooze", date: value.trim() }); };
  const configure = async () => {
    const current = data?.settings || {};
    const pre = window.prompt("Days before agreed due date for reminders, comma-separated (0 means due date)", (current.pre_due_days || [7, 3, 0]).join(",")); if (pre === null) return;
    const first = window.prompt("Days after a missed due date for the first overdue reminder", String(current.first_overdue_days || 1)); if (first === null) return;
    const overdue = window.prompt("Repeat interval in days while overdue", String(current.overdue_repeat_days || 7)); if (overdue === null) return;
    const undated = window.prompt("Repeat interval in days for undated balances", String(current.undated_repeat_days || 7)); if (undated === null) return;
    try { await api("/customer-collection-reminder-settings", { method: "PUT", body: JSON.stringify({ pre_due_days: pre.split(",").map(x => Number(x.trim())), first_overdue_days: Number(first), overdue_repeat_days: Number(overdue), undated_repeat_days: Number(undated) }) }); await load(); }
    catch (e: any) { setError(e.message || "Could not save reminder settings"); }
  };

  if (error && !data) return <section className="panel financial-section" aria-label="Customer collections"><div className="panel-heading"><div><h3>Needs your attention</h3><p role="status">{error}</p></div></div></section>;
  if (!data) return <section className="panel financial-section" aria-label="Customer collections"><p>Loading payment follow-ups…</p></section>;

  const summary = data.summary || {};
  const collections = data.collection_items || [];
  const bankMatches = data.bank_reconciliation_items || [];
  const reviews = data.review_items || [];
  const activeFollowups = (data.upcoming_followups || []).filter((state: any) => state.status === "active" && state.obligation);
  const reminderCount = (items: Obligation[]) => items.length;
  const recordPayment = (item: Obligation) => {
    if (collectionTaskAction(item) === "record_reimbursement") {
      receiptAttempt.current = null;
      setReceiptDraft({ amount: (item.remaining_amount_cents / 100).toFixed(2), confirmed_transaction_date: "", confirmed_payment_method: "", confirmed_reference: "", notes: "" });
      setInsuranceReceiptItem(item);
    } else if (collectionTaskAction(item) === "record_payment" && item.rental_identification) {
      context.openRentalPayment?.(item.rental_identification, { startWithEntry: true });
    }
  };
  const reviewBankMatch = (item: Obligation) => {
    if (collectionTaskAction(item) !== "review_bank_match") return;
    if (insuranceObligation(item)) setBankMatchItem(item);
    else if (item.rental_identification) context.openRentalPayment?.(item.rental_identification);
  };
  const reviewItem = (item: Obligation) => { if (insuranceObligation(item) && context.openInsuranceRecord) reviewInsuranceRecord(item, context.openInsuranceRecord); };
  const confirmObligation = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault(); if (!confirmItem) return;
    const payload = JSON.stringify({ amount_cents: confirmItem.original_amount_cents, reason: confirmReason.trim() });
    const attempt = receiptAttemptFor(confirmAttempt.current, payload, () => crypto.randomUUID()); confirmAttempt.current = attempt.attempt;
    if (attempt.blocked) { setError("This confirmation may already have been saved. Cancel and reopen before changing it."); return; }
    setBusy(true); setError("");
    try { await api(`/insurance-records/${confirmItem.insurance_identification || confirmItem.source_identification}/reimbursement-obligation/confirm`, { method: "POST", body: JSON.stringify({ ...JSON.parse(payload), idempotency_key: attempt.attempt.key }) }); confirmAttempt.current = null; setConfirmItem(null); setConfirmReason(""); await load(); }
    catch (e: any) { setError(e.message || "Could not confirm the customer obligation"); }
    finally { setBusy(false); }
  };
  const openPlan = async (item: Obligation) => {
    setBusy(true); setError("");
    try {
      const result = await api<{ obligation: any }>(`/insurance-reimbursement-obligations/${item.source_identification}`);
      const remaining = Number(result.obligation?.remaining_amount_cents || 0);
      if (!remaining) throw new Error("There is no remaining confirmed obligation to schedule.");
      setPlanItem(item); setPlanRemaining(remaining); setPlanIdentification(result.obligation.collection_plan?.identification);
      setPlanReason(""); setInstallments([{ amount: (remaining / 100).toFixed(2), due_date: "" }]); planAttempt.current = null;
    } catch (e: any) { setError(e.message || "Could not load the remaining obligation"); }
    finally { setBusy(false); }
  };
  const savePlan = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault(); if (!planItem) return;
    const rows = installments.map(row => ({ amount_cents: Math.round(Number(row.amount) * 100), due_date: row.due_date || null }));
    if (!installmentTotalMatches(rows, planRemaining) || !planReason.trim()) { setError("Enter a reason and installments that total the remaining balance exactly."); return; }
    const payload = JSON.stringify({ ...(planIdentification ? { plan_identification: planIdentification } : {}), reason: planReason.trim(), installments: rows });
    const attempt = receiptAttemptFor(planAttempt.current, payload, () => crypto.randomUUID()); planAttempt.current = attempt.attempt;
    if (attempt.blocked) { setError("This plan may already have been saved. Cancel and reopen before changing it."); return; }
    setBusy(true); setError("");
    try { await api(`/insurance-reimbursement-obligations/${planItem.source_identification}/plans`, { method: "POST", body: JSON.stringify({ ...JSON.parse(payload), idempotency_key: attempt.attempt.key }) }); planAttempt.current = null; setPlanItem(null); await load(); }
    catch (e: any) { setError(e.message || "Could not save the installment plan"); }
    finally { setBusy(false); }
  };
  const paymentActionAvailable = (item: Obligation) => collectionTaskAction(item) === "record_reimbursement"
    ? Boolean(item.source_identification)
    : Boolean(item.rental_identification && context.openRentalPayment);
  const submitInsuranceReceipt = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!insuranceReceiptItem) return;
    const amountCents = Math.round(Number(receiptDraft.amount) * 100);
    if (!Number.isSafeInteger(amountCents) || amountCents <= 0 || amountCents > insuranceReceiptItem.remaining_amount_cents) {
      setError("Enter an amount no greater than the remaining reimbursement balance.");
      return;
    }
    const payload = JSON.stringify({ amount_cents: amountCents, confirmed_transaction_date: receiptDraft.confirmed_transaction_date || null, confirmed_payment_method: receiptDraft.confirmed_payment_method.trim() || undefined, confirmed_reference: receiptDraft.confirmed_reference.trim() || undefined, notes: receiptDraft.notes.trim() || undefined });
    const resolvedAttempt = receiptAttemptFor(receiptAttempt.current, payload, () => crypto.randomUUID());
    receiptAttempt.current = resolvedAttempt.attempt;
    if (resolvedAttempt.blocked) {
      setError("This receipt may already have been confirmed. Cancel and reopen the form before starting a different receipt.");
      return;
    }
    setBusy(true); setError("");
    try {
      await api(`/insurance-reimbursement-obligations/${insuranceReceiptItem.source_identification}/receipts`, {
        method: "POST",
        body: JSON.stringify({
          ...JSON.parse(payload),
          idempotency_key: resolvedAttempt.attempt.key,
        }),
      });
      receiptAttempt.current = null;
      setInsuranceReceiptItem(null);
      await load();
    } catch (e: any) { setError(e.message || "Could not confirm the reimbursement receipt"); }
    finally { setBusy(false); }
  };

  return <section className="panel financial-section customer-attention" aria-label="Needs your attention">
    <div className="panel-heading">
      <div><h3>Needs your attention</h3><p>Customer collections, bank matches, and internal reviews stay separate. Undated balances are follow-ups, not overdue.</p></div>
      <div className="button-row"><button className="secondary" type="button" disabled={busy} onClick={() => void load()}>Refresh</button><button className="secondary" type="button" onClick={() => void configure()}>Reminder settings</button></div>
    </div>
    {error && <p className="error-text" role="alert">{error}</p>}
    <div className="collection-summary-grid">
      <article className="collection-summary-card"><span>Money to collect</span><strong>{money(summary.total_outstanding_cents || 0)}</strong><small>Confirmed customer balances only</small></article>
      <article className="collection-summary-card"><span>Overdue</span><strong>{money(summary.overdue_cents || 0)}</strong><small>Undated balances are excluded</small></article>
      <article className="collection-summary-card"><span>Due within 7 days</span><strong>{money(summary.due_within_7_days_cents || 0)}</strong><small>Based on recorded due dates</small></article>
    </div>

    <section className="collection-task-section" aria-label="Customer collections">
      <div className="collection-task-heading"><h4>Customer collections</h4><span>{reminderCount(collections)} customer balance{collections.length === 1 ? "" : "s"}</span></div>
      {collections.length ? <div className="collection-task-list">{collections.map(item => <CollectionCard key={item.obligation_key} item={item} today={data.today} nextFollowUp={nextFollowUpFor(item, data)} busy={busy || !paymentActionAvailable(item)} onRecordPayment={() => recordPayment(item)} onDraftMessage={() => setDraft(item.obligation_key)} onPlan={() => void openPlan(item)} />)}</div> : <p className="cell-sub">No confirmed customer balances are currently outstanding.</p>}
    </section>

    <details className="collection-task-section collection-collapsed-section">
        <summary>Scheduled follow-ups <span>{activeFollowups.length}</span></summary>
        <p className="cell-sub">Follow-up tasks stay separate from customer balances and bank matching.</p>
        {activeFollowups.length ? <div className="collection-task-list">{activeFollowups.map((state: any) => <article className="collection-task-card collection-task-card-muted" key={state.identification}>
          <div className="collection-task-main"><div><strong>{state.obligation.reminder_type === "collection" ? "Customer collection" : state.obligation.reminder_type === "bank_reconciliation" ? "Bank reconciliation" : "Internal review"}</strong><span className="cell-sub">{state.obligation.renter} · Next follow-up {date(state.next_follow_up_date)}</span></div><strong className="collection-task-amount">{money(state.obligation.remaining_amount_cents)}</strong></div>
          <div className="button-row collection-task-actions">
            {state.obligation.reminder_type === "collection" && <button className="secondary" type="button" disabled={busy} onClick={() => void action(state.identification, { action: "contacted" })}>Mark contacted</button>}
            <button className="secondary" type="button" disabled={busy} onClick={() => followup(state.identification)}>Set follow-up</button>
            <button className="secondary" type="button" disabled={busy} onClick={() => snooze(state.identification, state.next_follow_up_date)}>Snooze</button>
            <button className="secondary" type="button" disabled={busy} onClick={() => { const note = window.prompt("Collection note"); if (note?.trim()) void action(state.identification, { action: "note", detail: note.trim() }); }}>Add note</button>
          </div>
        </article>)}</div> : <p className="cell-sub">No active follow-ups are scheduled.</p>}
    </details>

    <details className="collection-task-section collection-collapsed-section">
      <summary>Bank matches pending <span>{bankMatches.length}</span></summary>
      <p className="cell-sub">These amounts are confirmed received. Matching them to bank evidence does not request another customer payment.</p>
      {bankMatches.length ? <div className="collection-task-list">{bankMatches.map(item => <BankMatchCard key={item.obligation_key} item={item} nextFollowUp={nextFollowUpFor(item, data)} busy={busy || (insuranceObligation(item) && !item.insurance_identification)} onReview={() => reviewBankMatch(item)} />)}</div> : <p className="cell-sub">No confirmed payments are waiting for bank matching.</p>}
    </details>

    <details className="collection-task-section collection-collapsed-section">
      <summary>Internal reviews <span>{reviews.length}</span></summary>
      <p className="cell-sub">Review payer arrangements and source records before treating these amounts as customer balances.</p>
      {reviews.length ? <div className="collection-task-list">{reviews.map(item => <ReviewCard key={item.obligation_key} item={item} nextFollowUp={nextFollowUpFor(item, data)} onReview={context.openInsuranceRecord ? () => reviewItem(item) : undefined} onConfirm={item.source_type === "classification_review" ? () => { setConfirmItem(item); setConfirmReason(""); confirmAttempt.current = null; } : undefined} />)}</div> : <p className="cell-sub">No insurance or payment classifications need review.</p>}
    </details>

    {data.recent_partial_payments?.length > 0 && <details className="collection-task-section collection-collapsed-section"><summary>Recent payments on accounts with open balances <span>{data.recent_partial_payments.length}</span></summary><ul>{data.recent_partial_payments.map((payment: any) => <li key={`${payment.confirmation_status}-${payment.identification}`}>{payment.renter} · {money(payment.amount_cents)} · {money(payment.remaining_balance_cents)} currently outstanding · {date(payment.transaction_date)} · {payment.confirmation_status === "posted" ? "posted" : "confirmed, awaiting bank reconciliation"}</li>)}</ul></details>}

    {insuranceReceiptItem && <div className="modal-backdrop" role="presentation" onClick={() => { if (!busy) { receiptAttempt.current = null; setInsuranceReceiptItem(null); } }}><section className="modal" role="dialog" aria-modal="true" aria-labelledby="insurance-receipt-title" onClick={event => event.stopPropagation()}><h3 id="insurance-receipt-title">Confirm reimbursement received</h3><p>Customer balance remaining {money(insuranceReceiptItem.remaining_amount_cents)}. This confirmation reduces the customer balance and creates a separate bank-match task. It does not record cash or mark the bank match complete.</p>{error && <p className="error-text" role="alert">{error}</p>}<form className="form-grid" onSubmit={submitInsuranceReceipt}>
      <label className="field"><span>Amount received</span><NumericInput required min="0.01" max={(insuranceReceiptItem.remaining_amount_cents / 100).toFixed(2)} step="0.01" value={receiptDraft.amount} onChange={event => setReceiptDraft({ ...receiptDraft, amount: event.target.value })} /></label>
      <label className="field"><span>Payment date, if known</span><input type="date" value={receiptDraft.confirmed_transaction_date} onChange={event => setReceiptDraft({ ...receiptDraft, confirmed_transaction_date: event.target.value })} /></label>
      <label className="field"><span>Payment method, if known</span><input maxLength={40} value={receiptDraft.confirmed_payment_method} onChange={event => setReceiptDraft({ ...receiptDraft, confirmed_payment_method: event.target.value })} /></label>
      <label className="field"><span>Reference, if known</span><input maxLength={120} value={receiptDraft.confirmed_reference} onChange={event => setReceiptDraft({ ...receiptDraft, confirmed_reference: event.target.value })} /></label>
      <label className="field wide"><span>Notes, optional</span><input maxLength={1000} value={receiptDraft.notes} onChange={event => setReceiptDraft({ ...receiptDraft, notes: event.target.value })} /></label>
      <div className="wide button-row"><button className="primary" type="submit" disabled={busy}>{busy ? "Saving…" : "Confirm payment received"}</button><button type="button" className="secondary" disabled={busy} onClick={() => { receiptAttempt.current = null; setInsuranceReceiptItem(null); }}>Cancel</button></div>
    </form></section></div>}
    {confirmItem && <div className="modal-backdrop" role="presentation" onClick={() => { if (!busy) { confirmAttempt.current = null; setConfirmItem(null); } }}><section className="modal" role="dialog" aria-modal="true" aria-labelledby="confirm-obligation-title" onClick={event => event.stopPropagation()}><h3 id="confirm-obligation-title">Confirm customer obligation</h3><p>This records the existing expected reimbursement as a customer collection obligation. It does not record a payment, date, method, receivable, cash, or journal entry.</p>{error && <p className="error-text" role="alert">{error}</p>}<form className="form-grid" onSubmit={confirmObligation}><label className="field"><span>Recorded expected reimbursement</span><input readOnly value={(confirmItem.original_amount_cents / 100).toFixed(2)} /></label><label className="field wide"><span>Confirmation reason</span><textarea required maxLength={1000} value={confirmReason} onChange={event => setConfirmReason(event.target.value)} /></label><div className="wide button-row"><button className="primary" type="submit" disabled={busy || !confirmReason.trim()}>{busy ? "Saving…" : "Confirm obligation"}</button><button type="button" className="secondary" disabled={busy} onClick={() => { confirmAttempt.current = null; setConfirmItem(null); }}>Cancel</button></div></form></section></div>}
    {planItem && <div className="modal-backdrop" role="presentation" onClick={() => { if (!busy) { planAttempt.current = null; setPlanItem(null); } }}><section className="modal" role="dialog" aria-modal="true" aria-labelledby="insurance-plan-title" onClick={event => event.stopPropagation()}><h3 id="insurance-plan-title">Installment plan</h3><p>Remaining confirmed obligation {money(planRemaining)}. This schedule does not mark payments received or create accounting entries.</p>{error && <p className="error-text" role="alert">{error}</p>}<form className="form-grid" onSubmit={savePlan}><label className="field wide"><span>Plan reason</span><textarea required maxLength={1000} value={planReason} onChange={event => setPlanReason(event.target.value)} /></label>{installments.map((row, index) => <div className="field wide" key={index}><span>Installment {index + 1}</span><div className="button-row"><NumericInput aria-label={`Installment ${index + 1} amount`} min="0.01" step="0.01" value={row.amount} onChange={event => setInstallments(current => current.map((entry, i) => i === index ? { ...entry, amount: event.target.value } : entry))} /><input aria-label={`Installment ${index + 1} due date, optional`} type="date" value={row.due_date} onChange={event => setInstallments(current => current.map((entry, i) => i === index ? { ...entry, due_date: event.target.value } : entry))} /><button type="button" className="secondary" disabled={installments.length <= 1} onClick={() => setInstallments(current => current.filter((_, i) => i !== index))}>Remove</button></div></div>)}<button type="button" className="secondary wide" onClick={() => setInstallments(current => [...current, { amount: "0.00", due_date: "" }])}>Add installment</button><p className="wide cell-sub">Total {money(installments.reduce((sum, row) => sum + Math.round(Number(row.amount || 0) * 100), 0))} · must equal {money(planRemaining)} exactly</p><div className="wide button-row"><button className="primary" type="submit" disabled={busy || !planReason.trim()}>{busy ? "Saving…" : planIdentification ? "Update plan" : "Save plan"}</button><button type="button" className="secondary" disabled={busy} onClick={() => { planAttempt.current = null; setPlanItem(null); }}>Cancel</button></div></form></section></div>}
    {bankMatchItem && insuranceObligation(bankMatchItem) && <InsuranceBankMatchDialog item={bankMatchItem} onClose={() => setBankMatchItem(null)} onMatched={async () => { setBankMatchItem(null); await load(); }} />}
    {draft !== null && <div className="modal-backdrop" role="presentation" onClick={() => setDraft(null)}><section className="modal" role="dialog" aria-modal="true" aria-labelledby="collection-draft-title" onClick={event => event.stopPropagation()}><h3 id="collection-draft-title">Draft payment reminder</h3><p>{(() => { const row = collections.find(x => x.obligation_key === draft); return row ? `Hi ${row.renter}, our records show ${money(row.remaining_amount_cents)} outstanding for ${row.reason}. Please let me know if you have already sent payment or would like to discuss a payment date.` : "Customer balance could not be found."; })()}</p><p>This is a draft only. Nothing is sent.</p><button className="secondary" onClick={() => setDraft(null)}>Close</button></section></div>}
  </section>;
}
