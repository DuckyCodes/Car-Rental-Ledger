import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import { isValidIsoDate } from "./dateValidation";

type InsuranceInstallmentInput = { amount_cents: number; due_date: string | null };

function row(db: Database.Database, id: number) {
  return db.prepare("SELECT * FROM insurance_reimbursement_obligations WHERE identification=?").get(id) as any;
}

function paidCents(db: Database.Database, obligation: any) {
  const posted = Number((db.prepare("SELECT COALESCE(SUM(amount_cents),0) AS amount FROM insurance_reimbursements WHERE insurance_identification=? AND status='posted'").get(Number(obligation.insurance_identification)) as any).amount || 0);
  const legacy = Number((db.prepare(`SELECT COALESCE(ROUND(ABS(e.amount)*100),0) AS amount
    FROM insurance_records i LEFT JOIN expenses e ON e.identification=i.reimbursement_expense_identification AND e.deleted_at IS NULL
    WHERE i.identification=?`).get(Number(obligation.insurance_identification)) as any)?.amount || 0);
  const confirmed = Number((db.prepare("SELECT COALESCE(SUM(amount_cents),0) AS amount FROM insurance_reimbursement_receipt_confirmations WHERE obligation_identification=? AND status='confirmed_unreconciled'").get(Number(obligation.identification)) as any).amount || 0);
  return posted + legacy + confirmed;
}

function installmentRows(db: Database.Database, plan: any) {
  if (!plan) return [];
  const version = db.prepare("SELECT * FROM insurance_reimbursement_collection_plan_versions WHERE plan_identification=? ORDER BY version DESC LIMIT 1").get(Number(plan.identification)) as any;
  if (!version) return [];
  const items = db.prepare(`SELECT i.*,COALESCE((SELECT SUM(a.amount_cents) FROM insurance_reimbursement_collection_plan_allocations a
      WHERE a.installment_identification=i.identification AND a.status='active'),0) AS allocated_cents
    FROM insurance_reimbursement_collection_plan_installments i WHERE i.plan_version_identification=?
    ORDER BY i.installment_ordinal,i.identification`).all(Number(version.identification)) as any[];
  return items.map(item => ({
    identification: Number(item.identification),
    ordinal: Number(item.installment_ordinal),
    amount_cents: Number(item.amount_cents),
    due_date: item.due_date || null,
    allocated_cents: Number(item.allocated_cents || 0),
    remaining_cents: Math.max(0, Number(item.amount_cents) - Number(item.allocated_cents || 0)),
  }));
}

export function getInsuranceReimbursementCollection(db: Database.Database, obligationId: number) {
  const obligation = row(db, obligationId);
  if (!obligation) return null;
  const planRow = db.prepare("SELECT * FROM insurance_reimbursement_collection_plans WHERE obligation_identification=? AND status='active' ORDER BY identification DESC LIMIT 1").get(obligationId) as any;
  const installments = installmentRows(db, planRow);
  const versions = planRow ? db.prepare("SELECT * FROM insurance_reimbursement_collection_plan_versions WHERE plan_identification=? ORDER BY version").all(Number(planRow.identification)) as any[] : [];
  const confirmations = db.prepare("SELECT * FROM insurance_reimbursement_receipt_confirmations WHERE obligation_identification=? ORDER BY identification").all(obligationId) as any[];
  const paid = paidCents(db, obligation);
  const remaining = Math.max(0, Number(obligation.amount_cents) - paid);
  const plan = planRow ? {
    identification: Number(planRow.identification),
    version: Number(planRow.current_version),
    status: installments.length > 0 && installments.every(item => item.remaining_cents === 0) ? "completed" : "active",
    total_cents: Number(versions.at(-1)?.total_cents || 0),
    installments,
    versions,
  } : null;
  return {
    ...obligation,
    amount_cents: Number(obligation.amount_cents),
    paid_amount_cents: paid,
    remaining_amount_cents: remaining,
    receipt_confirmations: confirmations,
    collection_plan: plan,
  };
}

export function listOwnerConfirmedInsuranceReimbursementCollections(db: Database.Database, rentalId?: number) {
  const obligations = (rentalId == null
    ? db.prepare("SELECT identification FROM insurance_reimbursement_obligations WHERE status='active' ORDER BY identification").all()
    : db.prepare("SELECT identification FROM insurance_reimbursement_obligations WHERE status='active' AND rental_identification=? ORDER BY identification").all(rentalId)) as any[];
  return obligations.map(item => getInsuranceReimbursementCollection(db, Number(item.identification))).filter(Boolean);
}

export function confirmOwnerInsuranceReimbursementObligation(db: Database.Database, input: any) {
  const insuranceId = Number(input.insurance_identification);
  const amount = Number(input.amount_cents);
  const key = String(input.idempotency_key || "").trim();
  const reason = String(input.reason || "").trim();
  const actor = String(input.actor_name || "Local operator").trim().slice(0, 120);
  if (!Number.isSafeInteger(insuranceId) || insuranceId <= 0) throw new Error("Choose a valid insurance record");
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error("Confirmed reimbursement must be a positive whole-cent amount");
  if (!key || key.length > 120 || reason.length < 8 || reason.length > 1000) throw new Error("Provide an idempotency key and an owner-confirmation reason of 8 to 1000 characters");
  const insurance = db.prepare("SELECT identification,rental_identification,reimbursement_expected_cents FROM insurance_records WHERE identification=?").get(insuranceId) as any;
  if (!insurance || insurance.rental_identification == null) throw new Error("Choose an insurance record linked to a rental");
  if (amount > Number(insurance.reimbursement_expected_cents || 0)) throw new Error("Confirmed reimbursement cannot exceed the recorded expected reimbursement");
  const replay = db.prepare("SELECT * FROM insurance_reimbursement_obligations WHERE idempotency_key=?").get(key) as any;
  if (replay) {
    if (Number(replay.insurance_identification) !== insuranceId || Number(replay.amount_cents) !== amount || replay.confirmation_reason !== reason)
      throw new Error("This owner-confirmation key was already used for different information");
    return { obligation: getInsuranceReimbursementCollection(db, Number(replay.identification)), replayed: true };
  }
  const existing = db.prepare("SELECT * FROM insurance_reimbursement_obligations WHERE insurance_identification=?").get(insuranceId) as any;
  if (existing) {
    if (Number(existing.amount_cents) !== amount) throw new Error("An owner-confirmed obligation already exists with a different amount. Review it before amending.");
    return { obligation: getInsuranceReimbursementCollection(db, Number(existing.identification)), replayed: true };
  }
  const created = db.prepare(`INSERT INTO insurance_reimbursement_obligations
    (insurance_identification,rental_identification,amount_cents,idempotency_key,confirmation_reason,confirmed_by)
    VALUES (?,?,?,?,?,?)`).run(insuranceId, Number(insurance.rental_identification), amount, key, reason, actor);
  const obligationId = Number(created.lastInsertRowid);
  db.prepare(`INSERT INTO insurance_reimbursement_collection_events(obligation_identification,event_type,detail,idempotency_key)
    VALUES (?,'owner_confirmed',?,?)`).run(obligationId, reason, `insurance-obligation-confirmed:${key}`);
  return { obligation: getInsuranceReimbursementCollection(db, obligationId), replayed: false };
}

function allocateReceiptToActivePlan(db: Database.Database, obligationId: number, confirmationId: number) {
  const plan = db.prepare("SELECT * FROM insurance_reimbursement_collection_plans WHERE obligation_identification=? AND status='active' ORDER BY identification DESC LIMIT 1").get(obligationId) as any;
  if (!plan) return;
  const version = db.prepare("SELECT * FROM insurance_reimbursement_collection_plan_versions WHERE plan_identification=? AND version=?").get(Number(plan.identification), Number(plan.current_version)) as any;
  if (!version) return;
  let available = Number((db.prepare("SELECT amount_cents FROM insurance_reimbursement_receipt_confirmations WHERE identification=? AND status='confirmed_unreconciled'").get(confirmationId) as any)?.amount_cents || 0);
  const items = db.prepare(`SELECT i.*,COALESCE((SELECT SUM(a.amount_cents) FROM insurance_reimbursement_collection_plan_allocations a
      WHERE a.installment_identification=i.identification AND a.status='active'),0) AS allocated_cents
    FROM insurance_reimbursement_collection_plan_installments i WHERE i.plan_version_identification=?
    ORDER BY CASE WHEN i.due_date IS NULL THEN 1 ELSE 0 END,i.due_date,i.installment_ordinal,i.identification`).all(Number(version.identification)) as any[];
  const insert = db.prepare(`INSERT OR IGNORE INTO insurance_reimbursement_collection_plan_allocations
    (plan_identification,installment_identification,receipt_confirmation_identification,amount_cents,idempotency_key)
    VALUES (?,?,?,?,?)`);
  for (const item of items) {
    if (available <= 0) break;
    const installmentRemaining = Math.max(0, Number(item.amount_cents) - Number(item.allocated_cents || 0));
    const amount = Math.min(available, installmentRemaining);
    if (amount <= 0) continue;
    insert.run(Number(plan.identification), Number(item.identification), confirmationId, amount, `insurance-reimbursement-plan-allocation:${confirmationId}:${item.identification}`);
    available -= amount;
  }
  if (available !== 0) throw new Error("Confirmed receipt exceeded the remaining installment plan amount");
}

export function confirmInsuranceReimbursementReceipt(db: Database.Database, input: any) {
  const obligationId = Number(input.obligation_identification);
  const amount = Number(input.amount_cents);
  const date = input.confirmed_transaction_date == null || input.confirmed_transaction_date === "" ? null : String(input.confirmed_transaction_date);
  const method = String(input.confirmed_payment_method || "").trim();
  const reference = String(input.confirmed_reference || "").trim();
  const notes = String(input.notes || "").trim();
  const key = String(input.idempotency_key || "").trim();
  if (!Number.isSafeInteger(obligationId) || obligationId <= 0) throw new Error("Choose a valid reimbursement obligation");
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error("Confirmed receipt must be a positive whole-cent amount");
  if (date && !isValidIsoDate(date)) throw new Error("Enter a valid payment date or leave it blank");
  if (method.length > 40 || reference.length > 120 || notes.length > 1000) throw new Error("Payment details exceed supported lengths");
  if (!key || key.length > 120) throw new Error("A receipt idempotency key is required");
  const existingByKey = db.prepare("SELECT * FROM insurance_reimbursement_receipt_confirmations WHERE idempotency_key=?").get(key) as any;
  if (existingByKey) {
    const same = Number(existingByKey.obligation_identification) === obligationId && Number(existingByKey.amount_cents) === amount
      && (existingByKey.confirmed_transaction_date || null) === date && existingByKey.confirmed_payment_method === method
      && existingByKey.confirmed_reference === reference && existingByKey.notes === notes;
    if (!same) throw new Error("This receipt key was already used for different information");
    return { confirmation: existingByKey, obligation: getInsuranceReimbursementCollection(db, obligationId), replayed: true };
  }
  const obligation = row(db, obligationId);
  if (!obligation || obligation.status !== "active") throw new Error("An active owner-confirmed reimbursement obligation was not found");
  const current = getInsuranceReimbursementCollection(db, obligationId)!;
  if (amount > current.remaining_amount_cents) throw new Error("Confirmed receipt cannot exceed the outstanding reimbursement amount");
  const created = db.prepare(`INSERT INTO insurance_reimbursement_receipt_confirmations
    (obligation_identification,amount_cents,confirmed_transaction_date,confirmed_payment_method,confirmed_reference,notes,idempotency_key)
    VALUES (?,?,?,?,?,?,?)`).run(obligationId, amount, date, method, reference, notes, key);
  const confirmationId = Number(created.lastInsertRowid);
  allocateReceiptToActivePlan(db, obligationId, confirmationId);
  db.prepare(`INSERT INTO insurance_reimbursement_collection_events(obligation_identification,event_type,detail,idempotency_key)
    VALUES (?,'receipt_confirmed',?,?)`).run(obligationId, `Confirmed reimbursement receipt recorded for bank matching; no cash or journal was posted.`, `insurance-reimbursement-receipt:${key}`);
  return { confirmation: db.prepare("SELECT * FROM insurance_reimbursement_receipt_confirmations WHERE identification=?").get(confirmationId), obligation: getInsuranceReimbursementCollection(db, obligationId), replayed: false };
}

export function matchInsuranceReimbursementReceipt(db: Database.Database, input: any) {
  const obligationId = Number(input.obligation_identification), confirmationId = Number(input.confirmation_identification), reimbursementId = Number(input.reimbursement_identification);
  if (![obligationId, confirmationId, reimbursementId].every(value => Number.isSafeInteger(value) && value > 0)) throw new Error("Choose a valid obligation, confirmed receipt, and posted reimbursement");
  const confirmation = db.prepare("SELECT * FROM insurance_reimbursement_receipt_confirmations WHERE identification=? AND obligation_identification=?").get(confirmationId, obligationId) as any;
  if (!confirmation) throw new Error("Confirmed reimbursement receipt was not found");
  if (confirmation.status === "matched") {
    if (Number(confirmation.matched_reimbursement_identification) === reimbursementId) return { confirmation, replayed: true };
    throw new Error("This confirmed receipt is already matched to another posted reimbursement");
  }
  if (confirmation.status !== "confirmed_unreconciled") throw new Error("Only an unmatched confirmed receipt can be reconciled");
  const obligation = row(db, obligationId);
  const payment = db.prepare("SELECT * FROM insurance_reimbursements WHERE identification=? AND insurance_identification=? AND status='posted'").get(reimbursementId, Number(obligation.insurance_identification)) as any;
  if (!payment || Number(payment.amount_cents) !== Number(confirmation.amount_cents)) throw new Error("Choose an existing posted reimbursement with the exact confirmed amount");
  if (confirmation.confirmed_transaction_date && confirmation.confirmed_transaction_date !== payment.transaction_date) throw new Error("Posted reimbursement date does not match the confirmed date");
  if (confirmation.confirmed_payment_method && confirmation.confirmed_payment_method !== payment.payment_method) throw new Error("Posted reimbursement method does not match the confirmed method");
  if (confirmation.confirmed_reference && confirmation.confirmed_reference !== payment.transaction_reference) throw new Error("Posted reimbursement reference does not match the confirmed reference");
  const collision = db.prepare("SELECT identification FROM insurance_reimbursement_receipt_confirmations WHERE matched_reimbursement_identification=? AND status='matched'").get(reimbursementId);
  if (collision) throw new Error("This posted reimbursement is already matched to another confirmation");
  db.prepare("UPDATE insurance_reimbursement_receipt_confirmations SET status='matched',matched_reimbursement_identification=?,resolved_at=CURRENT_TIMESTAMP WHERE identification=? AND status='confirmed_unreconciled'").run(reimbursementId, confirmationId);
  const updated = db.prepare("SELECT * FROM insurance_reimbursement_receipt_confirmations WHERE identification=?").get(confirmationId) as any;
  db.prepare(`INSERT INTO insurance_reimbursement_collection_events(obligation_identification,event_type,detail,idempotency_key)
    VALUES (?,'receipt_matched',?,?)`).run(obligationId, `Matched to existing posted reimbursement #${reimbursementId}. No additional cash or journal was created.`, `insurance-reimbursement-matched:${confirmationId}`);
  return { confirmation: updated, replayed: false };
}

export function voidInsuranceReimbursementReceiptConfirmation(db: Database.Database, input: any) {
  const obligationId = Number(input.obligation_identification);
  const confirmationId = Number(input.confirmation_identification);
  const key = String(input.idempotency_key || "").trim();
  const reason = String(input.reason || "").trim();
  const actor = String(input.actor_name || "Local operator").trim().slice(0, 120);
  if (![obligationId, confirmationId].every(value => Number.isSafeInteger(value) && value > 0)) throw new Error("Choose a valid obligation and receipt confirmation");
  if (!key || key.length > 120 || reason.length < 8 || reason.length > 1000) throw new Error("Provide an idempotency key and a correction reason of 8 to 1000 characters");
  const replay = db.prepare("SELECT * FROM insurance_reimbursement_receipt_corrections WHERE idempotency_key=?").get(key) as any;
  if (replay) {
    if (Number(replay.obligation_identification) !== obligationId || Number(replay.receipt_confirmation_identification) !== confirmationId || replay.reason !== reason)
      throw new Error("This correction key was already used for different information");
    return { correction: replay, confirmation: db.prepare("SELECT * FROM insurance_reimbursement_receipt_confirmations WHERE identification=?").get(confirmationId), obligation: getInsuranceReimbursementCollection(db, obligationId), replayed: true };
  }
  const confirmation = db.prepare("SELECT * FROM insurance_reimbursement_receipt_confirmations WHERE identification=? AND obligation_identification=?").get(confirmationId, obligationId) as any;
  if (!confirmation) throw new Error("Receipt confirmation was not found for this obligation");
  if (confirmation.status === "matched" || confirmation.matched_reimbursement_identification != null) throw new Error("A bank-matched receipt cannot be voided");
  if (confirmation.status !== "confirmed_unreconciled") throw new Error("Only an unmatched confirmed receipt can be voided");
  const prior = db.prepare("SELECT identification FROM insurance_reimbursement_receipt_corrections WHERE receipt_confirmation_identification=?").get(confirmationId);
  if (prior) throw new Error("This receipt confirmation was already corrected");
  const correction = db.prepare(`INSERT INTO insurance_reimbursement_receipt_corrections(obligation_identification,receipt_confirmation_identification,reason,idempotency_key,corrected_by)
    VALUES (?,?,?,?,?)`).run(obligationId, confirmationId, reason, key, actor);
  db.prepare("UPDATE insurance_reimbursement_receipt_confirmations SET status='voided',resolved_at=CURRENT_TIMESTAMP WHERE identification=? AND status='confirmed_unreconciled'").run(confirmationId);
  db.prepare("UPDATE insurance_reimbursement_collection_plan_allocations SET status='voided',void_reason=?,voided_at=CURRENT_TIMESTAMP WHERE receipt_confirmation_identification=? AND status='active'").run(reason, confirmationId);
  return { correction: db.prepare("SELECT * FROM insurance_reimbursement_receipt_corrections WHERE identification=?").get(Number(correction.lastInsertRowid)), confirmation: db.prepare("SELECT * FROM insurance_reimbursement_receipt_confirmations WHERE identification=?").get(confirmationId), obligation: getInsuranceReimbursementCollection(db, obligationId), replayed: false };
}

export function saveInsuranceReimbursementCollectionPlan(db: Database.Database, input: any) {
  const obligationId = Number(input.obligation_identification);
  const planId = input.plan_identification == null || input.plan_identification === "" ? null : Number(input.plan_identification);
  const key = String(input.idempotency_key || "").trim();
  const reason = String(input.reason || "").trim();
  if (!Number.isSafeInteger(obligationId) || obligationId <= 0 || planId != null && (!Number.isSafeInteger(planId) || planId <= 0)) throw new Error("Choose a valid reimbursement obligation and plan");
  if (!key || key.length > 120 || reason.length < 8 || reason.length > 1000) throw new Error("Provide an idempotency key and plan reason of 8 to 1000 characters");
  if (!Array.isArray(input.installments) || input.installments.length < 1 || input.installments.length > 60) throw new Error("Enter 1 to 60 agreed installments");
  const installments: InsuranceInstallmentInput[] = input.installments.map((item: any) => ({ amount_cents: Number(item.amount_cents), due_date: item.due_date == null || item.due_date === "" ? null : String(item.due_date) }));
  if (installments.some(item => !Number.isSafeInteger(item.amount_cents) || item.amount_cents <= 0 || item.due_date != null && !isValidIsoDate(item.due_date))) throw new Error("Each installment needs positive whole cents and a valid agreed due date or no date");
  const total = installments.reduce((sum, item) => sum + item.amount_cents, 0);
  if (!Number.isSafeInteger(total)) throw new Error("Installment total is outside the supported amount range");
  const payload = JSON.stringify({ obligationId, planId, installments, reason });
  const hash = createHash("sha256").update(payload).digest("hex");
  const replay = db.prepare("SELECT plan_identification,request_hash FROM insurance_reimbursement_collection_plan_versions WHERE idempotency_key=?").get(key) as any;
  if (replay) {
    if (replay.request_hash !== hash) throw new Error("This plan key was already used for different information");
    const plan = db.prepare("SELECT * FROM insurance_reimbursement_collection_plans WHERE identification=?").get(Number(replay.plan_identification)) as any;
    return { plan: planDetails(db, plan), replayed: true };
  }
  const obligation = row(db, obligationId);
  if (!obligation || obligation.status !== "active") throw new Error("An active owner-confirmed reimbursement obligation was not found");
  const collection = getInsuranceReimbursementCollection(db, obligationId)!;
  if (total !== collection.remaining_amount_cents) throw new Error(`Installments must total the remaining reimbursement obligation of ${collection.remaining_amount_cents} cents`);
  let plan: any;
  if (planId == null) {
    plan = db.prepare("SELECT * FROM insurance_reimbursement_collection_plans WHERE obligation_identification=? AND status='active' ORDER BY identification DESC LIMIT 1").get(obligationId) as any;
    if (plan && planDetails(db, plan)?.status === "active") throw new Error("An active collection plan already exists. Amend that plan instead.");
    if (plan) db.prepare("UPDATE insurance_reimbursement_collection_plans SET status='completed',updated_at=CURRENT_TIMESTAMP WHERE identification=?").run(Number(plan.identification));
    const created = db.prepare("INSERT INTO insurance_reimbursement_collection_plans(obligation_identification,status) VALUES (?,'active')").run(obligationId);
    plan = db.prepare("SELECT * FROM insurance_reimbursement_collection_plans WHERE identification=?").get(Number(created.lastInsertRowid));
  } else {
    plan = db.prepare("SELECT * FROM insurance_reimbursement_collection_plans WHERE identification=? AND obligation_identification=? AND status='active'").get(planId, obligationId) as any;
    if (!plan) throw new Error("Choose an active collection plan for this obligation");
  }
  const version = Number(plan.current_version || 0) + 1;
  const saved = db.prepare(`INSERT INTO insurance_reimbursement_collection_plan_versions(plan_identification,version,total_cents,request_hash,idempotency_key,reason)
    VALUES (?,?,?,?,?,?)`).run(Number(plan.identification), version, total, hash, key, reason);
  const versionId = Number(saved.lastInsertRowid);
  const insert = db.prepare("INSERT INTO insurance_reimbursement_collection_plan_installments(plan_version_identification,installment_ordinal,amount_cents,due_date) VALUES (?,?,?,?)");
  installments.forEach((item,index) => insert.run(versionId, index + 1, item.amount_cents, item.due_date));
  db.prepare("UPDATE insurance_reimbursement_collection_plans SET current_version=?,status='active',updated_at=CURRENT_TIMESTAMP WHERE identification=?").run(version, Number(plan.identification));
  const updatedPlan = db.prepare("SELECT * FROM insurance_reimbursement_collection_plans WHERE identification=?").get(Number(plan.identification)) as any;
  db.prepare(`INSERT INTO insurance_reimbursement_collection_events(obligation_identification,event_type,detail,idempotency_key)
    VALUES (?,'plan_saved',?,?)`).run(obligationId, reason, `insurance-reimbursement-plan:${key}`);
  return { plan: planDetails(db, updatedPlan), replayed: false };
}

function planDetails(db: Database.Database, plan: any) {
  if (!plan) return null;
  const version = db.prepare("SELECT * FROM insurance_reimbursement_collection_plan_versions WHERE plan_identification=? ORDER BY version DESC LIMIT 1").get(Number(plan.identification)) as any;
  if (!version) return null;
  const installments = installmentRows(db, plan);
  const versions = db.prepare("SELECT * FROM insurance_reimbursement_collection_plan_versions WHERE plan_identification=? ORDER BY version").all(Number(plan.identification)) as any[];
  return { identification: Number(plan.identification), version: Number(version.version), status: installments.length && installments.every(item => item.remaining_cents === 0) ? "completed" : "active", total_cents: Number(version.total_cents), installments, versions };
}
