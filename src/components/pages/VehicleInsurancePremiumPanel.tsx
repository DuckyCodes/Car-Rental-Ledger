import React, { useEffect, useState } from "react";
import { NumericInput } from "../NumericInput";
import { api } from "../../api";
import type { Car } from "../../model";
import { money, today } from "../../model";

type Premium={identification:number;vehicle_identification:number;policy_reference:string;effective_start:string;effective_end:string|null;actual_monthly_premium_cents:number;payment_frequency:string;notes:string;coverage_type?:"regular"|"pd_protect";provider?:string;underwriter?:string;financing_provider?:string;policy_expiry?:string|null;policy_purchase_odometer_km?:number|null;base_premium_cents?:number|null;referral_fee_cents?:number|null;policy_fee_cents?:number|null;total_policy_cost_cents?:number|null;financed_principal_cents?:number|null;financing_term_months?:number|null;annual_interest_rate_bps?:number|null;apr_bps?:number|null;total_cost_of_credit_cents?:number|null;total_scheduled_payments_cents?:number|null;financing_effective_date?:string|null;monthly_installment_cents?:number|null;rideshare_delivery_endorsement?:"yes"|"no"|"unknown";created_at:string};

export function VehicleInsurancePremiumRows({cars,rows}:{cars:Car[];rows:Premium[]}){
  return <div className="table-panel"><table>
    <thead><tr><th>Vehicle / policy</th><th>Coverage / term</th><th>Monthly planning amount</th><th>Policy and financing</th><th>Notes</th></tr></thead>
    <tbody>{rows.map(row=>{const vehicle=cars.find(car=>car.identification===row.vehicle_identification);const scheduleDifference=row.monthly_installment_cents!=null&&row.total_scheduled_payments_cents!=null&&row.financing_term_months!=null?row.monthly_installment_cents*row.financing_term_months-row.total_scheduled_payments_cents:0;return <tr key={row.identification}>
      <td>{vehicle?.name||`Vehicle #${row.vehicle_identification}`}<span className="cell-sub">{vehicle?.vin||"VIN unavailable"}</span><span className="cell-sub">{row.policy_reference||"Policy reference not set"}</span>{row.policy_purchase_odometer_km!=null&&<span className="cell-sub">Odometer at policy purchase {row.policy_purchase_odometer_km} km</span>}</td>
      <td>{row.coverage_type==="pd_protect"?"PD Protect":"Regular insurance"}<span className="cell-sub">{row.effective_start} – {row.effective_end||"Current"}</span>{row.policy_expiry&&<span className="cell-sub">Policy expires {row.policy_expiry}</span>}</td>
      <td>{money(row.actual_monthly_premium_cents/100)}<span className="cell-sub">{row.coverage_type==="pd_protect"?"Scheduled amount, not proof of payment":"Monthly premium equivalent"}</span>{row.monthly_installment_cents!=null&&<span className="cell-sub">Annualized payment {money(row.monthly_installment_cents*12/100)}</span>}</td>
      <td>{row.provider||row.underwriter?`${row.provider||""}${row.underwriter?` · ${row.underwriter}`:""}`:""}{row.financing_provider&&<span className="cell-sub">Financed by {row.financing_provider}</span>}{row.base_premium_cents!=null&&<span className="cell-sub">Base premium {money(row.base_premium_cents/100)}</span>}{row.referral_fee_cents!=null&&<span className="cell-sub">Referral fee {money(row.referral_fee_cents/100)}</span>}{row.policy_fee_cents!=null&&<span className="cell-sub">Policy fee {money(row.policy_fee_cents/100)}</span>}{row.total_policy_cost_cents!=null&&<span className="cell-sub">Total policy cost {money(row.total_policy_cost_cents/100)}</span>}{row.financed_principal_cents!=null&&<span className="cell-sub">Financed principal {money(row.financed_principal_cents/100)}</span>}{row.total_cost_of_credit_cents!=null&&<span className="cell-sub">Credit cost {money(row.total_cost_of_credit_cents/100)} · disclosed scheduled total {money((row.total_scheduled_payments_cents||0)/100)}</span>}{row.financing_term_months!=null&&<span className="cell-sub">{row.financing_term_months} months at {((row.annual_interest_rate_bps||0)/100).toFixed(2)}% / APR {((row.apr_bps||0)/100).toFixed(2)}%</span>}{row.financing_effective_date&&<span className="cell-sub">Financing effective {row.financing_effective_date}</span>}{row.rideshare_delivery_endorsement==="no"&&<span className="cell-sub">No rideshare/delivery endorsement — rental coverage needs broker confirmation</span>}</td>
      <td>{row.notes}{scheduleDifference!==0&&<span className="cell-sub">Schedule discrepancy: {money(row.monthly_installment_cents!/100)} × {row.financing_term_months} = {money(row.monthly_installment_cents!*row.financing_term_months!/100)}, disclosed total {money(row.total_scheduled_payments_cents!/100)}, difference {money(Math.abs(scheduleDifference)/100)}. Check lender schedule.</span>}</td>
    </tr>})}</tbody>
  </table></div>;
}

export function VehicleInsurancePremiumPanel({cars,onRowsChanged}:{cars:Car[];onRowsChanged?:(rows:Premium[])=>void}){
  const [rows,setRows]=useState<Premium[]>([]),[error,setError]=useState(""),[busy,setBusy]=useState(false);
  const [draft,setDraft]=useState({vehicle_identification:"",policy_reference:"",effective_start:today(),effective_end:"",monthly_premium:"",payment_frequency:"monthly",coverage_type:"regular",notes:""});
  const load=()=>api<Premium[]>("/vehicle-insurance-premiums").then(rows=>{setRows(rows);onRowsChanged?.(rows);}).catch((e:any)=>setError(e.message));
  useEffect(()=>{void load();},[]);
  const submit=async(event:React.FormEvent)=>{event.preventDefault();setBusy(true);setError("");try{await api("/vehicle-insurance-premiums",{method:"POST",body:JSON.stringify({...draft,vehicle_identification:Number(draft.vehicle_identification),actual_monthly_premium_cents:Math.round(Number(draft.monthly_premium)*100),effective_end:draft.effective_end||null})});setDraft(p=>({...p,policy_reference:"",effective_start:today(),effective_end:"",monthly_premium:"",notes:""}));await load();}catch(e:any){setError(e.message);}finally{setBusy(false);}};
  return <section className="panel" style={{marginBottom:18}}><h3>Vehicle insurance premium history</h3><p>These are coverage-cost records for planning and profitability. They do not confirm an installment or payment. Record insurer payments separately as paid business expenses. Premium changes do not change the agreed rental price.</p>
    <form className="form-grid" onSubmit={submit}>
      <label>Vehicle<select required value={draft.vehicle_identification} onChange={e=>setDraft(p=>({...p,vehicle_identification:e.target.value}))}><option value="">Choose vehicle</option>{cars.map(car=><option key={car.identification} value={car.identification}>{car.name}</option>)}</select></label>
      <label>Coverage type<select value={draft.coverage_type} onChange={e=>setDraft(p=>({...p,coverage_type:e.target.value}))}><option value="regular">Regular vehicle insurance</option><option value="pd_protect">PD Protect replacement insurance</option></select></label>
      <label>Policy / reference<input value={draft.policy_reference} onChange={e=>setDraft(p=>({...p,policy_reference:e.target.value}))} /></label>
      <label>Effective from<input type="date" required value={draft.effective_start} onChange={e=>setDraft(p=>({...p,effective_start:e.target.value}))}/></label>
      <label>Effective through (optional)<input type="date" min={draft.effective_start} value={draft.effective_end} onChange={e=>setDraft(p=>({...p,effective_end:e.target.value}))}/></label>
      <label>Monthly premium equivalent (CAD)<NumericInput required min="0" step="0.01" value={draft.monthly_premium} onChange={e=>setDraft(p=>({...p,monthly_premium:e.target.value}))}/></label>
      <label>Payment frequency<select value={draft.payment_frequency} onChange={e=>setDraft(p=>({...p,payment_frequency:e.target.value}))}><option value="monthly">Monthly</option><option value="quarterly">Quarterly</option><option value="semiannual">Semiannual</option><option value="annual">Annual</option><option value="other">Other</option></select></label>
      <label className="wide">Notes<input value={draft.notes} onChange={e=>setDraft(p=>({...p,notes:e.target.value}))}/></label>
      {error&&<p className="form-error wide">{error}</p>}<div className="wide"><button className="primary" disabled={busy||!cars.length}>{busy?"Saving…":"Add premium history record"}</button></div>
    </form>
    <VehicleInsurancePremiumRows cars={cars} rows={rows}/>
  </section>;
}
