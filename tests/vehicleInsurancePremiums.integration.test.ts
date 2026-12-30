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
  const car=await send("/api/cars","POST",{name:"Synthetic Vehicle 41",make_model:"Sample Model",year:2025,purchase_date:"2025-04-01",purchase_price:30000,current_value:30000,odometer_km:123,depreciation_model:"mileage",depreciation_per_km:0.1,notes:"synthetic test only"});
  assert.equal(car.status,200,JSON.stringify(car.value));
  const vehicleId=Number(car.value.identification);
  const contradictoryDirectReimbursement=await send("/api/insurance-records","POST",{vehicle_identification:vehicleId,period_start:"2025-04-01",period_end:"2025-04-30",coverage_start:"2025-04-01",coverage_end:"2025-04-30",provider:"Sample Carrier",amount_cents:15000,responsibility:"renter",actual_payer:"Renter",reimbursement_expected_cents:15000});
  const scheduledCoverage=await send("/api/insurance-records","POST",{vehicle_identification:vehicleId,period_start:"2025-04-01",period_end:"2025-04-30",coverage_start:"2025-04-01",coverage_end:"2025-04-30",provider:"Sample Carrier",policy_reference:"SYNTHETIC-REGULAR-0041",amount_cents:15000,responsibility:"renter",actual_payer:"Renter",payment_status:"direct",reimbursement_expected_cents:0,notes:"Synthetic schedule only."});
  assert.equal(scheduledCoverage.status,200,JSON.stringify(scheduledCoverage.value));
  const correctedCoverage=await send("/api/insurance-records/"+scheduledCoverage.value.identification,"PUT",{...scheduledCoverage.value,responsibility:"company",actual_payer:"Business responsibility confirmed; payment unverified",reimbursement_expected_cents:0});
  assert.equal(correctedCoverage.status,200,JSON.stringify(correctedCoverage.value));
  assert.equal(correctedCoverage.value.responsibility,"company");
  assert.equal(correctedCoverage.value.payment_status,"not_applicable");
  assert.equal(correctedCoverage.value.actual_payer,"Business responsibility confirmed; payment unverified");

  assert.equal(contradictoryDirectReimbursement.status,400,"renter-direct premiums cannot create a business reimbursement receivable");
  const policy={vehicle_identification:vehicleId,policy_reference:"SYNTHETIC-REPLACEMENT-0041",effective_start:"2025-04-01",effective_end:"2029-03-31",coverage_type:"pd_protect",actual_monthly_premium_cents:6400,payment_frequency:"monthly",provider:"Sample Protection Product",underwriter:"Sample Underwriter",financing_provider:"Sample Funding Provider",policy_expiry:"2029-03-31",policy_purchase_odometer_km:123,base_premium_cents:240000,referral_fee_cents:0,policy_fee_cents:5000,total_policy_cost_cents:245000,financed_principal_cents:245000,financed_fees_cents:0,financing_term_months:48,annual_interest_rate_bps:900,apr_bps:950,total_cost_of_credit_cents:62200,total_scheduled_payments_cents:307200,financing_effective_date:"2025-04-01",monthly_installment_cents:6400,rideshare_delivery_endorsement:"no",notes:"Synthetic policy. Scheduled only."};
  const first=await send("/api/vehicle-insurance-premiums","POST",policy);assert.equal(first.status,201,JSON.stringify(first.value));
  const duplicate=await send("/api/vehicle-insurance-premiums","POST",policy);assert.equal(duplicate.status,201,JSON.stringify(duplicate.value));assert.equal(duplicate.value.identification,first.value.identification);
  const conflict=await send("/api/vehicle-insurance-premiums","POST",{...policy,apr_bps:1182});assert.equal(conflict.status,409,JSON.stringify(conflict.value));
  const policies=await send("/api/vehicle-insurance-premiums","GET");assert.equal(policies.value.length,1);assert.equal(policies.value[0].total_scheduled_payments_cents,307200);assert.equal(policies.value[0].policy_purchase_odometer_km,123);assert.equal(policies.value[0].financed_fees_cents,0);assert.equal(policies.value[0].rideshare_delivery_endorsement,"no");
  const db=new Database(path.join(dataDir,"rental-ledger.sqlite"),{readonly:true,fileMustExist:true});
  try{assert.equal((db.prepare("SELECT COUNT(*) AS n FROM expenses WHERE vehicle_identification=?").get(vehicleId) as any).n,0);assert.equal((db.prepare("SELECT COUNT(*) AS n FROM expense_payments").get() as any).n,0);assert.equal((db.prepare("SELECT COUNT(*) AS n FROM rental_payments").get() as any).n,0);assert.equal((db.prepare("SELECT COUNT(*) AS n FROM insurance_reimbursements").get() as any).n,0);assert.equal((db.prepare("SELECT COUNT(*) AS n FROM insurance_record_audit WHERE insurance_identification=?").get(scheduledCoverage.value.identification) as any).n,2);assert.equal(db.pragma("integrity_check")[0].integrity_check,"ok");}finally{db.close();}
});
