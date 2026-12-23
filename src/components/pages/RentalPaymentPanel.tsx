import { useEffect, useState } from "react";
import { NumericInput } from "../NumericInput";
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
type Installment={identification:number;installment_number:number;service_start:string;service_end:string;issue_date:string;due_date:string;amount_cents:number;paid_cents:number;outstanding_cents:number;status:string};

type Summary = {
  contract_amount_cents: number | null;
  total_received_cents: number;
  total_refunded_cents: number;
  remaining_balance_cents: number | null;
  overpaid_cents: number | null;
  payment_status: string;
  deposit_held_cents: number;
  installment_paid_cents?:number;
  installment_outstanding_cents?:number;
  unallocated_credit_cents?:number;
};
type RentalSummary = { start_date: string; end_date: string; rental_type?:string; renter?:string; vehicle_identification?:number; monthly_rate?:number; included_km_per_month?:number; carry_forward_policy?:string; excess_km_rate?:number; insurance_responsibility?:string };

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
  const [installments,setInstallments]=useState<Installment[]>([]);
  const [mileage,setMileage]=useState<any[]>([]);
  const [contractHistory,setContractHistory]=useState<any[]>([]);
  const [allocationDraft,setAllocationDraft]=useState({payment_identification:"",installment_identification:"",amount:""});
  const [odometerDraft,setOdometerDraft]=useState({period_start:"",period_end:"",reading_date:today(),odometer_km:"",adjustment_reason:""});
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
    idempotency_key: crypto.randomUUID(),
  });
  const [adjustment, setAdjustment] = useState({ effective_date: today(), new_end_date: "", delta: "", reason: "" });
  const load = async () => {
    try {
      const result = await api<{ payments: Payment[]; summary: Summary; rental: RentalSummary; installments:Installment[] }>(`/rentals/${rentalId}/payments`);
      setPayments(result.payments);
      setSummary(result.summary);
      setRental(result.rental);
      setInstallments(result.installments||[]);
      if(result.rental?.rental_type==='monthly') { const ledger=await api<any>(`/rentals/${rentalId}/monthly-ledger`);setMileage(ledger.mileage||[]);setContractHistory(ledger.history||[]); }
    } catch (e: any) {
      setError(e.message);
    }
  };
  const submitAllocation=async(event:FormEvent)=>{event.preventDefault();setBusy(true);setError("");try{await api(`/rentals/${rentalId}/installment-allocations`,{method:"POST",body:JSON.stringify({payment_identification:Number(allocationDraft.payment_identification),allocations:[{installment_identification:Number(allocationDraft.installment_identification),amount_cents:moneyToCents(Number(allocationDraft.amount))}],replace_existing:true,reason:"Manual customer payment allocation"})});setAllocationDraft(p=>({...p,amount:""}));await load();onChanged();}catch(e:any){setError(e.message);}finally{setBusy(false);}};
  const submitOdometer=async(event:FormEvent)=>{event.preventDefault();setBusy(true);setError("");try{await api(`/rentals/${rentalId}/monthly-ledger/odometer`,{method:"POST",body:JSON.stringify({...odometerDraft,odometer_km:Number(odometerDraft.odometer_km)})});setOdometerDraft(p=>({...p,odometer_km:"",adjustment_reason:""}));await load();onChanged();}catch(e:any){setError(e.message);}finally{setBusy(false);}};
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
        }),
      });
      setDraft((previous) => ({ ...previous, amount: "", transaction_reference: "", notes: "", idempotency_key: crypto.randomUUID() }));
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
      {rental?.rental_type==="monthly"&&<><h4>Monthly contract</h4><div className="payment-summary-grid"><div><span>Contract</span><strong>#{rentalId} · {rental.renter}</strong></div><div><span>Vehicle ID</span><strong>{rental.vehicle_identification}</strong></div><div><span>Service period</span><strong>{rental.start_date} – {rental.end_date}</strong></div><div><span>Monthly amount</span><strong>{money(Number(rental.monthly_rate||0))}</strong></div><div><span>Included km / month</span><strong>{Number(rental.included_km_per_month||0).toLocaleString()}</strong></div><div><span>Mileage rollover</span><strong>{rental.carry_forward_policy}</strong></div><div><span>Excess rate</span><strong>{money(Number(rental.excess_km_rate||0))}/km</strong></div><div><span>Insurance</span><strong>{rental.insurance_responsibility}</strong></div></div>
        <h4>Installments and receivables</h4><div className="table-panel"><table><thead><tr><th>#</th><th>Service period</th><th>Issued / due</th><th>Amount</th><th>Paid</th><th>Outstanding</th><th>Status</th></tr></thead><tbody>{installments.map(i=><tr key={i.identification}><td>{i.installment_number}</td><td>{i.service_start} – {i.service_end}</td><td>{i.issue_date} / {i.due_date}</td><td>{money(i.amount_cents/100)}</td><td>{money(i.paid_cents/100)}</td><td>{money(i.outstanding_cents/100)}</td><td>{i.status}</td></tr>)}</tbody></table></div>
        {payments.some(p=>p.payment_type==="rental_receipt"&&p.status==="posted")&&installments.some(i=>i.outstanding_cents>0)&&<form className="form-grid payment-entry-form" onSubmit={submitAllocation}><label className="field"><span>Receipt / refund</span><select required value={allocationDraft.payment_identification} onChange={e=>setAllocationDraft(p=>({...p,payment_identification:e.target.value}))}><option value="">Choose transaction</option>{payments.filter(p=>["rental_receipt","rental_refund"].includes(p.payment_type)&&p.status==="posted").map(p=><option key={p.identification} value={p.identification}>#{p.identification} · {p.payment_type} · {money(p.amount_cents/100)}</option>)}</select></label><label className="field"><span>Installment</span><select required value={allocationDraft.installment_identification} onChange={e=>setAllocationDraft(p=>({...p,installment_identification:e.target.value}))}><option value="">Choose installment</option>{installments.filter(i=>i.status!=="cancelled").map(i=><option key={i.identification} value={i.identification}>#{i.installment_number} · due {i.due_date} · balance {money(i.outstanding_cents/100)}</option>)}</select></label><label className="field"><span>Allocate (CAD)</span><NumericInput required min="0.01" step="0.01" value={allocationDraft.amount} onChange={e=>setAllocationDraft(p=>({...p,amount:e.target.value}))}/></label><div className="wide"><button className="secondary" disabled={busy}>Allocate payment</button></div></form>}
        <h4>Mileage history</h4><div className="table-panel"><table><thead><tr><th>Period</th><th>Odometer</th><th>Driven</th><th>Available</th><th>Excess</th><th>Carry forward</th><th>Charge</th></tr></thead><tbody>{mileage.map(row=><tr key={row.identification}><td>{row.period_start} – {row.period_end}<span className="cell-sub">Reading {row.reading_date}</span></td><td>{Number(row.odometer_km).toLocaleString()} km</td><td>{Number(row.actual_km).toLocaleString()} km</td><td>{Number(row.available_km).toLocaleString()} km</td><td>{Number(row.excess_km).toLocaleString()} km</td><td>{Number(row.carry_forward_km).toLocaleString()} km</td><td>{money(Number(row.excess_charge_cents)/100)}</td></tr>)}</tbody></table></div>
        <form className="form-grid payment-entry-form" onSubmit={submitOdometer}><label className="field"><span>Billing period start</span><input required type="date" value={odometerDraft.period_start} onChange={e=>setOdometerDraft(p=>({...p,period_start:e.target.value}))}/></label><label className="field"><span>Billing period end</span><input required type="date" value={odometerDraft.period_end} onChange={e=>setOdometerDraft(p=>({...p,period_end:e.target.value}))}/></label><label className="field"><span>Reading date</span><input required type="date" value={odometerDraft.reading_date} onChange={e=>setOdometerDraft(p=>({...p,reading_date:e.target.value}))}/></label><label className="field"><span>Odometer (km)</span><NumericInput required min="0" value={odometerDraft.odometer_km} onChange={e=>setOdometerDraft(p=>({...p,odometer_km:e.target.value}))}/></label><label className="field wide"><span>Correction reason, if applicable</span><input value={odometerDraft.adjustment_reason} onChange={e=>setOdometerDraft(p=>({...p,adjustment_reason:e.target.value}))}/></label><div className="wide"><button className="secondary" disabled={busy}>Record monthly odometer</button></div></form>
        <details><summary>Contract history</summary><ul>{contractHistory.map(row=><li key={row.identification}>{row.effective_date}: {row.reason} · through {row.contract_end} · {money(row.monthly_rate_cents/100)}/month</li>)}</ul></details>
      </>}
      <div className="payment-summary-grid">
        <div><span>Contract amount</span><strong>{summary?.contract_amount_cents == null ? "Needs review" : money(summary.contract_amount_cents / 100)}</strong></div>
        <div><span>Cash received</span><strong>{money((summary?.total_received_cents || 0) / 100)}</strong></div>
        <div><span>Refunded</span><strong>{money((summary?.total_refunded_cents || 0) / 100)}</strong></div>
        <div><span>Customer balance</span><strong>{summary?.remaining_balance_cents == null ? "Needs review" : money(summary.remaining_balance_cents / 100)}</strong></div>
        {rental?.rental_type==="monthly"&&<><div><span>Allocated to installments</span><strong>{money((summary?.installment_paid_cents||0)/100)}</strong></div><div><span>Installment balance</span><strong>{money((summary?.installment_outstanding_cents||0)/100)}</strong></div><div><span>Unallocated customer credit</span><strong>{money((summary?.unallocated_credit_cents||0)/100)}</strong></div></>}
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
          <label className="field"><span>Amount (CAD)</span><NumericInput required min="0.01" step="0.01" value={draft.amount} onChange={(e) => set("amount", e.target.value)} /></label>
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
          <label className="field"><span>Contract amount change (CAD)</span><NumericInput step="0.01" value={adjustment.delta} onChange={(e) => setAdjustment((p) => ({ ...p, delta: e.target.value }))} placeholder="Negative for reduction; omit for early-return calculation" /></label>
          <label className="field wide"><span>Reason</span><input required minLength={8} value={adjustment.reason} onChange={(e) => setAdjustment((p) => ({ ...p, reason: e.target.value }))} /></label>
          <p className="cell-sub wide">Extensions add service from the old end date. An early return reverses the unearned contract total based on the return date. Posted periods are preserved with traceable adjustment journals.</p>
          <div className="wide"><button className="primary" disabled={busy}>{busy ? "Saving…" : "Save contract adjustment"}</button></div>
        </form>
      </details>
    </section>
  );
}
