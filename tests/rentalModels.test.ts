import test from "node:test";
import assert from "node:assert/strict";
import { validateVehicleAssignments } from "../src/rentalAssignments";
import { validateRentalAssignmentAvailability } from "../server/vehicleAssignmentValidation";
import { rentalAssignmentDisplayRows, rentalMatchesVehicleFilter } from "../src/rentalVehicleFilter";

test("rental vehicle filters match any switch segment and record rows show all dated segments", () => {
  const rental = {
    identification: 9, vehicle_identification: 1, start_date: "2026-12-01", end_date: "2026-12-11",
    vehicle_assignments_json: JSON.stringify([
      { vehicle_identification: 1, start_date: "2026-12-01", end_date: "2026-12-05" },
      { vehicle_identification: 2, start_date: "2026-12-05", end_date: "2026-12-09" },
      { vehicle_identification: 3, start_date: "2026-12-09", end_date: "2026-12-11" },
    ]),
  };
  assert.equal(rentalMatchesVehicleFilter(rental, "1"), true);
  assert.equal(rentalMatchesVehicleFilter(rental, "2"), true);
  assert.equal(rentalMatchesVehicleFilter(rental, "3"), true);
  assert.equal(rentalMatchesVehicleFilter(rental, "4"), false);
  assert.equal(rentalMatchesVehicleFilter(rental, "all"), true);
  assert.deepEqual(rentalAssignmentDisplayRows(rental).map(({ vehicle_identification, start_date, end_date }) => ({ vehicle_identification, start_date, end_date })), [
    { vehicle_identification: 1, start_date: "2026-12-01", end_date: "2026-12-05" },
    { vehicle_identification: 2, start_date: "2026-12-05", end_date: "2026-12-09" },
    { vehicle_identification: 3, start_date: "2026-12-09", end_date: "2026-12-11" },
  ]);
});

test("legacy and malformed rental timelines remain visible under their primary vehicle", () => {
  const legacy = { identification: 9, vehicle_identification: 1, start_date: "2026-12-01", end_date: "2026-12-11", vehicle_assignments_json: "[]" };
  const malformed = { ...legacy, vehicle_assignments_json: "not-json" };
  assert.equal(rentalMatchesVehicleFilter(legacy, "1"), true);
  assert.equal(rentalMatchesVehicleFilter(malformed, "1"), true);
  assert.equal(rentalAssignmentDisplayRows(malformed)[0].vehicle_identification, 1);
});

test("vehicle assignments reject malformed, gapped, overlapping, out-of-range and invalid-vehicle timelines", () => {
  const rental={identification:9,vehicle_identification:1,start_date:"2026-12-01",end_date:"2026-12-11"};
  const vehicles=new Set([1,2]);
  assert.equal(validateVehicleAssignments(rental,"not-json",vehicles).valid,false);
  assert.equal(validateVehicleAssignments(rental,[{vehicle_identification:1,start_date:"2026-12-01",end_date:"2026-12-05"},{vehicle_identification:2,start_date:"2026-12-06",end_date:"2026-12-11"}],vehicles).valid,false);
  assert.equal(validateVehicleAssignments(rental,[{vehicle_identification:1,start_date:"2026-12-01",end_date:"2026-12-07"},{vehicle_identification:2,start_date:"2026-12-06",end_date:"2026-12-11"}],vehicles).valid,false);
  assert.equal(validateVehicleAssignments(rental,[{vehicle_identification:3,start_date:"2026-12-01",end_date:"2026-12-11"}],vehicles).valid,false);
  assert.equal(validateVehicleAssignments(rental,[{vehicle_identification:1,start_date:"2026-11-30",end_date:"2026-12-11"}],vehicles).valid,false);
});

test("vehicle assignment availability catches replacement conflicts and permits adjacent bookings", () => {
  const vehicles=new Set([1,2,3]);
  const proposed={identification:9,vehicle_identification:1,start_date:"2026-12-01",end_date:"2026-12-11"};
  const proposedSegments=[{vehicle_identification:1,start_date:"2026-12-01",end_date:"2026-12-05"},{vehicle_identification:2,start_date:"2026-12-05",end_date:"2026-12-11"}];
  const existing={identification:10,vehicle_identification:2,start_date:"2026-12-08",end_date:"2026-12-12",vehicle_assignments_json:"[]"};
  const conflict=validateRentalAssignmentAvailability(proposed,proposedSegments,vehicles,[existing]);
  assert.equal(conflict.valid,false);
  const adjacent={...existing,start_date:"2026-12-11",end_date:"2026-12-15"};
  assert.equal(validateRentalAssignmentAvailability(proposed,proposedSegments,vehicles,[adjacent]).valid,true);
  assert.equal(validateRentalAssignmentAvailability(proposed,proposedSegments,vehicles,[existing],new Set([10])).valid,true);
});
import { calculateInsurancePassThroughCents, calculateMileageLedger, calculateMonthlyContractTotal, calculateMonthlyMileage, calculateShortTermPrice, monthlyBillingDates } from "../src/rentalModels";
import { installmentStatus, planInstallmentAllocations } from "../src/rentalReceivables";

test("monthly mileage disables historical carry-forward unless opted in", () => {
  assert.deepEqual(calculateMonthlyMileage(1000, 800, 300), { available_km:1000,actual_km:800,remaining_km:200,excess_km:0,carry_forward_km:0 });
  assert.deepEqual(calculateMonthlyMileage(1000, 800, 300,"unlimited"), { available_km:1300,actual_km:800,remaining_km:500,excess_km:0,carry_forward_km:500 });
  assert.equal(calculateMonthlyMileage(1000,1600,250,"capped",300).excess_km,350);
  assert.equal(calculateMonthlyMileage(1000,400,0,"capped",300).carry_forward_km,300);
});

test("mileage ledger recalculation carries corrected odometer usage forward by configured policy",()=>{
  const ledger=calculateMileageLedger([{odometer_km:1200},{odometer_km:2900}],{startingOdometerKm:0,allowanceKm:1500,policy:"unlimited",excessRate:0.5});
  assert.deepEqual(ledger.map(({actual_km,available_km,excess_km,carry_forward_km,excess_charge_cents})=>({actual_km,available_km,excess_km,carry_forward_km,excess_charge_cents})),[
    {actual_km:1200,available_km:1500,excess_km:0,carry_forward_km:300,excess_charge_cents:0},
    {actual_km:1700,available_km:1800,excess_km:0,carry_forward_km:100,excess_charge_cents:0},
  ]);
  const capped=calculateMileageLedger([{odometer_km:1200},{odometer_km:2900}],{startingOdometerKm:0,allowanceKm:1500,policy:"capped",capKm:50,excessRate:0.5});
  assert.equal(capped[1].available_km,1550);
  assert.equal(capped[1].excess_km,150);
  assert.equal(capped[1].excess_charge_cents,7500);
});

test("short-term daily, weekly package, and discount pricing", () => {
  const range={startDate:"2027-01-01",endDate:"2027-01-10",dailyRate:50,weeklyRate:280};
  assert.equal(calculateShortTermPrice(range),450);
  assert.equal(calculateShortTermPrice({...range,useWeeklyPackage:true}),380);
  assert.equal(calculateShortTermPrice({...range,weeklyDiscountPercent:10}),405);
});

test("monthly billing schedule dates are bounded to the service period", () => {
  assert.deepEqual(monthlyBillingDates("2027-01-15","2027-03-10",1),["2027-02-01","2027-03-01"]);
});

test("monthly contract totals prorate using actual calendar month lengths",()=>{
  assert.equal(calculateMonthlyContractTotal("2027-01-01","2027-02-01",3100),3100);
  assert.equal(calculateMonthlyContractTotal("2027-01-16","2027-02-01",3100),1600);
});

test("installment allocations handle partial, cross-installment payments and customer credits",()=>{
  const installments=[1,2,3].map((identification)=>({identification,outstanding_cents:180000,paid_cents:0,status:"unpaid"}));
  const result=planInstallmentAllocations(installments,280000);
  assert.deepEqual(result.allocations,[{installment_identification:1,amount_cents:180000},{installment_identification:2,amount_cents:100000}]);
  assert.equal(result.unallocated_cents,0);
  assert.equal(planInstallmentAllocations(installments,600000).unallocated_cents,60000);
});

test("refund allocations unwind the latest paid installment first and statuses track due dates",()=>{
  const result=planInstallmentAllocations([{identification:1,outstanding_cents:0,paid_cents:180000,status:"paid"},{identification:2,outstanding_cents:80000,paid_cents:100000,status:"partially_paid"}],120000,-1);
  assert.deepEqual(result.allocations,[{installment_identification:2,amount_cents:-100000},{installment_identification:1,amount_cents:-20000}]);
  assert.equal(installmentStatus({amountCents:180000,paidCents:60000,dueDate:"2027-01-01",issueDate:"2026-12-01",today:"2027-01-03"}),"partially_paid");
  assert.equal(installmentStatus({amountCents:180000,paidCents:0,dueDate:"2027-01-01",issueDate:"2026-12-01",today:"2027-01-03"}),"overdue");
});

test("insurance premium changes are pro-rated to effective days without changing prior periods",()=>{
  assert.equal(calculateInsurancePassThroughCents(20000,"2027-01-01","2027-02-01","2027-01-01"),20000);
  assert.equal(calculateInsurancePassThroughCents(20000,"2027-01-01","2027-02-01","2027-01-16"),Math.round(20000*16/31));
  assert.equal(calculateInsurancePassThroughCents(20000,"2027-01-01","2027-02-01","2027-01-01","2027-01-15"),Math.round(20000*15/31));
});
