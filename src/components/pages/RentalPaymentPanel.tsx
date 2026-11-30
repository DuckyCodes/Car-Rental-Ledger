import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { api } from "../../api";
import { money, today } from "../../model";
import type { AccountingEntity } from "../../model";
import { moneyToCents } from "../../accountingCore";

type Payment = {
  identification: number;
  payment_type: string;
  amount_cents: number;
  transaction_date: string;
  payment_method: string;
  transaction_reference: string;
  status: string;
  notes: string;
};

type Summary = {
  contract_amount_cents: number | null;
  total_received_cents: number;
  total_refunded_cents: number;
  remaining_balance_cents: number | null;
  overpaid_cents: number | null;
  payment_status: string;
  deposit_held_cents: number;
};
type RentalSummary = { start_date: string; end_date: string };

export function RentalPaymentPanel({
  rentalId,
  entities,
  onChanged,
}: {
  rentalId: number;
  entities: AccountingEntity[];
  onChanged: () => void;
}) {
  const [payments, setPayments] = useState<Payment[]>([]);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [rental, setRental] = useState<RentalSummary | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [draft, setDraft] = useState({
    payment_type: "rental_receipt",
    amount: "",
    transaction_date: today(),
    payment_method: "e-transfer",
    transaction_reference: "",
    entity_identification: String(entities[0]?.identification || ""),
    status: "posted",
    notes: "",
  });
  const [adjustment, setAdjustment] = useState({ effective_date: today(), new_end_date: "", delta: "", reason: "" });
  const load = async () => {
    try {
      const result = await api<{ payments: Payment[]; summary: Summary; rental: RentalSummary }>(`/rentals/${rentalId}/payments`);
      setPayments(result.payments);
      setSummary(result.summary);
      setRental(result.rental);
    } catch (e: any) {
      setError(e.message);
    }
  };
  const saveAdjustment = async (event: FormEvent) => {
    event.preventDefault(); setBusy(true); setError("");
    try {
      await api(`/rentals/${rentalId}/contract-adjustments`, { method: "POST", body: JSON.stringify({
        effective_date: adjustment.effective_date,
        new_end_date: adjustment.new_end_date || undefined,
        delta_cents: adjustment.delta === "" ? undefined : moneyToCents(Number(adjustment.delta)),
        reason: adjustment.reason,
      }) });
      setAdjustment((previous) => ({ ...previous, delta: "", new_end_date: "", reason: "" }));
      await load(); onChanged();
    } catch (e: any) { setError(e.message); }
    finally { setBusy(false); }
  };
  useEffect(() => { void load(); }, [rentalId]);
  const set = (key: string, value: string) => setDraft((previous) => ({ ...previous, [key]: value }));
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api(`/rentals/${rentalId}/payments`, {
        method: "POST",
        body: JSON.stringify({
          ...draft,
          amount_cents: moneyToCents(Number(draft.amount)),
          entity_identification: Number(draft.entity_identification),
          idempotency_key: crypto.randomUUID(),
        }),
      });
      setDraft((previous) => ({ ...previous, amount: "", transaction_reference: "", notes: "" }));
      await load();
      onChanged();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const voidPayment = async (payment: Payment) => {
    const reason = window.prompt("Reason for voiding this payment:");
    if (!reason?.trim()) return;
    try {
      await api(`/rentals/${rentalId}/payments/${payment.identification}/void`, {
        method: "POST",
        body: JSON.stringify({ reason }),
      });
      await load();
      onChanged();
    } catch (e: any) {
      setError(e.message);
    }
  };
  const statusLabel = (status: string) => ({ unpaid: "Unpaid", partially_paid: "Partially paid", paid: "Paid", overpaid: "Overpaid", refunded: "Refunded", partially_refunded: "Partially refunded", needs_review: "Contract amount needs review" } as Record<string, string>)[status] || status;
  return (
    <section className="payment-panel">
      <div className="payment-summary-grid">
        <div><span>Contract amount</span><strong>{summary?.contract_amount_cents == null ? "Needs review" : money(summary.contract_amount_cents / 100)}</strong></div>
        <div><span>Cash received</span><strong>{money((summary?.total_received_cents || 0) / 100)}</strong></div>
        <div><span>Refunded</span><strong>{money((summary?.total_refunded_cents || 0) / 100)}</strong></div>
        <div><span>Customer balance</span><strong>{summary?.remaining_balance_cents == null ? "Needs review" : money(summary.remaining_balance_cents / 100)}</strong></div>
        <div><span>Payment status</span><strong>{summary ? statusLabel(summary.payment_status) : "Loading…"}</strong></div>
        <div><span>Deposit held</span><strong>{money((summary?.deposit_held_cents || 0) / 100)}</strong></div>
      </div>
      <button type="button" className="secondary" onClick={() => setOpen((value) => !value)}>
        {open ? "Close payment entry" : "Record payment or deposit"}
      </button>
      {open && (
        <form className="form-grid payment-entry-form" onSubmit={submit}>
          <label className="field"><span>Transaction</span><select value={draft.payment_type} onChange={(e) => set("payment_type", e.target.value)}>
            <option value="rental_receipt">Rental payment received</option>
            <option value="rental_refund">Rental refund paid</option>
            <option value="deposit_receipt">Refundable deposit received</option>
            <option value="deposit_refund">Deposit refund paid</option>
            <option value="deposit_retained">Deposit retained against claim</option>
          </select></label>
          <label className="field"><span>Amount (CAD)</span><input required type="number" min="0.01" step="0.01" value={draft.amount} onChange={(e) => set("amount", e.target.value)} /></label>
          <label className="field"><span>Transaction date</span><input required type="date" value={draft.transaction_date} onChange={(e) => set("transaction_date", e.target.value)} /></label>
          <label className="field"><span>Method</span><select value={draft.payment_method} onChange={(e) => set("payment_method", e.target.value)}>
            <option>cash</option><option>credit card</option><option>e-transfer</option><option>bank transfer</option><option>cheque</option><option>other</option>
          </select></label>
          <label className="field"><span>Business entity</span><select required value={draft.entity_identification} onChange={(e) => set("entity_identification", e.target.value)}>
            <option value="">Choose entity</option>{entities.map((entity) => <option key={entity.identification} value={entity.identification}>{entity.name}</option>)}
          </select></label>
          <label className="field"><span>Status</span><select value={draft.status} onChange={(e) => set("status", e.target.value)}><option value="posted">Completed / cleared</option><option value="pending">Pending</option></select></label>
          <label className="field"><span>Transaction reference</span><input value={draft.transaction_reference} onChange={(e) => set("transaction_reference", e.target.value)} /></label>
          <label className="field"><span>Reason / notes</span><input value={draft.notes} onChange={(e) => set("notes", e.target.value)} /></label>
          {error && <div className="form-error wide">{error}</div>}
          <div className="wide"><button className="primary" disabled={busy}>{busy ? "Saving…" : "Save transaction"}</button></div>
        </form>
      )}
      <h4>Payment history</h4>
      {payments.length ? <div className="table-panel"><table><thead><tr><th>Date</th><th>Transaction</th><th>Method / reference</th><th>Status</th><th>Amount</th><th /></tr></thead><tbody>
        {payments.map((payment) => <tr key={payment.identification}><td>{payment.transaction_date}</td><td>{payment.payment_type.replace(/_/g, " ")}</td><td>{payment.payment_method}{payment.transaction_reference ? <span className="cell-sub">{payment.transaction_reference}</span> : null}</td><td>{payment.status}</td><td>{money(payment.amount_cents / 100)}</td><td>{payment.status === "posted" && <button type="button" className="text-button" onClick={() => voidPayment(payment)}>Void</button>}</td></tr>)}
      </tbody></table></div> : <p className="cell-sub">No payment events recorded yet.</p>}
      <details className="contract-adjustment">
        <summary>Extension, early return, cancellation, or price change</summary>
        <form className="form-grid payment-entry-form" onSubmit={saveAdjustment}>
          <label className="field"><span>Effective date</span><input required type="date" value={adjustment.effective_date} onChange={(e) => setAdjustment((p) => ({ ...p, effective_date: e.target.value }))} /></label>
          <label className="field"><span>New service end date (optional)</span><input type="date" min={rental?.start_date} value={adjustment.new_end_date} onChange={(e) => setAdjustment((p) => ({ ...p, new_end_date: e.target.value }))} /></label>
          <label className="field"><span>Contract amount change (CAD)</span><input type="number" step="0.01" value={adjustment.delta} onChange={(e) => setAdjustment((p) => ({ ...p, delta: e.target.value }))} placeholder="Negative for reduction; omit for early-return calculation" /></label>
          <label className="field wide"><span>Reason</span><input required minLength={8} value={adjustment.reason} onChange={(e) => setAdjustment((p) => ({ ...p, reason: e.target.value }))} /></label>
          <p className="cell-sub wide">Extensions add service from the old end date. An early return reverses the unearned contract total based on the return date. Posted periods are preserved with traceable adjustment journals.</p>
          <div className="wide"><button className="primary" disabled={busy}>{busy ? "Saving…" : "Save contract adjustment"}</button></div>
        </form>
      </details>
    </section>
  );
}
