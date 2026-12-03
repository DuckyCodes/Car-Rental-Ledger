import { useEffect, useState } from "react";
import { NumericInput } from "../NumericInput";
import { api } from "../../api";
import { money, today } from "../../model";

export function InsuranceReimbursementPanel({ record, onChanged }: { record: any; onChanged: () => void | Promise<void> }) {
  const [rows,setRows]=useState<any[]>([]);
  const [form,setForm]=useState({amount:"",transaction_date:today(),payment_method:"",transaction_reference:"",notes:""});
  const [error,setError]=useState("");
  const refresh=async()=>setRows(await api<any[]>(`/insurance-records/${record.identification}/reimbursements`));
  useEffect(()=>{refresh().catch((e:any)=>setError(e.message));},[record.identification]);
  const recorded=rows.filter(x=>x.status==='posted').reduce((s,x)=>s+Number(x.amount_cents),0)+Number(record.legacy_reimbursement_cents||0);
  const expected=Number(record.reimbursement_expected_cents||0);
  const outstanding=Math.max(0,expected-recorded);
  const submit=async(e:React.FormEvent)=>{e.preventDefault();setError("");try{await api(`/insurance-records/${record.identification}/reimbursements`,{method:"POST",body:JSON.stringify({...form,amount_cents:Math.round(Number(form.amount)*100),idempotency_key:`insurance-reimbursement:${record.identification}:${crypto.randomUUID()}`})});setForm({...form,amount:"",transaction_reference:"",notes:""});await refresh();await onChanged();}catch(err:any){setError(err.message);}};
  const voidPayment=async(id:number)=>{const reason=prompt("Reason for voiding this reimbursement:");if(!reason?.trim())return;try{await api(`/insurance-records/${record.identification}/reimbursements/${id}/void`,{method:"POST",body:JSON.stringify({reason})});await refresh();await onChanged();}catch(err:any){setError(err.message);}};
  return <div>
    <p><strong>Expected:</strong> {money(expected/100)} · <strong>Received:</strong> {money(recorded/100)} · <strong>Outstanding:</strong> {money(outstanding/100)}</p>
    {record.reimbursement_expense_identification&&<p>The linked legacy reimbursement of {money(Number(record.legacy_reimbursement_cents||0)/100)} is included in the received total. New receipts will be separately audited.</p>}
    {error&&<p className="negative">{error}</p>}
    {outstanding>0&&<form className="form-grid" onSubmit={submit}>
      <label>Amount<NumericInput required min="0.01" max={(outstanding/100).toFixed(2)} step="0.01" value={form.amount} onChange={e=>setForm({...form,amount:e.target.value})}/></label>
      <label>Received date<input required type="date" value={form.transaction_date} onChange={e=>setForm({...form,transaction_date:e.target.value})}/></label>
      <label>Payment method<input required value={form.payment_method} onChange={e=>setForm({...form,payment_method:e.target.value})} placeholder="Bank transfer, cash…"/></label>
      <label>Reference<input value={form.transaction_reference} onChange={e=>setForm({...form,transaction_reference:e.target.value})}/></label>
      <label className="wide">Notes<input value={form.notes} onChange={e=>setForm({...form,notes:e.target.value})}/></label>
      <div className="wide"><button className="primary">Record reimbursement received</button></div>
    </form>}
    <div className="table-panel"><table><thead><tr><th>Date</th><th>Amount</th><th>Method</th><th>Reference</th><th>Status</th><th/></tr></thead><tbody>{rows.map(row=><tr key={row.identification}><td>{row.transaction_date}</td><td>{money(row.amount_cents/100)}</td><td>{row.payment_method}</td><td>{row.transaction_reference||"—"}</td><td>{row.status}{row.void_reason&&<span className="cell-sub">{row.void_reason}</span>}</td><td>{row.status==='posted'&&<button type="button" className="secondary compact-button" onClick={()=>voidPayment(row.identification)}>Void</button>}</td></tr>)}{!rows.length&&<tr><td colSpan={6}>No reimbursements recorded.</td></tr>}</tbody></table></div>
  </div>;
}
