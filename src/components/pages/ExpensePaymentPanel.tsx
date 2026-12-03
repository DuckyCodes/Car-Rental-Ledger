import { useEffect, useState } from "react";
import { NumericInput } from "../NumericInput";
import type { FormEvent } from "react";
import { api } from "../../api";
import { money, today } from "../../model";
import type { AccountingEntity } from "../../model";
import { moneyToCents } from "../../accountingCore";

type Payment = {
  identification: number;
  amount_cents: number;
  transaction_date: string;
  payment_method: string;
  transaction_reference: string;
  funding_source: string;
  status: string;
};
type Summary = { amount_cents: number; paid_cents: number; pending_cents: number; remaining_cents: number; status: string };

export function ExpensePaymentPanel({
  expenseId,
  entities,
  onChanged,
}: {
  expenseId: number;
  entities: AccountingEntity[];
  onChanged: () => void;
}) {
  const [payments, setPayments] = useState<Payment[]>([]);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState({ amount: "", transaction_date: today(), payment_method: "bank transfer", transaction_reference: "", funding_source: "business_account", entity_identification: String(entities[0]?.identification || ""), notes: "" });
  const load = async () => {
    try {
      const result = await api<{ payments: Payment[]; summary: Summary }>(`/expenses/${expenseId}/payments`);
      setPayments(result.payments);
      setSummary(result.summary);
    } catch (e: any) { setError(e.message); }
  };
  useEffect(() => { void load(); }, [expenseId]);
  const set = (key: string, value: string) => setDraft((previous) => ({ ...previous, [key]: value }));
  const submit = async (event: FormEvent) => {
    event.preventDefault(); setBusy(true); setError("");
    try {
      await api(`/expenses/${expenseId}/payments`, { method: "POST", body: JSON.stringify({
        ...draft, amount_cents: moneyToCents(Number(draft.amount)), entity_identification: Number(draft.entity_identification), idempotency_key: crypto.randomUUID(),
      }) });
      setDraft((previous) => ({ ...previous, amount: "", transaction_reference: "", notes: "" }));
      await load(); onChanged();
    } catch (e: any) { setError(e.message); }
    finally { setBusy(false); }
  };
  const voidPayment = async (payment: Payment) => {
    const reason = window.prompt("Reason for voiding this payment:");
    if (!reason?.trim()) return;
    try {
      await api(`/expenses/${expenseId}/payments/${payment.identification}/void`, { method: "POST", body: JSON.stringify({ reason }) });
      await load(); onChanged();
    } catch (e: any) { setError(e.message); }
  };
  return <div className="payment-panel">
    <div className="payment-summary-grid">
      <div><span>Expense incurred</span><strong>{money((summary?.amount_cents || 0) / 100)}</strong></div>
      <div><span>Paid</span><strong>{money((summary?.paid_cents || 0) / 100)}</strong></div>
      <div><span>Pending</span><strong>{money((summary?.pending_cents || 0) / 100)}</strong></div>
      <div><span>Remaining payable</span><strong>{money((summary?.remaining_cents || 0) / 100)}</strong></div>
      <div><span>Status</span><strong>{summary?.status.replace(/_/g, " ") || "Loading…"}</strong></div>
    </div>
    <form className="form-grid payment-entry-form" onSubmit={submit}>
      <label className="field"><span>Payment amount (CAD)</span><NumericInput required min="0.01" step="0.01" value={draft.amount} onChange={(e) => set("amount", e.target.value)} /></label>
      <label className="field"><span>Payment date</span><input required type="date" value={draft.transaction_date} onChange={(e) => set("transaction_date", e.target.value)} /></label>
      <label className="field"><span>Method</span><select value={draft.payment_method} onChange={(e) => set("payment_method", e.target.value)}><option>bank transfer</option><option>credit card</option><option>e-transfer</option><option>cash</option><option>cheque</option><option>other</option></select></label>
      <label className="field"><span>Funding source</span><select value={draft.funding_source} onChange={(e) => set("funding_source", e.target.value)}><option value="business_account">Business account</option><option value="shareholder_loan">Paid personally · shareholder loan</option><option value="shareholder_contribution">Paid personally · contribution</option></select></label>
      <label className="field"><span>Entity</span><select required value={draft.entity_identification} onChange={(e) => set("entity_identification", e.target.value)}>{entities.map((entity) => <option key={entity.identification} value={entity.identification}>{entity.name}</option>)}</select></label>
      <label className="field"><span>Reference</span><input value={draft.transaction_reference} onChange={(e) => set("transaction_reference", e.target.value)} /></label>
      <label className="field"><span>Notes</span><input value={draft.notes} onChange={(e) => set("notes", e.target.value)} /></label>
      {error && <div className="form-error wide">{error}</div>}
      <div className="wide"><button className="primary" disabled={busy}>{busy ? "Saving…" : "Record payment"}</button></div>
    </form>
    <h4>Payment history</h4>
    {payments.length ? <div className="table-panel"><table><thead><tr><th>Date</th><th>Method / funding source</th><th>Reference</th><th>Status</th><th>Amount</th><th /></tr></thead><tbody>
      {payments.map((payment) => <tr key={payment.identification}><td>{payment.transaction_date}</td><td>{payment.payment_method} · {payment.funding_source.replace(/_/g, " ")}</td><td>{payment.transaction_reference || "—"}</td><td>{payment.status}</td><td>{money(payment.amount_cents / 100)}</td><td>{payment.status === "posted" && <button type="button" className="text-button" onClick={() => voidPayment(payment)}>Void</button>}</td></tr>)}
    </tbody></table></div> : <p className="cell-sub">No payments recorded.</p>}
  </div>;
}
