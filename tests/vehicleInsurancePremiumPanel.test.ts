import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Car } from "../src/model";
import { VehicleInsurancePremiumRows } from "../src/components/pages/VehicleInsurancePremiumPanel";

test("insurance policy display shows the schedule, disclosed terms, discrepancy, and coverage warning",()=>{
  const html=renderToStaticMarkup(React.createElement(VehicleInsurancePremiumRows,{cars:[{identification:4,name:"Synthetic Tesla Model Y TB935012",vin:"SYNTHETIC-VIN-TB935012"} as Car],rows:[{identification:1,vehicle_identification:4,policy_reference:"SYNTHETIC-PD-16088",effective_start:"2026-12-18",effective_end:"2030-12-17",actual_monthly_premium_cents:7521,payment_frequency:"monthly",coverage_type:"pd_protect",provider:"Pitcher & Doyle Protect",underwriter:"Northbridge Insurance",financing_provider:"FIRST Insurance Funding of Canada",policy_expiry:"2030-12-17",policy_purchase_odometer_km:42,base_premium_cents:276200,referral_fee_cents:0,policy_fee_cents:10000,total_policy_cost_cents:286200,financed_principal_cents:286200,financing_effective_date:"2026-12-18",financing_term_months:48,annual_interest_rate_bps:1099,apr_bps:1181,total_cost_of_credit_cents:72287,total_scheduled_payments_cents:358487,monthly_installment_cents:7521,rideshare_delivery_endorsement:"no",notes:"Synthetic schedule only."}]}));
  for(const phrase of ["PD Protect","SYNTHETIC-VIN-TB935012","Odometer at policy purchase 42 km","SYNTHETIC-PD-16088","2026-12-18","$75.21","Scheduled installment, not proof of payment","Annualized scheduled cash $902.52","Average premium recognition $59.63 / month","Base premium $2,762.00","Referral fee $0.00","Policy fee $100.00","Total policy cost $2,862.00","Financed principal $2,862.00","FIRST Insurance Funding of Canada","$722.87","average $15.06/month","$3,584.87","No rideshare/delivery endorsement","broker confirmation","$3,610.08","$25.21"])
    assert.ok(html.includes(phrase),`frontend omitted ${phrase}`);
});
