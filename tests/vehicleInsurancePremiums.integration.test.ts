import test from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

async function freePort() {
  const server=createServer();server.listen(0,"127.0.0.1");await once(server,"listening");const port=(server.address() as {port:number}).port;
  await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));return port;
}
async function startServer(t:import("node:test").TestContext) {
  const dataDir=await mkdtemp(path.join(os.tmpdir(),"rental-ledger-insurance-policy-test-"));const port=await freePort();
  const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),"..");
  const child=spawn(process.execPath,["--import","tsx","server/index.ts"],{cwd:root,env:{...process.env,PORT:String(port),RENTAL_LEDGER_DATA_DIR:dataDir,RENTAL_LEDGER_ROLE:"manager"},stdio:"pipe"});
  let output="";child.stdout?.on("data",chunk=>output+=String(chunk));child.stderr?.on("data",chunk=>output+=String(chunk));
  t.after(async()=>{if(child.exitCode==null&&child.signalCode==null)child.kill("SIGTERM");if(child.exitCode==null&&child.signalCode==null)await Promise.race([once(child,"exit"),new Promise(resolve=>setTimeout(resolve,5000))]);await rm(dataDir,{recursive:true,force:true});});
  const base=`http://127.0.0.1:${port}`;let ready=false;
  for(let attempt=0;attempt<80;attempt++){if(child.exitCode!=null)throw new Error(`Synthetic server exited early: ${output}`);try{if((await fetch(`${base}/api/availability-blocks`)).ok){ready=true;break;}}catch{}await new Promise(resolve=>setTimeout(resolve,100));}
  assert.equal(ready,true,`Synthetic server did not start\n${output}`);return {base,dataDir};
}

test("PD Protect policy endpoint stores effective-dated financing disclosures once without creating paid expenses",async t=>{
  const {base,dataDir}=await startServer(t);
  const send=async(url:string,method:string,body?:unknown)=>{const response=await fetch(`${base}${url}`,{method,headers:{"Content-Type":"application/json"},...(body===undefined?{}:{body:JSON.stringify(body)})});return {status:response.status,value:await response.json() as any};};
  const car=await send("/api/cars","POST",{name:"Synthetic Model Y ending 935012",make_model:"Tesla Model Y",year:2026,purchase_date:"2026-12-18",purchase_price:50000,current_value:50000,odometer_km:42,depreciation_model:"mileage",depreciation_per_km:0.1,notes:"synthetic test only"});
  assert.equal(car.status,200,JSON.stringify(car.value));
  const vehicleId=Number(car.value.identification);
  const contradictoryDirectReimbursement=await send("/api/insurance-records","POST",{vehicle_identification:vehicleId,period_start:"2026-12-18",period_end:"2027-01-17",coverage_start:"2026-12-18",coverage_end:"2027-01-17",provider:"Synthetic insurer",amount_cents:53703,responsibility:"renter",actual_payer:"Renter",reimbursement_expected_cents:53703});
  assert.equal(contradictoryDirectReimbursement.status,400,"renter-direct premiums cannot create a business reimbursement receivable");
  const policy={vehicle_identification:vehicleId,policy_reference:"SYNTHETIC-PD-16088",effective_start:"2026-12-18",effective_end:"2030-12-17",coverage_type:"pd_protect",actual_monthly_premium_cents:7521,payment_frequency:"monthly",provider:"Pitcher & Doyle Protect",underwriter:"Northbridge Insurance",financing_provider:"FIRST Insurance Funding of Canada",policy_expiry:"2030-12-17",policy_purchase_odometer_km:42,base_premium_cents:276200,referral_fee_cents:0,policy_fee_cents:10000,total_policy_cost_cents:286200,financed_principal_cents:286200,financed_fees_cents:0,financing_term_months:48,annual_interest_rate_bps:1099,apr_bps:1181,total_cost_of_credit_cents:72287,total_scheduled_payments_cents:358487,financing_effective_date:"2026-12-18",monthly_installment_cents:7521,rideshare_delivery_endorsement:"no",notes:"Synthetic policy. Scheduled only."};
  const first=await send("/api/vehicle-insurance-premiums","POST",policy);assert.equal(first.status,201,JSON.stringify(first.value));
  const duplicate=await send("/api/vehicle-insurance-premiums","POST",policy);assert.equal(duplicate.status,201,JSON.stringify(duplicate.value));assert.equal(duplicate.value.identification,first.value.identification);
  const conflict=await send("/api/vehicle-insurance-premiums","POST",{...policy,apr_bps:1182});assert.equal(conflict.status,409,JSON.stringify(conflict.value));
  const policies=await send("/api/vehicle-insurance-premiums","GET");assert.equal(policies.value.length,1);assert.equal(policies.value[0].total_scheduled_payments_cents,358487);assert.equal(policies.value[0].policy_purchase_odometer_km,42);assert.equal(policies.value[0].financed_fees_cents,0);assert.equal(policies.value[0].rideshare_delivery_endorsement,"no");
  const db=new Database(path.join(dataDir,"rental-ledger.sqlite"),{readonly:true,fileMustExist:true});
  try{assert.equal((db.prepare("SELECT COUNT(*) AS n FROM expenses WHERE vehicle_identification=?").get(vehicleId) as any).n,0);assert.equal((db.prepare("SELECT COUNT(*) AS n FROM expense_payments").get() as any).n,0);assert.equal((db.prepare("SELECT COUNT(*) AS n FROM rental_payments").get() as any).n,0);assert.equal(db.pragma("integrity_check")[0].integrity_check,"ok");}finally{db.close();}
});
