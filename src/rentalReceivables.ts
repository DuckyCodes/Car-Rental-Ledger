export type InstallmentBalance = { identification:number; outstanding_cents:number; paid_cents:number; status:string };

export function installmentStatus(input:{amountCents:number;paidCents:number;dueDate:string;issueDate:string;today:string;cancelled?:boolean;adjusted?:boolean}) {
  const balance=Math.max(0,input.amountCents-input.paidCents);
  if(input.cancelled) return "cancelled";
  if(balance===0) return "paid";
  if(input.paidCents>0) return "partially_paid";
  if(input.dueDate<input.today) return "overdue";
  if(input.issueDate>input.today) return "scheduled";
  return input.adjusted?"adjusted":"unpaid";
}

/** FIFO receipts and reverse FIFO refunds; any remainder stays as customer credit. */
export function planInstallmentAllocations(installments:InstallmentBalance[],amountCents:number,direction:1|-1=1) {
  if(!Number.isSafeInteger(amountCents)||amountCents<0) throw new Error("Amount must be non-negative whole cents");
  let remaining=amountCents;
  const ordered=direction===1?installments:installments.slice().reverse();
  const allocations:{installment_identification:number;amount_cents:number}[]=[];
  for(const installment of ordered) {
    if(remaining===0) break;
    if(installment.status==="cancelled") continue;
    const available=direction===1?Math.max(0,installment.outstanding_cents):Math.max(0,installment.paid_cents);
    const amount=Math.min(remaining,available);
    if(amount) allocations.push({installment_identification:installment.identification,amount_cents:direction*amount});
    remaining-=amount;
  }
  return {allocations,unallocated_cents:remaining};
}

/** Reconcile cent-exact installment amounts to a confirmed contract value. */
export function allocateCentsByWeights(weights:number[],totalCents:number) {
  if(!Number.isSafeInteger(totalCents)||totalCents<0) throw new Error("Total must be non-negative whole cents");
  if(!weights.length) return [];
  const safe=weights.map(weight=>Math.max(0,Number(weight)||0));
  const denominator=safe.reduce((sum,value)=>sum+value,0)||safe.length;
  const shares=safe.map(value=>totalCents*(denominator===safe.length&&safe.every(x=>x===0)?1:value)/denominator);
  const amounts=shares.map(Math.floor);
  let remaining=totalCents-amounts.reduce((sum,value)=>sum+value,0);
  const order=shares.map((share,index)=>({index,fraction:share-Math.floor(share)})).sort((a,b)=>b.fraction-a.fraction||a.index-b.index);
  for(let i=0;i<remaining;i++) amounts[order[i%order.length].index]++;
  return amounts;
}
