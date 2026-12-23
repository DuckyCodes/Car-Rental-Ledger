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
  let lastStatus = "not tried";
  for (let attempt = 0; attempt < 80; attempt += 1) {
    if (child.exitCode != null) throw new Error(`Synthetic server exited early with ${child.exitCode}`);
    try { const response = await fetch(`${url}/api/availability-blocks`); lastStatus = `HTTP ${response.status}`; if (response.ok) return; } catch (error) { lastStatus = String(error); }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Synthetic server did not become ready (${lastStatus})`);
}

test("synthetic server persists availability blocks and restores backups with receipt and DB rollback", async (t) => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "rental-ledger-api-test-"));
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
    const value = await response.json();
    return { status: response.status, value, cacheControl: response.headers.get("cache-control") };
  };

  const createdCar = await request("/api/cars", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Synthetic car", make_model: "Test model" }) });
  assert.equal(createdCar.status, 200);
  const carId = Number(createdCar.value.identification);
  const createdBlock = await request("/api/availability-blocks", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ vehicle_identification: carId, block_type: "maintenance", start_date: "2027-01-02", end_date: "2027-01-03", title: "Test service" }) });
  assert.equal(createdBlock.status, 201);
  const conflictingRental = await request("/api/rentals", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ vehicle_identification: carId, renter: "Synthetic renter", start_date: "2027-01-02", end_date: "2027-01-04", start_km: 0, end_km: 0, daily_rate: 100 }) });
  assert.equal(conflictingRental.status, 400);
  const conflict = await request("/api/availability-blocks", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ vehicle_identification: carId, block_type: "cleaning", start_date: "2027-01-02", end_date: "2027-01-04" }) });
  assert.equal(conflict.status, 400);
  const legacyRestore = await request("/api/restore", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ cars: [], rentals: [], expenses: [], valuations: [] }) });
  assert.equal(legacyRestore.status, 409);
  const nonV2WithBlocks = await request("/api/restore", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ version: 1, cars: [], rentals: [], expenses: [], valuations: [], fleet_availability_blocks: [] }) });
  assert.equal(nonV2WithBlocks.status, 409);
  assert.equal((await request("/api/availability-blocks")).value.length, 1);

  const uploaded = await request("/api/receipt", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "synthetic.pdf", data: `data:application/pdf;base64,${Buffer.from("synthetic receipt one").toString("base64")}` }) });
  assert.equal(uploaded.status, 200);
  const receiptName = String(uploaded.value.path).split("/").at(-1);
  const firstBackup = await request("/api/backup");
  assert.equal(firstBackup.status, 200);
  assert.match(firstBackup.cacheControl || "", /no-store/i);
  assert.equal(firstBackup.value.tables.fleet_availability_blocks.length, 1);
  const olderVersion2 = { ...firstBackup.value, tables: { ...firstBackup.value.tables } };
  delete olderVersion2.tables.fleet_availability_blocks;
  const olderV2Restore = await request("/api/restore", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(olderVersion2) });
  assert.equal(olderV2Restore.status, 409);
  assert.equal((await request("/api/availability-blocks")).value.length, 1);
  firstBackup.value.tables.cars[0].name = "Restored synthetic car";
  firstBackup.value.receipts[0].data = Buffer.from("synthetic restored receipt").toString("base64");
  const editedCar = await request(`/api/cars/${carId}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Changed synthetic car" }) });
  assert.equal(editedCar.status, 200);
  const restored = await request("/api/restore", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(firstBackup.value) });
  assert.equal(restored.status, 200, JSON.stringify(restored.value));
  assert.equal(restored.value.ok, true);
  assert.equal((await request("/api/cars")).value[0].name, "Restored synthetic car");
  assert.equal((await request("/api/availability-blocks")).value.length, 1);
  let receiptResponse = await fetch(`${base}/api/receipt/${receiptName}`);
  assert.match(receiptResponse.headers.get("cache-control") || "", /no-store/i);
  assert.equal(await receiptResponse.text(), "synthetic restored receipt");

  const failureBackup = (await request("/api/backup")).value;
  failureBackup.receipts[0].data = Buffer.from("must be rolled back").toString("base64");
  failureBackup.tables.cars.push({ ...failureBackup.tables.cars[0], identification: 999, name: null });
  const failedRestore = await request("/api/restore", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(failureBackup) });
  assert.equal(failedRestore.status, 400);
  assert.equal((await request("/api/cars")).value.length, 1);
  assert.equal((await request("/api/cars")).value[0].name, "Restored synthetic car");
  assert.equal((await request("/api/availability-blocks")).value.length, 1);
  receiptResponse = await fetch(`${base}/api/receipt/${receiptName}`);
  assert.match(receiptResponse.headers.get("cache-control") || "", /no-store/i);
  assert.equal(await receiptResponse.text(), "synthetic restored receipt");
});
