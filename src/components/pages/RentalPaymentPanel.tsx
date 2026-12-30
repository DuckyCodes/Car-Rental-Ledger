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
type PaymentReconciliation = {
  identification: number;
  confirmation_type: "payment_amount" | "balance_due";
  payment_type: string;
  amount_cents: number;
  confirmed_transaction_date: string | null;
  confirmed_payment_method: string;
  confirmed_reference: string;
  notes: string;
  status: "confirmed_unreconciled" | "resolved";
  resolution_payment_identification: number | null;
  applies_to_reconciliation_identification?: number | null;
  created_at: string;
  clearing_identification?:number|null;
  clearing_status?:"awaiting_bank"|"matched"|null;
  clearing_journal_entry_identification?:number|null;
  clearing_payment_identification?:number|null;
};
type ReimbursementReceiptRow={identification:number;allocation_identification:number;transaction_date:string;amount_cents:number;payment_method:string;receiving_bank:string;status:string;allocation_type:string;allocation_amount_cents:number;allocation_description:string;insurance_identification:number|null};
type Installment={identification:number;installment_number:number;service_start:string;service_end:string;issue_date:string;due_date:string;amount_cents:number;paid_cents:number;outstanding_cents:number;status:string};
type CollectionPlanInstallment={identification:number;ordinal:number;amount_cents:number;due_date:string|null;allocated_cents:number;remaining_cents:number;status:string};
type CollectionPlan={identification:number;source_management_balance_identification:number;version:number;status:string;total_cents:number;installments:CollectionPlanInstallment[];versions?:any[];allocation_history:any[]};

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
  initiallyOpen = false,
}: {
  rentalId: number;
  entities: AccountingEntity[];
  onChanged: () => void;
  initiallyOpen?: boolean;
}) {
  const [payments, setPayments] = useState<Payment[]>([]);
  const [reimbursementReceipts,setReimbursementReceipts]=useState<ReimbursementReceiptRow[]>([]);
  const [paymentReconciliations, setPaymentReconciliations] = useState<PaymentReconciliation[]>([]);
  const [confirmedPaymentUnreconciledCents, setConfirmedPaymentUnreconciledCents] = useState(0);
  const [confirmedBalanceDueUnreconciledCents, setConfirmedBalanceDueUnreconciledCents] = useState(0);
  const [confirmedRentalReceiptUnreconciledCents, setConfirmedRentalReceiptUnreconciledCents] = useState(0);
  const [confirmedDepositReceiptUnreconciledCents, setConfirmedDepositReceiptUnreconciledCents] = useState(0);
  const [renterDueAfterConfirmedReceiptsCents, setRenterDueAfterConfirmedReceiptsCents] = useState<number|null>(null);
  const [managementBalanceReconciliationId,setManagementBalanceReconciliationId]=useState<number|null>(null);
  const [managementBalanceSnapshotCents,setManagementBalanceSnapshotCents]=useState<number|null>(null);
  const [managementBalanceConfirmedPaymentsCents,setManagementBalanceConfirmedPaymentsCents]=useState(0);
  const [managementBalanceRemainingCents,setManagementBalanceRemainingCents]=useState<number|null>(null);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [rental, setRental] = useState<RentalSummary | null>(null);
  const [installments,setInstallments]=useState<Installment[]>([]);
  const [collectionPlans,setCollectionPlans]=useState<CollectionPlan[]>([]);
  const [collectionPlanDraft,setCollectionPlanDraft]=useState<{amount:string;due_date:string}[]>([{amount:"",due_date:""}]);
  const [collectionPlanReason,setCollectionPlanReason]=useState("");
  const [collectionAllocationDraft,setCollectionAllocationDraft]=useState({plan_identification:"",installment_identification:"",source_type:"confirmed_receipt",source_identification:"",amount:""});
  const [mileage,setMileage]=useState<any[]>([]);
  const [contractHistory,setContractHistory]=useState<any[]>([]);
  const [allocationDraft,setAllocationDraft]=useState({payment_identification:"",installment_identification:"",amount:""});
  const [reconciliationDraft,setReconciliationDraft]=useState({confirmation_type:"payment_amount",payment_type:"rental_receipt",amount:"",confirmed_transaction_date:"",confirmed_payment_method:"",confirmed_reference:"",applies_to_reconciliation_identification:"",notes:"",idempotency_key:crypto.randomUUID()});
  const [resolvePaymentIds,setResolvePaymentIds]=useState<Record<number,string>>({});
  const [clearingMatchDrafts,setClearingMatchDrafts]=useState<Record<number,{transaction_date:string;payment_method:string;transaction_reference:string}>>({});
  const [odometerDraft,setOdometerDraft]=useState({period_start:"",period_end:"",reading_date:today(),odometer_km:"",adjustment_reason:""});
  const [open, setOpen] = useState(initiallyOpen);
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
      const result = await api<{ payments: Payment[]; payment_reconciliations?:PaymentReconciliation[]; collection_plans?:CollectionPlan[]; confirmed_payment_unreconciled_cents?:number; confirmed_balance_due_unreconciled_cents?:number; confirmed_rental_receipt_unreconciled_cents?:number; confirmed_deposit_receipt_unreconciled_cents?:number; renter_due_after_confirmed_receipts_cents?:number|null; management_balance_reconciliation_identification?:number|null; management_balance_snapshot_cents?:number|null; management_balance_confirmed_payments_cents?:number; management_balance_remaining_cents?:number|null; summary: Summary; rental: RentalSummary; installments:Installment[] }>(`/rentals/${rentalId}/payments`);
      setPayments(result.payments);
      setReimbursementReceipts(await api<ReimbursementReceiptRow[]>(`/rentals/${rentalId}/reimbursement-receipts`));
      setPaymentReconciliations(result.payment_reconciliations||[]);
      setConfirmedPaymentUnreconciledCents(Number(result.confirmed_payment_unreconciled_cents||0));
      setConfirmedBalanceDueUnreconciledCents(Number(result.confirmed_balance_due_unreconciled_cents||0));
      setConfirmedRentalReceiptUnreconciledCents(Number(result.confirmed_rental_receipt_unreconciled_cents||0));
      setConfirmedDepositReceiptUnreconciledCents(Number(result.confirmed_deposit_receipt_unreconciled_cents||0));
      setRenterDueAfterConfirmedReceiptsCents(result.renter_due_after_confirmed_receipts_cents??null);
      setManagementBalanceReconciliationId(result.management_balance_reconciliation_identification??null);
      setManagementBalanceSnapshotCents(result.management_balance_snapshot_cents??null);
      setManagementBalanceConfirmedPaymentsCents(Number(result.management_balance_confirmed_payments_cents||0));
      setManagementBalanceRemainingCents(result.management_balance_remaining_cents??null);
      setSummary(result.summary);
      setRental(result.rental);
      setInstallments(result.installments||[]);
      setCollectionPlans(result.collection_plans||[]);
      if(result.rental?.rental_type==='monthly') { const ledger=await api<any>(`/rentals/${rentalId}/monthly-ledger`);setMileage(ledger.mileage||[]);setContractHistory(ledger.history||[]); }
    } catch (e: any) {
      setError(e.message);
    }
  };
  const submitAllocation=async(event:FormEvent)=>{event.preventDefault();setBusy(true);setError("");try{await api(`/rentals/${rentalId}/installment-allocations`,{method:"POST",body:JSON.stringify({payment_identification:Number(allocationDraft.payment_identification),allocations:[{installment_identification:Number(allocationDraft.installment_identification),amount_cents:moneyToCents(Number(allocationDraft.amount))}],replace_existing:true,reason:"Manual customer payment allocation"})});setAllocationDraft(p=>({...p,amount:""}));await load();onChanged();}catch(e:any){setError(e.message);}finally{setBusy(false);}};
  const saveCollectionPlan=async(event:FormEvent)=>{event.preventDefault();if(managementBalanceReconciliationId==null){setError("A confirmed management balance is required.");return;}setBusy(true);setError("");try{const activePlan=collectionPlans.find(plan=>plan.status==="active"&&plan.source_management_balance_identification===managementBalanceReconciliationId);await api(`/rentals/${rentalId}/collection-plans`,{method:"POST",body:JSON.stringify({management_balance_reconciliation_identification:managementBalanceReconciliationId,plan_identification:activePlan?.identification,installments:collectionPlanDraft.map(row=>({amount_cents:moneyToCents(Number(row.amount)),due_date:row.due_date||null})),idempotency_key:crypto.randomUUID(),reason:collectionPlanReason.trim()})});setCollectionPlanDraft([{amount:"",due_date:""}]);setCollectionPlanReason("");await load();onChanged();}catch(e:any){setError(e.message);}finally{setBusy(false);}};
  const allocateCollectionPlanPayment=async(event:FormEvent)=>{event.preventDefault();setBusy(true);setError("");try{const planId=Number(collectionAllocationDraft.plan_identification);await api(`/rentals/${rentalId}/collection-plans/${planId}/allocations`,{method:"POST",body:JSON.stringify({installment_identification:Number(collectionAllocationDraft.installment_identification),source_type:collectionAllocationDraft.source_type,source_identification:Number(collectionAllocationDraft.source_identification),amount_cents:moneyToCents(Number(collectionAllocationDraft.amount)),idempotency_key:crypto.randomUUID(),reason:"Manual allocation to agreed customer collection plan"})});setCollectionAllocationDraft(p=>({...p,amount:"",source_identification:""}));await load();onChanged();}catch(e:any){setError(e.message);}finally{setBusy(false);}};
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
  const submitReconciliation = async (event: FormEvent) => {
    event.preventDefault(); setBusy(true); setError("");
    try {
      await api(`/rentals/${rentalId}/payment-reconciliations`, { method:"POST", body:JSON.stringify({
        ...reconciliationDraft,
        amount_cents:moneyToCents(Number(reconciliationDraft.amount)),
        confirmed_transaction_date:reconciliationDraft.confirmed_transaction_date || null,
        applies_to_reconciliation_identification:reconciliationDraft.applies_to_reconciliation_identification ? Number(reconciliationDraft.applies_to_reconciliation_identification) : null,
      }) });
      setReconciliationDraft(previous=>({...previous,amount:"",confirmed_reference:"",notes:"",idempotency_key:crypto.randomUUID()}));
      await load(); onChanged();
    } catch (e:any) { setError(e.message); }
    finally { setBusy(false); }
  };
  const resolveReconciliation = async (reconciliation:PaymentReconciliation) => {
    const paymentId=Number(resolvePaymentIds[reconciliation.identification]);
    if(!paymentId) { setError("Record the payment with its actual date and method first, then select that posted payment here."); return; }
    setBusy(true);setError("");
    try {
      await api(`/rentals/${rentalId}/payment-reconciliations/${reconciliation.identification}/resolve`,{method:"POST",body:JSON.stringify({payment_identification:paymentId,reason:"Matched to the existing posted dated payment workflow"})});
      await load();onChanged();
    } catch(e:any) { setError(e.message); }
    finally { setBusy(false); }
  };
  const postReceiptClearing = async (reconciliation:PaymentReconciliation) => {
    setBusy(true);setError("");
    try {
      await api(`/rentals/${rentalId}/payment-reconciliations/${reconciliation.identification}/clear`,{method:"POST",body:JSON.stringify({reason:"Owner-approved noncash clearing adjustment. Actual transaction date, method, and bank reference remain unknown."})});
      await load();onChanged();
    } catch(e:any) { setError(e.message); }
    finally { setBusy(false); }
  };
  const matchReceiptClearing = async (reconciliation:PaymentReconciliation) => {
    const details=clearingMatchDrafts[reconciliation.identification];
    if(!details?.transaction_date||!details.payment_method.trim()) { setError("Enter the actual transaction date and method from bank or payment evidence."); return; }
    setBusy(true);setError("");
    try {
      await api(`/rentals/${rentalId}/payment-reconciliations/${reconciliation.identification}/resolve-clearing`,{method:"POST",body:JSON.stringify({amount_cents:reconciliation.amount_cents,transaction_date:details.transaction_date,payment_method:details.payment_method.trim(),transaction_reference:details.transaction_reference.trim(),idempotency_key:`confirmed-clearing-bank:${reconciliation.identification}:v1`,notes:"Matched to actual bank evidence from the confirmed receipt clearing."})});
      await load();onChanged();
    } catch(e:any) { setError(e.message); }
    finally { setBusy(false); }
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
  const statusLabel = (status: string) => ({ unpaid: "Unpaid", partially_paid: "Partially paid", paid: "Paid", confirmed_paid_unreconciled: "Confirmed paid · receipt reconciliation pending", partially_confirmed_unreconciled: "Partially confirmed · receipt reconciliation pending", overpaid: "Overpaid", refunded: "Refunded", partially_refunded: "Partially refunded", needs_review: "Contract amount needs review" } as Record<string, string>)[status] || status;
  return (
    <section className="payment-panel">
      {rental?.rental_type==="monthly"&&<><h4>Monthly contract</h4><div className="payment-summary-grid"><div><span>Contract</span><strong>#{rentalId} · {rental.renter}</strong></div><div><span>Vehicle ID</span><strong>{rental.vehicle_identification}</strong></div><div><span>Service period</span><strong>{rental.start_date} – {rental.end_date}</strong></div><div><span>Monthly amount</span><strong>{money(Number(rental.monthly_rate||0))}</strong></div><div><span>Included km / month</span><strong>{Number(rental.included_km_per_month||0).toLocaleString()}</strong></div><div><span>Mileage rollover</span><strong>{rental.carry_forward_policy}</strong></div><div><span>Excess rate</span><strong>{money(Number(rental.excess_km_rate||0))}/km</strong></div><div><span>Insurance</span><strong>{rental.insurance_responsibility}</strong></div></div>
        <h4>Installments and receivables</h4>{confirmedRentalReceiptUnreconciledCents>0&&<p className="cell-sub">{money(confirmedRentalReceiptUnreconciledCents/100)} of rent is confirmed paid but unreconciled. The rows below show posted installment allocations only and do not imply that the renter still owes the confirmed amount.</p>}<div className="table-panel"><table><thead><tr><th>#</th><th>Service period</th><th>Issued / due</th><th>Amount</th><th>Posted paid</th><th>Outstanding from posted allocations</th><th>Status</th></tr></thead><tbody>{installments.map(i=><tr key={i.identification}><td>{i.installment_number}</td><td>{i.service_start} – {i.service_end}</td><td>{i.issue_date} / {i.due_date}</td><td>{money(i.amount_cents/100)}</td><td>{money(i.paid_cents/100)}</td><td>{money(i.outstanding_cents/100)}</td><td>{i.status}</td></tr>)}</tbody></table></div>
        {payments.some(p=>p.payment_type==="rental_receipt"&&p.status==="posted")&&installments.some(i=>i.outstanding_cents>0)&&<form className="form-grid payment-entry-form" onSubmit={submitAllocation}><label className="field"><span>Receipt / refund</span><select required value={allocationDraft.payment_identification} onChange={e=>setAllocationDraft(p=>({...p,payment_identification:e.target.value}))}><option value="">Choose transaction</option>{payments.filter(p=>["rental_receipt","rental_refund"].includes(p.payment_type)&&p.status==="posted").map(p=><option key={p.identification} value={p.identification}>#{p.identification} · {p.payment_type} · {money(p.amount_cents/100)}</option>)}</select></label><label className="field"><span>Installment</span><select required value={allocationDraft.installment_identification} onChange={e=>setAllocationDraft(p=>({...p,installment_identification:e.target.value}))}><option value="">Choose installment</option>{installments.filter(i=>i.status!=="cancelled").map(i=><option key={i.identification} value={i.identification}>#{i.installment_number} · due {i.due_date} · balance {money(i.outstanding_cents/100)}</option>)}</select></label><label className="field"><span>Allocate (CAD)</span><NumericInput required min="0.01" step="0.01" value={allocationDraft.amount} onChange={e=>setAllocationDraft(p=>({...p,amount:e.target.value}))}/></label><div className="wide"><button className="secondary" disabled={busy}>Allocate payment</button></div></form>}
        <h4>Mileage history</h4><div className="table-panel"><table><thead><tr><th>Period</th><th>Odometer</th><th>Driven</th><th>Available</th><th>Excess</th><th>Carry forward</th><th>Charge</th></tr></thead><tbody>{mileage.map(row=><tr key={row.identification}><td>{row.period_start} – {row.period_end}<span className="cell-sub">Reading {row.reading_date}</span></td><td>{Number(row.odometer_km).toLocaleString()} km</td><td>{Number(row.actual_km).toLocaleString()} km</td><td>{Number(row.available_km).toLocaleString()} km</td><td>{Number(row.excess_km).toLocaleString()} km</td><td>{Number(row.carry_forward_km).toLocaleString()} km</td><td>{money(Number(row.excess_charge_cents)/100)}</td></tr>)}</tbody></table></div>
        <form className="form-grid payment-entry-form" onSubmit={submitOdometer}><label className="field"><span>Billing period start</span><input required type="date" value={odometerDraft.period_start} onChange={e=>setOdometerDraft(p=>({...p,period_start:e.target.value}))}/></label><label className="field"><span>Billing period end</span><input required type="date" value={odometerDraft.period_end} onChange={e=>setOdometerDraft(p=>({...p,period_end:e.target.value}))}/></label><label className="field"><span>Reading date</span><input required type="date" value={odometerDraft.reading_date} onChange={e=>setOdometerDraft(p=>({...p,reading_date:e.target.value}))}/></label><label className="field"><span>Odometer (km)</span><NumericInput required min="0" value={odometerDraft.odometer_km} onChange={e=>setOdometerDraft(p=>({...p,odometer_km:e.target.value}))}/></label><label className="field wide"><span>Correction reason, if applicable</span><input value={odometerDraft.adjustment_reason} onChange={e=>setOdometerDraft(p=>({...p,adjustment_reason:e.target.value}))}/></label><div className="wide"><button className="secondary" disabled={busy}>Record monthly odometer</button></div></form>
        <details><summary>Contract history</summary><ul>{contractHistory.map(row=><li key={row.identification}>{row.effective_date}: {row.reason} · through {row.contract_end} · {money(row.monthly_rate_cents/100)}/month</li>)}</ul></details>
      </>}
      <div className="payment-summary-grid">
        <div><span>Contract amount</span><strong>{summary?.contract_amount_cents == null ? "Needs review" : money(summary.contract_amount_cents / 100)}</strong></div>
        <div><span>Cash received</span><strong>{money((summary?.total_received_cents || 0) / 100)}</strong></div>
        <div><span>Refunded</span><strong>{money((summary?.total_refunded_cents || 0) / 100)}</strong></div>
        <div><span>Posted-payment balance</span><strong>{summary?.remaining_balance_cents == null ? "Needs review" : money(summary.remaining_balance_cents / 100)}</strong><span className="cell-sub">Posted receipts only. This is not reduced by unreconciled confirmations.</span></div>
        <div><span>Renter balance after confirmed receipts</span><strong>{renterDueAfterConfirmedReceiptsCents == null ? "Needs review" : money(renterDueAfterConfirmedReceiptsCents / 100)}</strong><span className="cell-sub">Operational view only. Confirmed receipts are not posted cash or AR.</span></div>
        <div><span>Confirmed receipt amounts, unreconciled</span><strong>{money(confirmedPaymentUnreconciledCents / 100)}</strong></div>
        <div><span>Confirmed rental receipts, unreconciled</span><strong>{money(confirmedRentalReceiptUnreconciledCents / 100)}</strong></div>
        <div><span>Confirmed deposit receipts, unreconciled</span><strong>{money(confirmedDepositReceiptUnreconciledCents / 100)}</strong><span className="cell-sub">Deposit receipts do not reduce rental balance.</span></div>
        <div><span>Original confirmed balance snapshot · not in A/R</span><strong>{money(confirmedBalanceDueUnreconciledCents / 100)}</strong></div>
        {managementBalanceReconciliationId!=null&&<div><span>Management balance remaining, not posted A/R</span><strong>{managementBalanceRemainingCents==null?"Needs review":money(managementBalanceRemainingCents/100)}</strong><span className="cell-sub">Confirmed balance {money((managementBalanceSnapshotCents||0)/100)} less explicitly linked confirmed payments {money(managementBalanceConfirmedPaymentsCents/100)}. No cash or journal entry is implied.</span></div>}
        {rental?.rental_type==="monthly"&&<><div><span>Allocated to installments</span><strong>{money((summary?.installment_paid_cents||0)/100)}</strong></div><div><span>Posted-allocation balance</span><strong>{money((summary?.installment_outstanding_cents||0)/100)}</strong><span className="cell-sub">Confirmed receipts are shown separately until dated and matched.</span></div><div><span>Unallocated posted customer credit</span><strong>{money((summary?.unallocated_credit_cents||0)/100)}</strong></div></>}
        <div><span>Payment status</span><strong>{summary ? statusLabel(summary.payment_status) : "Loading…"}</strong></div>
        <div><span>Posted deposit held</span><strong>{money((summary?.deposit_held_cents || 0) / 100)}</strong><span className="cell-sub">Confirmed but unreconciled deposit receipts are listed separately above.</span></div>
      </div>
      {managementBalanceReconciliationId!=null&&managementBalanceRemainingCents!=null&&managementBalanceRemainingCents>0&&<details className="contract-adjustment">
        <summary>Agreed custom collection plan · {money(managementBalanceRemainingCents/100)} remaining</summary>
        <p className="cell-sub">For this confirmed management balance only. Add irregular amounts and agreed dates. A blank date stays unknown. The plan never posts rent, cash, or accounts receivable, and scheduled amounts are not payments.</p>
        {collectionPlans.filter(plan=>plan.source_management_balance_identification===managementBalanceReconciliationId).map(plan=><section key={plan.identification} className="table-panel"><h4>Plan version {plan.version} · {plan.status} · {money(plan.total_cents/100)}</h4><table><thead><tr><th>Installment</th><th>Agreed amount</th><th>Due date</th><th>Allocated payment</th><th>Remaining</th><th>Status</th></tr></thead><tbody>{plan.installments.map(item=><tr key={item.identification}><td>#{item.ordinal}</td><td>{money(item.amount_cents/100)}</td><td>{item.due_date||"Not agreed"}</td><td>{money(item.allocated_cents/100)}</td><td>{money(item.remaining_cents/100)}</td><td>{item.status.replace(/_/g," ")}</td></tr>)}</tbody></table>{(plan.versions||[]).length>1&&<details><summary>Earlier plan versions</summary>{plan.versions?.slice(0,-1).map((version:any)=><div key={version.version}><strong>Version {version.version} · {money(version.total_cents/100)}</strong><span className="cell-sub">{version.created_at} · {version.reason}</span><ul>{version.installments.map((item:any)=><li key={item.identification}>Installment {item.ordinal} · {money(item.amount_cents/100)} · {item.due_date||"date not agreed"} · {money(item.allocated_cents/100)} allocated</li>)}</ul></div>)}</details>}</section>)}
        <form className="form-grid payment-entry-form" onSubmit={saveCollectionPlan}>
          <div className="wide"><strong>{collectionPlans.some(plan=>plan.status==="active"&&plan.source_management_balance_identification===managementBalanceReconciliationId)?"Amend current plan":"Create plan"}</strong><span className="cell-sub">Installment total must equal the current management balance remaining, {money(managementBalanceRemainingCents/100)}.</span></div>
          {collectionPlanDraft.map((row,index)=><div className="form-grid wide" key={index}><label className="field"><span>Installment {index+1} amount (CAD)</span><NumericInput required min="0.01" step="0.01" value={row.amount} onChange={event=>setCollectionPlanDraft(current=>current.map((item,i)=>i===index?{...item,amount:event.target.value}:item))}/></label><label className="field"><span>Agreed due date, if known</span><input type="date" value={row.due_date} onChange={event=>setCollectionPlanDraft(current=>current.map((item,i)=>i===index?{...item,due_date:event.target.value}:item))}/></label>{collectionPlanDraft.length>1&&<button type="button" className="text-button" onClick={()=>setCollectionPlanDraft(current=>current.filter((_,i)=>i!==index))}>Remove installment</button>}</div>)}
          <button type="button" className="secondary" disabled={collectionPlanDraft.length>=60} onClick={()=>setCollectionPlanDraft(current=>[...current,{amount:"",due_date:""}])}>Add irregular installment</button>
          <label className="field"><span>Plan agreement note</span><input required minLength={8} maxLength={1000} value={collectionPlanReason} onChange={event=>setCollectionPlanReason(event.target.value)} placeholder="Summarize the agreed schedule"/></label>
          <div className="wide"><button className="secondary" disabled={busy}>{busy?"Saving…":"Save agreed collection plan"}</button></div>
        </form>
        {collectionPlans.some(plan=>plan.status==="active"&&plan.source_management_balance_identification===managementBalanceReconciliationId)&&<form className="form-grid payment-entry-form" onSubmit={allocateCollectionPlanPayment}>
          <h4 className="wide">Allocate an existing receipt to an agreed installment</h4>
          <label className="field"><span>Plan installment</span><select required value={collectionAllocationDraft.installment_identification} onChange={event=>setCollectionAllocationDraft(current=>({...current,installment_identification:event.target.value}))}><option value="">Choose installment</option>{collectionPlans.filter(plan=>plan.status==="active"&&plan.source_management_balance_identification===managementBalanceReconciliationId).flatMap(plan=>plan.installments.filter(item=>item.remaining_cents>0).map(item=><option key={item.identification} value={item.identification}>Plan #{plan.identification} · installment {item.ordinal} · {money(item.remaining_cents/100)} remaining</option>))}</select></label>
          <label className="field"><span>Existing receipt type</span><select value={collectionAllocationDraft.source_type} onChange={event=>setCollectionAllocationDraft(current=>({...current,source_type:event.target.value,source_identification:""}))}><option value="confirmed_receipt">Confirmed receipt, unreconciled</option><option value="posted_payment">Posted rental receipt</option></select></label>
          <label className="field"><span>Receipt</span><select required value={collectionAllocationDraft.source_identification} onChange={event=>setCollectionAllocationDraft(current=>({...current,source_identification:event.target.value}))}><option value="">Choose existing receipt</option>{collectionAllocationDraft.source_type==="confirmed_receipt"?paymentReconciliations.filter(row=>row.confirmation_type==="payment_amount"&&row.payment_type==="rental_receipt"&&row.applies_to_reconciliation_identification===managementBalanceReconciliationId).map(row=><option key={row.identification} value={row.identification}>Confirmation #{row.identification} · {money(row.amount_cents/100)} · {row.status.replace(/_/g," ")}</option>):payments.filter(row=>row.payment_type==="rental_receipt"&&row.status==="posted").map(row=><option key={row.identification} value={row.identification}>Payment #{row.identification} · {money(row.amount_cents/100)} · {row.transaction_date}</option>)}</select></label>
          <label className="field"><span>Allocate (CAD)</span><NumericInput required min="0.01" step="0.01" value={collectionAllocationDraft.amount} onChange={event=>setCollectionAllocationDraft(current=>({...current,amount:event.target.value}))}/></label>
          <div className="wide"><button className="secondary" disabled={busy}>Allocate existing receipt</button></div>
        </form>}
        {collectionPlans.some(plan=>plan.source_management_balance_identification===managementBalanceReconciliationId)&&<details><summary>Plan allocation history</summary><ul>{collectionPlans.filter(plan=>plan.source_management_balance_identification===managementBalanceReconciliationId).flatMap(plan=>plan.allocation_history||[]).map((allocation:any)=><li key={allocation.identification}>Plan #{allocation.plan_identification}, installment #{allocation.installment_ordinal} · {money(allocation.amount_cents/100)} from {allocation.source_type.replace(/_/g," ")} #{allocation.rental_payment_identification||allocation.payment_reconciliation_identification}</li>)}</ul></details>}
      </details>}
      <details className="contract-adjustment">
        <summary>Record a confirmed amount needing reconciliation</summary>
        <p className="cell-sub">Choose a confirmed payment amount or a confirmed balance due. Both stay separate from posted cash and accounts receivable until matched to an existing dated receipt. No date or method is invented.</p>
        <form className="form-grid payment-entry-form" onSubmit={submitReconciliation}>
          <label className="field"><span>Record type</span><select value={reconciliationDraft.confirmation_type} onChange={e=>setReconciliationDraft(p=>({...p,confirmation_type:e.target.value, payment_type:e.target.value==="balance_due"?"rental_receipt":p.payment_type, applies_to_reconciliation_identification:"", confirmed_transaction_date:"", confirmed_payment_method:"", confirmed_reference:""}))}><option value="payment_amount">Confirmed payment amount</option><option value="balance_due">Confirmed balance due (not AR)</option></select></label>
          {reconciliationDraft.confirmation_type==="payment_amount"?<label className="field"><span>Payment type</span><select value={reconciliationDraft.payment_type} onChange={e=>setReconciliationDraft(p=>({...p,payment_type:e.target.value,applies_to_reconciliation_identification:e.target.value==="rental_receipt"?p.applies_to_reconciliation_identification:""}))}><option value="rental_receipt">Rental receipt</option><option value="rental_refund">Rental refund</option><option value="deposit_receipt">Refundable deposit received</option><option value="deposit_refund">Deposit refund</option></select></label>:<p className="cell-sub">When later paid, reconcile this balance to a dated rental receipt.</p>}
          <label className="field"><span>Confirmed amount (CAD)</span><NumericInput required min="0.01" step="0.01" value={reconciliationDraft.amount} onChange={e=>setReconciliationDraft(p=>({...p,amount:e.target.value}))}/></label>
          {reconciliationDraft.confirmation_type==="payment_amount"&&<>{reconciliationDraft.payment_type==="rental_receipt"&&paymentReconciliations.some(row=>row.confirmation_type==="balance_due"&&row.status==="confirmed_unreconciled")&&<label className="field"><span>Apply to confirmed management balance</span><select value={reconciliationDraft.applies_to_reconciliation_identification} onChange={e=>setReconciliationDraft(p=>({...p,applies_to_reconciliation_identification:e.target.value}))}><option value="">Do not link to a management balance</option>{paymentReconciliations.filter(row=>row.confirmation_type==="balance_due"&&row.status==="confirmed_unreconciled").map(row=><option key={row.identification} value={row.identification}>Balance #{row.identification} · {money(row.amount_cents/100)}</option>)}</select><span className="cell-sub">Choose a balance only when the renter explicitly paid toward it. This does not create posted cash or accounts receivable.</span></label>}
          <label className="field"><span>Confirmed transaction date, if known</span><input type="date" value={reconciliationDraft.confirmed_transaction_date} onChange={e=>setReconciliationDraft(p=>({...p,confirmed_transaction_date:e.target.value}))}/></label>
          <label className="field"><span>Confirmed method, if known</span><input value={reconciliationDraft.confirmed_payment_method} onChange={e=>setReconciliationDraft(p=>({...p,confirmed_payment_method:e.target.value}))} maxLength={40}/></label>
          <label className="field"><span>Confirmed reference, if known</span><input value={reconciliationDraft.confirmed_reference} onChange={e=>setReconciliationDraft(p=>({...p,confirmed_reference:e.target.value}))} maxLength={120}/></label></>}
          <label className="field"><span>Confirmation notes</span><input value={reconciliationDraft.notes} onChange={e=>setReconciliationDraft(p=>({...p,notes:e.target.value}))} maxLength={1000}/></label>
          <div className="wide"><button className="secondary" disabled={busy}>{busy?"Saving…":"Save confirmed amount for reconciliation"}</button></div>
        </form>
      </details>
      <h4>Confirmed amounts needing reconciliation</h4>
      {paymentReconciliations.length ? <div className="table-panel"><table><thead><tr><th>Record type</th><th>Payment type</th><th>Amount</th><th>Confirmed date</th><th>Method / reference</th><th>Status</th><th>Notes</th><th>Resolution</th></tr></thead><tbody>
        {paymentReconciliations.map((item)=>{
          const linkedIds=new Set(paymentReconciliations.filter(row=>row.status==="resolved"&&row.resolution_payment_identification).map(row=>Number(row.resolution_payment_identification)));
          const candidates=payments.filter(payment=>payment.status==="posted"&&payment.payment_type===item.payment_type&&Number(payment.amount_cents)===Number(item.amount_cents)&&!linkedIds.has(payment.identification)&&(!item.confirmed_transaction_date||payment.transaction_date===item.confirmed_transaction_date)&&(!item.confirmed_payment_method||payment.payment_method===item.confirmed_payment_method)&&(!item.confirmed_reference||payment.transaction_reference===item.confirmed_reference));
          const canClear=item.status==="confirmed_unreconciled"&&item.confirmation_type==="payment_amount"&&["rental_receipt","deposit_receipt"].includes(item.payment_type);
          const clearingDraft=clearingMatchDrafts[item.identification]||{transaction_date:"",payment_method:"",transaction_reference:""};
          return <tr key={item.identification}><td>{item.confirmation_type==="balance_due"?"Confirmed balance due":"Confirmed payment amount"}</td><td>{item.payment_type.replace(/_/g," ")}</td><td>{money(item.amount_cents/100)}</td><td>{item.confirmed_transaction_date||"Not recorded"}</td><td>{item.confirmed_payment_method||"Unknown"}{item.confirmed_reference?<span className="cell-sub">{item.confirmed_reference}</span>:null}</td><td>{item.status.replace(/_/g," ")}{item.clearing_status&&<span className="cell-sub">Clearing: {item.clearing_status.replace(/_/g," ")} · journal #{item.clearing_journal_entry_identification}</span>}</td><td>{item.notes||"—"}</td><td>{item.clearing_status==="awaiting_bank"?<div className="payment-entry-form"><p className="cell-sub">Enter the actual bank transaction details to move this amount from clearing to cash.</p><label className="field"><span>Actual transaction date</span><input required type="date" value={clearingDraft.transaction_date} onChange={e=>setClearingMatchDrafts(p=>({...p,[item.identification]:{...clearingDraft,transaction_date:e.target.value}}))}/></label><label className="field"><span>Actual payment method</span><input required maxLength={40} value={clearingDraft.payment_method} onChange={e=>setClearingMatchDrafts(p=>({...p,[item.identification]:{...clearingDraft,payment_method:e.target.value}}))}/></label><label className="field"><span>Bank reference</span><input maxLength={120} value={clearingDraft.transaction_reference} onChange={e=>setClearingMatchDrafts(p=>({...p,[item.identification]:{...clearingDraft,transaction_reference:e.target.value}}))}/></label><button type="button" className="text-button" disabled={busy||!clearingDraft.transaction_date||!clearingDraft.payment_method.trim()} onClick={()=>void matchReceiptClearing(item)}>Match actual bank evidence</button></div>:item.status==="confirmed_unreconciled"?(candidates.length?<><select aria-label={`Dated payment for reconciliation #${item.identification}`} value={resolvePaymentIds[item.identification]||""} onChange={e=>setResolvePaymentIds(p=>({...p,[item.identification]:e.target.value}))}><option value="">Select matching posted payment</option>{candidates.map(payment=><option key={payment.identification} value={payment.identification}>#{payment.identification} · {payment.transaction_date} · {payment.payment_method} · {money(payment.amount_cents/100)}</option>)}</select><button type="button" className="text-button" disabled={busy||!resolvePaymentIds[item.identification]} onClick={()=>void resolveReconciliation(item)}>Link payment</button>{canClear&&<button type="button" className="text-button" disabled={busy} onClick={()=>void postReceiptClearing(item)}>Post noncash clearing adjustment</button>}</>:<>{canClear?<><p className="cell-sub">No posted transaction is linked. This adjustment keeps the amount out of cash until bank evidence is entered.</p><button type="button" className="text-button" disabled={busy} onClick={()=>void postReceiptClearing(item)}>Post noncash clearing adjustment</button></>:"Record dated payment first"}</>):`Payment #${item.resolution_payment_identification}`}</td></tr>;
        })}
      </tbody></table><p className="cell-sub">A clearing adjustment uses the separate 1190 asset account and does not create cash. Matching requires the exact amount and actual payment date and method, then transfers the amount from clearing to cash without posting rent or deposit liability a second time. Balance-due confirmations do not become accounts receivable.</p></div> : <p className="cell-sub">No confirmed unreconciled amounts.</p>}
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
      <h4>Customer reimbursements</h4>
      {reimbursementReceipts.length?<div className="table-panel"><table><thead><tr><th>Date</th><th>Receipt</th><th>Receiving bank</th><th>Allocation</th><th>Amount</th><th>Status</th></tr></thead><tbody>{reimbursementReceipts.map(row=><tr key={row.allocation_identification}><td>{row.transaction_date}</td><td>#{row.identification} · {money(Number(row.amount_cents)/100)} total · {row.payment_method}</td><td>{row.receiving_bank}</td><td>{row.allocation_type==='insurance'?`Insurance reimbursement · record #${row.insurance_identification}`:row.allocation_type==='electricity'?'Electricity reimbursement':row.allocation_type}{row.allocation_description&&<span className="cell-sub">{row.allocation_description}</span>}</td><td>{money(Number(row.allocation_amount_cents)/100)}</td><td>{row.status}</td></tr>)}</tbody></table><p className="cell-sub">These receipts are kept separate from rental income. Amounts awaiting supporting expense records remain in reimbursement clearing.</p></div>:<p className="cell-sub">No reimbursement receipts recorded.</p>}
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
