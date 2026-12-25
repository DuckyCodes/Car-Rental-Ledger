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

async function startServer(role: string, dataDir: string) {
  const port = await freePort();
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const child = spawn(process.execPath, ["--import", "tsx", "server/index.ts"], {
    cwd: root,
    env: { ...process.env, PORT: String(port), RENTAL_LEDGER_DATA_DIR: dataDir, RENTAL_LEDGER_ROLE: role },
    stdio: "pipe",
  });
  let childOutput = "";
  child.stdout?.on("data", (chunk) => { childOutput += String(chunk); });
  child.stderr?.on("data", (chunk) => { childOutput += String(chunk); });
  const base = `http://127.0.0.1:${port}`;
  let last = "not tried";
  for (let attempt = 0; attempt < 80; attempt += 1) {
    if (child.exitCode != null) throw new Error(`Synthetic server exited with ${child.exitCode}\n${childOutput}`);
    try {
      const response = await fetch(`${base}/api/availability-blocks`);
      if (response.ok) return { child, base };
      last = `HTTP ${response.status}`;
    } catch (error) { last = String(error); }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Synthetic server did not become ready (${last})\n${childOutput}`);
}

async function stopServer(child: ChildProcess) {
  if (child.exitCode == null && child.signalCode == null) child.kill("SIGTERM");
  if (child.exitCode == null && child.signalCode == null) await Promise.race([once(child, "exit"), new Promise((resolve) => setTimeout(resolve, 5000))]);
}

test("vehicle restore is manager-only, restores only the archived car, and retains linked records", async (t) => {
  const managerData = await mkdtemp(path.join(os.tmpdir(), "rental-ledger-vehicle-restore-"));
  const staffData = await mkdtemp(path.join(os.tmpdir(), "rental-ledger-vehicle-restore-staff-"));
  const cleanups: (() => Promise<void>)[] = [
    async () => { await rm(managerData, { recursive: true, force: true }); },
    async () => { await rm(staffData, { recursive: true, force: true }); },
  ];
  t.after(async () => { for (const cleanup of cleanups) await cleanup(); });

  const staff = await startServer("staff", staffData);
  cleanups.unshift(() => stopServer(staff.child));
  const staffResponse = await fetch(`${staff.base}/api/cars/recently-deleted`);
  assert.equal(staffResponse.status, 403);
  const staffCarResponse = await fetch(`${staff.base}/api/cars`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Synthetic staff vehicle", make_model: "Test vehicle", year: 2026 }) });
  assert.equal(staffCarResponse.status, 200);
  const staffCar = await staffCarResponse.json() as { identification: number };
  const staffFinancingResponse = await fetch(`${staff.base}/api/cars/${staffCar.identification}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ loan_lender: "Synthetic lender" }) });
  assert.equal(staffFinancingResponse.status, 403);
  const staffDisplayNameResponse = await fetch(`${staff.base}/api/cars/${staffCar.identification}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Updated synthetic vehicle" }) });
  assert.equal(staffDisplayNameResponse.status, 200);
  const staffRestoreResponse = await fetch(`${staff.base}/api/cars/1/restore`, { method: "POST" });
  assert.equal(staffRestoreResponse.status, 403);
  await stopServer(staff.child);

  const manager = await startServer("administrator", managerData);
  cleanups.unshift(() => stopServer(manager.child));
  const request = async (url: string, init?: RequestInit) => {
    const response = await fetch(`${manager.base}${url}`, init);
    return { status: response.status, value: await response.json() as any };
  };
  const send = (url: string, method: string, body?: unknown) => request(url, {
    method,
    ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });

  const createdCar = await send("/api/cars", "POST", { name: "Synthetic restore car", make_model: "Test vehicle", year: 2026, accounting_review_status: "confirmed" });
  assert.equal(createdCar.status, 200, JSON.stringify(createdCar.value));
  const vehicleId = Number(createdCar.value.identification);
  const financingEdit = await send(`/api/cars/${vehicleId}`, "PUT", { loan_lender: "Synthetic lender", loan_original_amount: 10000,
    loan_annual_interest_rate: 6, loan_term_months: 12, loan_start_date: "2026-12-18", loan_first_payment_date: "2027-01-18",
    loan_monthly_payment: 860.66, loan_total_interest: 327.92 });
  assert.equal(financingEdit.status, 200, JSON.stringify(financingEdit.value));
  const financingLedger = await request(`/api/cars/${vehicleId}/financing-ledger`);
  assert.equal(financingLedger.value.revisions.length, 1);
  assert.equal(financingLedger.value.revisions[0].action, "manual_edit");
  const oldBackup = await request("/api/backup");
  const preFinancingBackup = structuredClone(oldBackup.value);
  delete preFinancingBackup.tables.cars[0].loan_lender;
  delete preFinancingBackup.tables.cars[0].loan_first_payment_date;
  assert.equal((await send("/api/restore", "POST", preFinancingBackup)).status, 409);
  const emptyVehicleBackup = structuredClone(oldBackup.value);
  emptyVehicleBackup.tables.cars = [];
  assert.equal((await send("/api/restore", "POST", emptyVehicleBackup)).status, 409);
  assert.equal((await request("/api/cars")).value.find((row: any) => row.identification === vehicleId).loan_lender, "Synthetic lender");
  const rental = await send("/api/rentals", "POST", { rental_type: "short_term", vehicle_identification: vehicleId,
    vehicle_assignments_json: JSON.stringify([{ vehicle_identification: vehicleId, start_date: "2026-03-01", end_date: "2026-03-11" }]),
    renter: "Synthetic renter", booking_source: "Direct", start_date: "2026-03-01", end_date: "2026-03-11", start_km: 0, end_km: 0,
    daily_rate: 100, direct_total_income: 1000, entity_identification: 1, accounting_review_status: "confirmed", contract_amount_cents: 100_000 });
  assert.equal(rental.status, 200, JSON.stringify(rental.value));
  const originalRentalId = Number(rental.value.identification);

  assert.equal((await send(`/api/cars/${vehicleId}`, "DELETE")).status, 200);
  assert.equal((await request("/api/cars")).value.some((row: any) => row.identification === vehicleId), false);
  const rentalsWhileVehicleArchived = await request("/api/rentals");
  assert.equal(rentalsWhileVehicleArchived.value.some((row: any) => row.identification === originalRentalId && row.vehicle_identification === vehicleId), true);
  const archived = await request("/api/cars/recently-deleted");
  assert.equal(archived.status, 200);
  assert.equal(archived.value.length, 1);
  assert.equal(archived.value[0].identification, vehicleId);

  const restored = await send(`/api/cars/${vehicleId}/restore`, "POST");
  assert.equal(restored.status, 200, JSON.stringify(restored.value));
  assert.equal(restored.value.deleted_at, null);
  assert.equal(restored.value.accounting_review_status, "confirmed");
  assert.equal(restored.value.loan_lender, "Synthetic lender");
  assert.equal((await request("/api/cars")).value.some((row: any) => row.identification === vehicleId), true);
  assert.equal((await request("/api/cars/recently-deleted")).value.length, 0);
  const rentals = await request("/api/rentals");
  assert.equal(rentals.value.length, 1);
  assert.equal(rentals.value[0].identification, originalRentalId);
  assert.equal(rentals.value[0].vehicle_identification, vehicleId);
  const backup = await request("/api/backup");
  assert.ok(backup.value.tables.source_record_audit.some((row: any) => row.source_type === "cars" && row.source_identification === vehicleId && row.action === "updated" && row.reason.includes("restored")));

  assert.equal((await send(`/api/cars/${vehicleId}/restore`, "POST")).status, 404);
  assert.equal((await send("/api/cars/not-an-id/restore", "POST")).status, 400);
});
