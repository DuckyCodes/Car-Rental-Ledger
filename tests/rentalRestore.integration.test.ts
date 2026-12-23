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
  for (let attempt = 0; attempt < 80; attempt += 1) {
    if (child.exitCode != null) throw new Error(`Synthetic server exited with ${child.exitCode}\n${childOutput}`);
    try {
      const response = await fetch(`${base}/api/availability-blocks`);
      if (response.ok) return { child, base };
    } catch { /* Wait for the local synthetic server to start. */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  await stopServer(child);
  throw new Error(`Synthetic server did not become ready\n${childOutput}`);
}

async function stopServer(child: ChildProcess) {
  if (child.exitCode == null && child.signalCode == null) child.kill("SIGTERM");
  if (child.exitCode == null && child.signalCode == null) await Promise.race([once(child, "exit"), new Promise((resolve) => setTimeout(resolve, 5000))]);
}

test("rental restore is manager-only, blocks availability conflicts, and leaves voided payments and journals intact", async (t) => {
  const managerData = await mkdtemp(path.join(os.tmpdir(), "rental-ledger-rental-restore-"));
  const staffData = await mkdtemp(path.join(os.tmpdir(), "rental-ledger-rental-restore-staff-"));
  const cleanups: (() => Promise<void>)[] = [
    async () => { await rm(managerData, { recursive: true, force: true }); },
    async () => { await rm(staffData, { recursive: true, force: true }); },
  ];
  t.after(async () => { for (const cleanup of cleanups) await cleanup(); });

  const staff = await startServer("staff", staffData);
  cleanups.unshift(() => stopServer(staff.child));
  assert.equal((await fetch(`${staff.base}/api/rentals/recently-deleted`)).status, 403);
  assert.equal((await fetch(`${staff.base}/api/rentals/1/restore`, { method: "POST" })).status, 403);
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
  const createRental = async (vehicleId: number, renter: string) => send("/api/rentals", "POST", {
    vehicle_identification: vehicleId,
    vehicle_assignments_json: JSON.stringify([{ vehicle_identification: vehicleId, start_date: "2026-03-01", end_date: "2026-03-11" }]),
    renter,
    booking_source: "Direct",
    start_date: "2026-03-01",
    end_date: "2026-03-11",
    start_km: 0,
    end_km: 0,
    daily_rate: 100,
    direct_total_income: 1000,
    entity_identification: 1,
    accounting_review_status: "confirmed",
    contract_amount_cents: 100_000,
  });

  const car = await send("/api/cars", "POST", { name: "Synthetic restore car", make_model: "Test vehicle", year: 2026 });
  assert.equal(car.status, 200, JSON.stringify(car.value));
  const vehicleId = Number(car.value.identification);
  const created = await createRental(vehicleId, "Synthetic archived renter");
  assert.equal(created.status, 200, JSON.stringify(created.value));
  const rentalId = Number(created.value.identification);
  const payment = await send(`/api/rentals/${rentalId}/payments`, "POST", {
    entity_identification: 1,
    payment_type: "rental_receipt",
    amount_cents: 25_000,
    transaction_date: "2026-03-05",
    payment_method: "bank transfer",
    idempotency_key: "rental-restore-test-receipt",
  });
  assert.equal(payment.status, 200, JSON.stringify(payment.value));
  const paymentId = Number(payment.value.payment.identification);

  assert.equal((await send(`/api/rentals/${rentalId}`, "DELETE")).status, 200);
  const archived = await request("/api/rentals/recently-deleted");
  assert.equal(archived.status, 200);
  assert.equal(archived.value.length, 1);
  assert.equal(archived.value[0].identification, rentalId);
  const afterArchive = await request("/api/backup");
  assert.equal(afterArchive.value.tables.rental_payments.find((row: any) => row.identification === paymentId).status, "void");
  assert.equal(afterArchive.value.tables.journal_entries.length > 0, true);

  const conflict = await createRental(vehicleId, "Synthetic conflicting renter");
  assert.equal(conflict.status, 200, JSON.stringify(conflict.value));
  const blockedRestore = await send(`/api/rentals/${rentalId}/restore`, "POST");
  assert.equal(blockedRestore.status, 409);
  assert.equal((await request("/api/rentals/recently-deleted")).value.some((row: any) => row.identification === rentalId), true);
  assert.equal((await send(`/api/rentals/${Number(conflict.value.identification)}`, "DELETE")).status, 200);
  const journalsBeforeRestore = (await request("/api/backup")).value.tables.journal_entries;

  const restored = await send(`/api/rentals/${rentalId}/restore`, "POST");
  assert.equal(restored.status, 200, JSON.stringify(restored.value));
  assert.equal(restored.value.rental.deleted_at, null);
  assert.equal(restored.value.rental.accounting_review_status, "unassigned");
  assert.equal(restored.value.voided_payment_count, 1);
  assert.equal(restored.value.accounting_review_required, true);
  assert.equal(restored.value.journal_history_changed, false);
  assert.equal((await request("/api/rentals/recently-deleted")).value.some((row: any) => row.identification === rentalId), false);
  assert.equal((await request("/api/rentals")).value.some((row: any) => row.identification === rentalId), true);
  const afterRestore = await request("/api/backup");
  assert.equal(afterRestore.value.tables.rental_payments.find((row: any) => row.identification === paymentId).status, "void");
  assert.equal(JSON.stringify(afterRestore.value.tables.journal_entries), JSON.stringify(journalsBeforeRestore));
  assert.ok(afterRestore.value.tables.rental_authorization_audit.some((row: any) => row.rental_identification === rentalId && row.action === "rental_restored"));
  assert.ok(afterRestore.value.tables.source_record_audit.some((row: any) => row.source_type === "rentals" && row.source_identification === rentalId && row.action === "updated" && row.reason.includes("restored")));
  assert.ok(afterRestore.value.tables.accounting_review_flags.some((row: any) => row.source_type === "rental" && row.source_identification === rentalId && row.status === "open" && row.reason.includes("restored")));
  assert.equal((await send(`/api/rentals/${rentalId}/restore`, "POST")).status, 404);
  assert.equal((await send("/api/rentals/not-an-id/restore", "POST")).status, 400);
});
