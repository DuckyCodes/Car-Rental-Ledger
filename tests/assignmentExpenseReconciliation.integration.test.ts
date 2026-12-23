import test from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

async function freePort() {
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const port = (probe.address() as { port: number }).port;
  await new Promise<void>((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()));
  return port;
}

async function waitForServer(url: string, child: ChildProcess) {
  let last = "not tried";
  for (let attempt = 0; attempt < 80; attempt += 1) {
    if (child.exitCode != null) throw new Error(`Synthetic server exited with ${child.exitCode}`);
    try { const response = await fetch(`${url}/api/availability-blocks`); last = `HTTP ${response.status}`; if (response.ok) return; }
    catch (error) { last = String(error); }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Synthetic server did not become ready (${last})`);
}

test("assignment reconciliation moves linked P&L expense by service date and leaves cash/AP/assets/debt and history unchanged", async (t) => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "rental-ledger-assignment-expense-test-"));
  const port = await freePort();
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const child = spawn(process.execPath, ["--import", "tsx", "server/index.ts"], {
    cwd: root,
    env: { ...process.env, PORT: String(port), RENTAL_LEDGER_DATA_DIR: dataDir, RENTAL_LEDGER_ROLE: "administrator" },
    stdio: "pipe",
  });
  let childOutput = "";
  child.stdout?.on("data", (chunk) => { childOutput += String(chunk); });
  child.stderr?.on("data", (chunk) => { childOutput += String(chunk); });
  const base = `http://127.0.0.1:${port}`;
  t.after(async () => {
    if (child.exitCode == null && child.signalCode == null) child.kill("SIGTERM");
    if (child.exitCode == null && child.signalCode == null) await Promise.race([once(child, "exit"), new Promise((resolve) => setTimeout(resolve, 5000))]);
    await rm(dataDir, { recursive: true, force: true });
  });
  try { await waitForServer(base, child); }
  catch (error) { throw new Error(`${String(error)}\n${childOutput}`); }
  const request = async (url: string, init?: RequestInit) => {
    const response = await fetch(`${base}${url}`, init);
    return { status: response.status, value: await response.json() as any };
  };
  const send = (url: string, method: string, body: unknown) => request(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const createdCars = await Promise.all([1, 2].map((index) => send("/api/cars", "POST", { name: `Synthetic expense car ${index}`, make_model: "Test" })));
  assert.ok(createdCars.every((result) => result.status === 200));
  const [car1, car2] = createdCars.map((result) => Number(result.value.identification));
  const rentalStart = "2026-04-01", rentalEnd = "2026-04-11";
  const createdRental = await send("/api/rentals", "POST", { rental_type: "short_term", vehicle_identification: car1,
    vehicle_assignments_json: JSON.stringify([{ vehicle_identification: car1, start_date: rentalStart, end_date: rentalEnd }]),
    renter: "Synthetic expense renter", booking_source: "Direct", start_date: rentalStart, end_date: rentalEnd,
    start_km: 0, end_km: 0, daily_rate: 100, direct_total_income: 1000, entity_identification: 1,
    accounting_review_status: "confirmed", contract_amount_cents: 100_000 });
  assert.equal(createdRental.status, 200, JSON.stringify(createdRental.value));
  const rentalId = Number(createdRental.value.identification);
  const createdExpense = await send("/api/expenses", "POST", { vehicle_identification: car1, rental_identification: rentalId,
    date: "2026-04-07", incurred_date: "2026-04-07", category: "Maintenance", description: "Synthetic linked repair",
    amount: 50, treatment: "operating", entity_identification: 1, accounting_review_status: "confirmed" });
  assert.equal(createdExpense.status, 200, JSON.stringify(createdExpense.value));
  const expenseId = Number(createdExpense.value.identification);
  let before = (await request("/api/backup")).value;
  const accountCodeById = new Map<number, string>(before.tables.accounts.map((account: any) => [account.identification, account.code]));
  const accountBalance = (backup: any, code: string) => backup.tables.journal_lines
    .filter((line: any) => accountCodeById.get(line.account_identification) === code)
    .reduce((sum: number, line: any) => sum + Number(line.debit_cents) - Number(line.credit_cents), 0);
  const expenseVehicleBalance = (backup: any, vehicleId: number) => backup.tables.journal_lines
    .filter((line: any) => line.expense_identification === expenseId && line.vehicle_identification === vehicleId && accountCodeById.get(line.account_identification) === "5000")
    .reduce((sum: number, line: any) => sum + Number(line.debit_cents) - Number(line.credit_cents), 0);
  const originalExpenseEntries = before.tables.journal_entries.filter((entry: any) => entry.source_type === "expense" && entry.source_identification === expenseId);
  const originalExpenseLines = before.tables.journal_lines.filter((line: any) => originalExpenseEntries.some((entry: any) => entry.identification === line.journal_entry_identification));
  assert.equal(expenseVehicleBalance(before, car1), 5000);
  assert.equal(expenseVehicleBalance(before, car2), 0);
  const protectedBalances = new Map(["1000", "1500", "2000", "2300"].map((code) => [code, accountBalance(before, code)]));

  const proposed = JSON.stringify([
    { vehicle_identification: car1, start_date: rentalStart, end_date: "2026-04-06" },
    { vehicle_identification: car2, start_date: "2026-04-06", end_date: rentalEnd },
  ]);
  const previewUrl = `/api/rentals/${rentalId}/assignment-reconciliation/preview`;
  const decisionUrl = `/api/rentals/${rentalId}/assignment-reconciliation/decision`;
  const previewResult = await send(previewUrl, "POST", { vehicle_assignments_json: proposed });
  assert.equal(previewResult.status, 200, JSON.stringify(previewResult.value));
  const preview = previewResult.value;
  assert.deepEqual(preview.blockers, []);
  assert.deepEqual(preview.linked_expense_assignments, [{ expense_identification: expenseId, service_date: "2026-04-07", current_vehicle_identification: car1, target_vehicle_identification: car2 }]);
  assert.equal(preview.expense_by_month.find((row: any) => row.expense_identification === expenseId && row.vehicle_identification === car1)?.delta_cents, -5000);
  assert.equal(preview.expense_by_month.find((row: any) => row.expense_identification === expenseId && row.vehicle_identification === car2)?.delta_cents, 5000);

  const payment = await send(`/api/expenses/${expenseId}/payments`, "POST", { amount_cents: 1000, transaction_date: "2026-04-08",
    payment_method: "Synthetic test", idempotency_key: "synthetic-expense-payment", funding_source: "business_account" });
  assert.equal(payment.status, 200, JSON.stringify(payment.value));
  const approval = { decision: "approve", vehicle_assignments_json: proposed, preview_hash: preview.preview_hash,
    idempotency_key: "reconcile-expense-rental", reason: "Corrected vehicle handoff date" };
  const staleApproval = await send(decisionUrl, "POST", approval);
  assert.equal(staleApproval.status, 409, "new posted expense payment journal rows must stale the preview");
  const refreshedPreviewResult = await send(previewUrl, "POST", { vehicle_assignments_json: proposed });
  assert.equal(refreshedPreviewResult.status, 200);
  approval.preview_hash = refreshedPreviewResult.value.preview_hash;
  before = (await request("/api/backup")).value;
  const beforeAccountCodeById = new Map<number, string>(before.tables.accounts.map((account: any) => [account.identification, account.code]));
  accountCodeById.clear();
  for (const [id, code] of beforeAccountCodeById) accountCodeById.set(id, code);
  const beforeOriginalExpenseEntries = before.tables.journal_entries.filter((entry: any) => entry.source_type === "expense" && entry.source_identification === expenseId);
  const beforeOriginalExpenseLines = before.tables.journal_lines.filter((line: any) => beforeOriginalExpenseEntries.some((entry: any) => entry.identification === line.journal_entry_identification));
  originalExpenseEntries.splice(0, originalExpenseEntries.length, ...beforeOriginalExpenseEntries);
  originalExpenseLines.splice(0, originalExpenseLines.length, ...beforeOriginalExpenseLines);
  protectedBalances.clear();
  for (const code of ["1000", "1500", "2000", "2300"]) protectedBalances.set(code, accountBalance(before, code));
  const approved = await send(decisionUrl, "POST", approval);
  assert.equal(approved.status, 200, JSON.stringify(approved.value));
  assert.equal(approved.value.rental.identification, rentalId);
  assert.ok(approved.value.journal_entry_identifications.length > 0);
  const after = (await request("/api/backup")).value;
  const updatedExpense = after.tables.expenses.find((expense: any) => expense.identification === expenseId);
  assert.equal(updatedExpense.vehicle_identification, car2);
  for (const [code, balance] of protectedBalances) assert.equal(accountBalance(after, code), balance, `account ${code} must remain unchanged`);
  assert.equal(accountBalance(after, "5000"), accountBalance(before, "5000"), "total expense account balance must remain unchanged");
  assert.equal(expenseVehicleBalance(after, car1), 0);
  assert.equal(expenseVehicleBalance(after, car2), 5000);
  const originalEntriesAfter = after.tables.journal_entries.filter((entry: any) => originalExpenseEntries.some((original: any) => original.identification === entry.identification));
  const originalLinesAfter = after.tables.journal_lines.filter((line: any) => originalExpenseLines.some((original: any) => original.identification === line.identification));
  assert.deepEqual(originalEntriesAfter, originalExpenseEntries, "existing expense journal entries stay unchanged");
  assert.deepEqual(originalLinesAfter, originalExpenseLines, "existing expense journal lines stay unchanged");
  const expenseReclasses = after.tables.journal_entries.filter((entry: any) => entry.source_type === "rental_assignment_reconciliation" && entry.idempotency_key.includes(`:expense:${expenseId}:`));
  assert.equal(expenseReclasses.length, 1);
  const reclassLines = after.tables.journal_lines.filter((line: any) => expenseReclasses.some((entry: any) => entry.identification === line.journal_entry_identification));
  assert.ok(reclassLines.every((line: any) => accountCodeById.get(line.account_identification) === "5000"));
  assert.equal(reclassLines.reduce((sum: number, line: any) => sum + Number(line.debit_cents), 0), reclassLines.reduce((sum: number, line: any) => sum + Number(line.credit_cents), 0));
  const replay = await send(decisionUrl, "POST", approval);
  assert.equal(replay.status, 200);
  assert.equal(replay.value.replayed, true);
  assert.equal((await request("/api/backup")).value.tables.journal_entries.length, after.tables.journal_entries.length);

  const secondRentalStart = "2026-05-01", secondRentalEnd = "2026-05-11";
  const secondRental = await send("/api/rentals", "POST", { rental_type: "short_term", vehicle_identification: car1,
    vehicle_assignments_json: JSON.stringify([{ vehicle_identification: car1, start_date: secondRentalStart, end_date: secondRentalEnd }]),
    renter: "Synthetic capital renter", booking_source: "Direct", start_date: secondRentalStart, end_date: secondRentalEnd,
    start_km: 0, end_km: 0, daily_rate: 100, direct_total_income: 1000, entity_identification: 1,
    accounting_review_status: "confirmed", contract_amount_cents: 100_000 });
  assert.equal(secondRental.status, 200, JSON.stringify(secondRental.value));
  const secondId = Number(secondRental.value.identification);
  const capitalExpense = await send("/api/expenses", "POST", { vehicle_identification: car1, rental_identification: secondId,
    date: "2026-05-07", incurred_date: "2026-05-07", category: "Vehicle improvement", description: "Synthetic capital repair",
    amount: 300, treatment: "capital", entity_identification: 1, accounting_review_status: "confirmed" });
  assert.equal(capitalExpense.status, 200, JSON.stringify(capitalExpense.value));
  const principalExpense = await send("/api/expenses", "POST", { vehicle_identification: car1, rental_identification: secondId,
    date: "2026-05-08", incurred_date: "2026-05-08", category: "Finance payment — principal", description: "Synthetic vehicle loan principal",
    amount: 90, treatment: "loan_principal", entity_identification: 1, accounting_review_status: "confirmed" });
  assert.equal(principalExpense.status, 200, JSON.stringify(principalExpense.value));
  const shareholderAdvance = await send("/api/expenses", "POST", { vehicle_identification: car1, rental_identification: secondId,
    date: "2026-05-09", incurred_date: "2026-05-09", category: "Shareholder advance", description: "Synthetic shareholder-funded cost",
    amount: 40, treatment: "shareholder_advance", entity_identification: 1, accounting_review_status: "confirmed" });
  assert.equal(shareholderAdvance.status, 200, JSON.stringify(shareholderAdvance.value));
  const secondProposed = JSON.stringify([
    { vehicle_identification: car1, start_date: secondRentalStart, end_date: "2026-05-06" },
    { vehicle_identification: car2, start_date: "2026-05-06", end_date: secondRentalEnd },
  ]);
  const beforeFinancePreview = (await request("/api/backup")).value;
  const blocked = await send(`/api/rentals/${secondId}/assignment-reconciliation/preview`, "POST", { vehicle_assignments_json: secondProposed });
  assert.equal(blocked.status, 200, JSON.stringify(blocked.value));
  assert.ok(blocked.value.blockers.some((reason: string) => reason.includes("capitalizes an asset") && reason.includes("asset subledger allocation")));
  assert.equal(blocked.value.blockers.filter((reason: string) => reason.includes("affects financing or shareholder balances") && reason.includes("does not establish which vehicle owns the financed balance")).length, 2,
    "loan principal and shareholder advances both remain blocked");
  const afterFinancePreview = (await request("/api/backup")).value;
  assert.deepEqual(afterFinancePreview.tables.accounts, beforeFinancePreview.tables.accounts, "finance blockers must not mutate account definitions or balances");
  assert.deepEqual(afterFinancePreview.tables.journal_entries, beforeFinancePreview.tables.journal_entries, "blocked finance previews must not post any history");
  assert.deepEqual(afterFinancePreview.tables.journal_lines, beforeFinancePreview.tables.journal_lines, "blocked finance previews must not mutate journal lines");
  const financeApproval = await send(`/api/rentals/${secondId}/assignment-reconciliation/decision`, "POST", { decision: "approve",
    vehicle_assignments_json: secondProposed, preview_hash: blocked.value.preview_hash,
    idempotency_key: "blocked-finance-allocation-test", reason: "Asset and debt allocation need explicit records" });
  assert.equal(financeApproval.status, 409, JSON.stringify(financeApproval.value));
  const afterFinanceApproval = (await request("/api/backup")).value;
  assert.deepEqual(afterFinanceApproval.tables.rentals, afterFinancePreview.tables.rentals, "blocked finance approval must not change rental assignments");
  assert.deepEqual(afterFinanceApproval.tables.expenses, afterFinancePreview.tables.expenses, "blocked finance approval must not change expense vehicle attribution");
  assert.deepEqual(afterFinanceApproval.tables.accounts, afterFinancePreview.tables.accounts, "blocked finance approval must not change accounts or balances");
  assert.deepEqual(afterFinanceApproval.tables.journal_entries, afterFinancePreview.tables.journal_entries, "blocked finance approval must not post journal entries");
  assert.deepEqual(afterFinanceApproval.tables.journal_lines, afterFinancePreview.tables.journal_lines, "blocked finance approval must not mutate journal lines");
  assert.deepEqual(afterFinanceApproval.tables.rental_assignment_reconciliation_actions, afterFinancePreview.tables.rental_assignment_reconciliation_actions,
    "blocked finance approval must not record a reconciliation action");

  const thirdRentalStart = "2026-06-01", thirdRentalEnd = "2026-06-11";
  const thirdRental = await send("/api/rentals", "POST", { rental_type: "short_term", vehicle_identification: car1,
    vehicle_assignments_json: JSON.stringify([{ vehicle_identification: car1, start_date: thirdRentalStart, end_date: thirdRentalEnd }]),
    renter: "Synthetic insurance renter", booking_source: "Direct", start_date: thirdRentalStart, end_date: thirdRentalEnd,
    start_km: 0, end_km: 0, daily_rate: 100, direct_total_income: 1000, entity_identification: 1,
    accounting_review_status: "confirmed", contract_amount_cents: 100_000 });
  assert.equal(thirdRental.status, 200, JSON.stringify(thirdRental.value));
  const thirdId = Number(thirdRental.value.identification);
  const insuranceExpense = await send("/api/expenses", "POST", { vehicle_identification: car1, rental_identification: thirdId,
    date: "2026-06-01", incurred_date: "2026-06-01", category: "Commercial insurance", description: "Synthetic linked insurance",
    amount: 200, treatment: "operating", entity_identification: 1, accounting_review_status: "confirmed" });
  assert.equal(insuranceExpense.status, 200, JSON.stringify(insuranceExpense.value));
  const insuranceRecord = await send("/api/insurance-records", "POST", { vehicle_identification: car1, rental_identification: thirdId,
    period_start: "2026-06-01", period_end: "2026-06-30", coverage_start: "2026-06-01", coverage_end: "2026-06-30",
    provider: "Synthetic insurer", policy_reference: "SYNTHETIC-POLICY", amount_cents: 20_000,
    responsibility: "company", expense_identification: Number(insuranceExpense.value.identification), reimbursement_expected_cents: 10_000 });
  assert.equal(insuranceRecord.status, 200, JSON.stringify(insuranceRecord.value));
  const beforeInsurancePreview = (await request("/api/backup")).value;
  const insuranceProposed = JSON.stringify([
    { vehicle_identification: car1, start_date: thirdRentalStart, end_date: "2026-06-06" },
    { vehicle_identification: car2, start_date: "2026-06-06", end_date: thirdRentalEnd },
  ]);
  const insuranceBlocked = await send(`/api/rentals/${thirdId}/assignment-reconciliation/preview`, "POST", { vehicle_assignments_json: insuranceProposed });
  assert.equal(insuranceBlocked.status, 200, JSON.stringify(insuranceBlocked.value));
  assert.ok(insuranceBlocked.value.blockers.some((reason: string) => reason.includes("one vehicle for the full coverage period") && reason.includes("coverage and reimbursement amounts")));
  const insuranceApproval = await send(`/api/rentals/${thirdId}/assignment-reconciliation/decision`, "POST", { decision: "approve",
    vehicle_assignments_json: insuranceProposed, preview_hash: insuranceBlocked.value.preview_hash,
    idempotency_key: "blocked-insurance-allocation-test", reason: "Coverage allocation requires an explicit dated model" });
  assert.equal(insuranceApproval.status, 409, JSON.stringify(insuranceApproval.value));
  const afterInsurancePreview = (await request("/api/backup")).value;
  assert.deepEqual(afterInsurancePreview.tables.rentals, beforeInsurancePreview.tables.rentals, "blocked insurance approval must not change rental assignments");
  assert.deepEqual(afterInsurancePreview.tables.expenses, beforeInsurancePreview.tables.expenses, "blocked insurance approval must not change expense vehicle attribution");
  assert.deepEqual(afterInsurancePreview.tables.insurance_records, beforeInsurancePreview.tables.insurance_records);
  assert.deepEqual(afterInsurancePreview.tables.accounts, beforeInsurancePreview.tables.accounts, "blocked insurance approval must not change accounts or balances");
  assert.deepEqual(afterInsurancePreview.tables.journal_entries, beforeInsurancePreview.tables.journal_entries, "blocked insurance approval must not post any history");
  assert.deepEqual(afterInsurancePreview.tables.journal_lines, beforeInsurancePreview.tables.journal_lines, "blocked insurance approval must not mutate journal lines");
  assert.deepEqual(afterInsurancePreview.tables.rental_assignment_reconciliation_actions, beforeInsurancePreview.tables.rental_assignment_reconciliation_actions,
    "blocked insurance approval must not record a reconciliation action");
});
