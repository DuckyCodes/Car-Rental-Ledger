import { useEffect, useState } from "react";
import { NumericInput } from "../NumericInput";
import { api } from "../../api";
import type { Car } from "../../model";
import { money, today } from "../../model";

type Premium={identification:number;vehicle_identification:number;policy_reference:string;effective_start:string;effective_end:string|null;actual_monthly_premium_cents:number;payment_frequency:string;notes:string;created_at:string};

export function VehicleInsurancePremiumPanel({cars}:{cars:Car[]}){
  const [rows,setRows]=useState<Premium[]>([]),[error,setError]=useState(""),[busy,setBusy]=useState(false);
  const [draft,setDraft]=useState({vehicle_identification:"",policy_reference:"",effective_start:today(),effective_end:"",monthly_premium:"",payment_frequency:"monthly",notes:""});
  const load=()=>api<Premium[]>("/vehicle-insurance-premiums").then(setRows).catch((e:any)=>setError(e.message));
  useEffect(()=>{void load();},[]);
  const submit=async(event:React.FormEvent)=>{event.preventDefault();setBusy(true);setError("");try{await api("/vehicle-insurance-premiums",{method:"POST",body:JSON.stringify({...draft,vehicle_identification:Number(draft.vehicle_identification),actual_monthly_premium_cents:Math.round(Number(draft.monthly_premium)*100),effective_end:draft.effective_end||null})});setDraft(p=>({...p,policy_reference:"",effective_start:today(),effective_end:"",monthly_premium:"",notes:""}));await load();}catch(e:any){setError(e.message);}finally{setBusy(false);}};
  return <section className="panel" style={{marginBottom:18}}><h3>Vehicle insurance premium history</h3><p>Premium records are append-only. Record the insurer payments separately as business insurance expenses; changing a premium does not change the agreed rental price.</p>
    <form className="form-grid" onSubmit={submit}>
      <label>Vehicle<select required value={draft.vehicle_identification} onChange={e=>setDraft(p=>({...p,vehicle_identification:e.target.value}))}><option value="">Choose vehicle</option>{cars.map(car=><option key={car.identification} value={car.identification}>{car.name}</option>)}</select></label>
      <label>Policy / reference<input value={draft.policy_reference} onChange={e=>setDraft(p=>({...p,policy_reference:e.target.value}))} /></label>
      <label>Effective from<input type="date" required value={draft.effective_start} onChange={e=>setDraft(p=>({...p,effective_start:e.target.value}))}/></label>
      <label>Effective through (optional)<input type="date" min={draft.effective_start} value={draft.effective_end} onChange={e=>setDraft(p=>({...p,effective_end:e.target.value}))}/></label>
      <label>Actual monthly premium (CAD)<NumericInput required min="0" step="0.01" value={draft.monthly_premium} onChange={e=>setDraft(p=>({...p,monthly_premium:e.target.value}))}/></label>
      <label>Payment frequency<select value={draft.payment_frequency} onChange={e=>setDraft(p=>({...p,payment_frequency:e.target.value}))}><option value="monthly">Monthly</option><option value="quarterly">Quarterly</option><option value="semiannual">Semiannual</option><option value="annual">Annual</option><option value="other">Other</option></select></label>
      <label className="wide">Notes<input value={draft.notes} onChange={e=>setDraft(p=>({...p,notes:e.target.value}))}/></label>
      {error&&<p className="form-error wide">{error}</p>}<div className="wide"><button className="primary" disabled={busy||!cars.length}>{busy?"Saving…":"Add premium history record"}</button></div>
    </form>
    <div className="table-panel"><table><thead><tr><th>Vehicle / policy</th><th>Effective dates</th><th>Monthly premium</th><th>Payment frequency</th><th>Notes</th></tr></thead><tbody>{rows.map(row=><tr key={row.identification}><td>{cars.find(car=>car.identification===row.vehicle_identification)?.name||`Vehicle #${row.vehicle_identification}`}<span className="cell-sub">{row.policy_reference||"Policy reference not set"}</span></td><td>{row.effective_start} – {row.effective_end||"Current"}</td><td>{money(row.actual_monthly_premium_cents/100)}</td><td>{row.payment_frequency}</td><td>{row.notes}</td></tr>)}</tbody></table></div>
  </section>;
}
