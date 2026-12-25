import test from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { mkdtemp, readdir, rm } from "node:fs/promises";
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

test("read-only server role cannot upload receipt files", async (t) => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "rental-ledger-readonly-test-"));
  const port = await freePort();
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const child = spawn(process.execPath, ["--import", "tsx", "server/index.ts"], {
    cwd: root,
    env: { ...process.env, PORT: String(port), RENTAL_LEDGER_DATA_DIR: dataDir, RENTAL_LEDGER_ROLE: "read-only" },
    stdio: "pipe",
  });
  let childOutput = "";
  child.stdout?.on("data", (chunk) => { childOutput += String(chunk); });
  child.stderr?.on("data", (chunk) => { childOutput += String(chunk); });
  t.after(async () => {
    if (child.exitCode == null && child.signalCode == null) child.kill("SIGTERM");
    if (child.exitCode == null && child.signalCode == null) await Promise.race([once(child, "exit"), new Promise((resolve) => setTimeout(resolve, 5000))]);
    await rm(dataDir, { recursive: true, force: true });
  });

  const base = `http://127.0.0.1:${port}`;
  let ready = false;
  let lastError = "No response";
  for (let attempt = 0; attempt < 80; attempt += 1) {
    if (child.exitCode != null) throw new Error(`Synthetic server exited early with ${child.exitCode}: ${childOutput}`);
    try {
      const response = await fetch(`${base}/api/availability-blocks`);
      if (response.ok) { ready = true; break; }
      lastError = `HTTP ${response.status}`;
    } catch (error) { lastError = String(error); }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.equal(ready, true, `Synthetic read-only server did not start (${lastError})\n${childOutput}`);

  const backupResponse = await fetch(`${base}/api/backup`);
  assert.equal(backupResponse.status, 403, "read-only role cannot export the full accounting database and receipt files");

  const response = await fetch(`${base}/api/receipt`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "synthetic.pdf", data: `data:application/pdf;base64,${Buffer.from("synthetic receipt").toString("base64")}` }),
  });
  assert.equal(response.status, 403);
  assert.deepEqual(await readdir(path.join(dataDir, "receipts")), []);

  const confirmedPaymentResponse=await fetch(`${base}/api/rentals/1/payment-reconciliations`,{
    method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({confirmation_type:"payment_amount",payment_type:"rental_receipt",amount_cents:10000,idempotency_key:"readonly-confirmation"}),
  });
  assert.equal(confirmedPaymentResponse.status,403);
  const scheduleCorrectionResponse=await fetch(`${base}/api/rentals/1/installment-schedule-reconciliation`,{
    method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({idempotency_key:"read-only-schedule-check",reason:"Read-only authorization check",allocation_method:"synthetic test allocation",items:[{installment_identification:1,expected_amount_cents:100,corrected_amount_cents:100,schedule_identification:1,expected_schedule_amount_cents:100}]}),
  });
  assert.equal(scheduleCorrectionResponse.status,403);
  const resolvePaymentResponse=await fetch(`${base}/api/rentals/1/payment-reconciliations/1/resolve`,{
    method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({payment_identification:1,reason:"Read-only authorization check"}),
  });
  assert.equal(resolvePaymentResponse.status,403);
});
