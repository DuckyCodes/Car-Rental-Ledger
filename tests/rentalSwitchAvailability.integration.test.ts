import test from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findVehiclesAvailableDuring, fleetCalendarRows } from "../src/fleetCalendar";
import type { Car, FleetAvailabilityBlock, Rental } from "../src/model";

async function freePort() {
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const port = (probe.address() as { port: number }).port;
  await new Promise<void>((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()));
  return port;
}

async function startServer(root: string, port: number, dataDir: string) {
  const child = spawn(process.execPath, ["--import", "tsx", "server/index.ts"], {
    cwd: root,
    env: { ...process.env, PORT: String(port), RENTAL_LEDGER_DATA_DIR: dataDir, RENTAL_LEDGER_ROLE: "administrator" },
    stdio: "pipe",
  });
  let output = "";
  child.stdout?.on("data", (chunk) => { output += String(chunk); });
  child.stderr?.on("data", (chunk) => { output += String(chunk); });
  const base = `http://127.0.0.1:${port}`;
  let last = "not tried";
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (child.exitCode != null) throw new Error(`Synthetic server exited with ${child.exitCode}\n${output}`);
    try {
      const response = await fetch(`${base}/api/availability-blocks`);
      last = `HTTP ${response.status}`;
      if (response.ok) return { child, base, output: () => output };
    } catch (error) { last = String(error); }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Synthetic server did not become ready (${last})\n${output}`);
}

async function stopServer(child: ChildProcess) {
  if (child.exitCode == null && child.signalCode == null) child.kill("SIGTERM");
  if (child.exitCode == null && child.signalCode == null)
    await Promise.race([once(child, "exit"), new Promise((resolve) => setTimeout(resolve, 5000))]);
}

test("vehicle switch reprices contract, releases old availability, validates conflicts, supports another switch, and persists after restart", async (t) => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "rental-ledger-switch-test-"));
  const port = await freePort();
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  let server = await startServer(root, port, dataDir);
  t.after(async () => {
    await stopServer(server.child);
    await rm(dataDir, { recursive: true, force: true });
  });
  const base = server.base;
  const request = async (url: string, init?: RequestInit) => {
    const response = await fetch(`${base}${url}`, init);
    return { status: response.status, value: await response.json() as any };
  };
  const send = (url: string, method: string, body: unknown) => request(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  const carsResult = await Promise.all(["A", "B", "C", "D"].map((name) => send("/api/cars", "POST", {
    name: `Synthetic vehicle ${name}`, make_model: "Test vehicle", odometer_km: 0,
  })));
  assert.ok(carsResult.every((result) => result.status === 200), JSON.stringify(carsResult.map((result) => result.value)));
  const [vehicleA, vehicleB, vehicleC, vehicleD] = carsResult.map((result) => Number(result.value.identification));
  const createRental = async (vehicleId: number, renter: string, start: string, end: string, dailyRateCents: number, totalCents: number) => {
    const result = await send("/api/rentals", "POST", {
      rental_type: "short_term", vehicle_identification: vehicleId,
      vehicle_assignments_json: JSON.stringify([{ vehicle_identification: vehicleId, start_date: start, end_date: end }]),
      renter, booking_source: "Direct", start_date: start, end_date: end,
      start_km: 0, end_km: 0, daily_rate: dailyRateCents / 100,
      direct_total_income: totalCents / 100, contract_amount_cents: totalCents,
      entity_identification: 1, accounting_review_status: "confirmed",
    });
    assert.equal(result.status, 200, JSON.stringify(result.value));
    return Number(result.value.identification);
  };

  // Synthetic baseline: Vehicle A, 10 days, $60/day = $600.
  const rentalId = await createRental(vehicleA, "Synthetic switch renter", "2026-12-01", "2026-12-11", 6_000, 60_000);
  const payment = await send(`/api/rentals/${rentalId}/payments`, "POST", {
    payment_type: "rental_receipt", amount_cents: 10_000, transaction_date: "2026-12-04",
    payment_method: "cash", idempotency_key: "synthetic-switch-payment-1", status: "posted", entity_identification: 1,
  });
  assert.equal(payment.status, 200, JSON.stringify(payment.value));
  const paymentId = Number(payment.value.payment.identification);
  const historyBeforeSwitch = (await request("/api/backup")).value;
  const originalJournalEntries = historyBeforeSwitch.tables.journal_entries.filter((entry: any) => entry.source_identification === rentalId);
  const originalJournalLines = historyBeforeSwitch.tables.journal_lines.filter((line: any) => originalJournalEntries.some((entry: any) => entry.identification === line.journal_entry_identification));

  // Other synthetic constraints: C has a booking conflict; D has active maintenance on Dec 6–7.
  await createRental(vehicleC, "Synthetic other renter", "2026-12-06", "2026-12-08", 5_000, 10_000);
  const block = await send("/api/availability-blocks", "POST", {
    vehicle_identification: vehicleD, block_type: "maintenance", start_date: "2026-12-06", end_date: "2026-12-08", title: "Synthetic service",
  });
  assert.equal(block.status, 201, JSON.stringify(block.value));

  const switchBase = {
    switch_date: "2026-12-05", reason: "Synthetic agreed vehicle change",
    expected_contract_version: 1,
  };
  const conflictWithRental = await send(`/api/rentals/${rentalId}/switch/preview`, "POST", {
    ...switchBase, replacement_vehicle_identification: vehicleC,
    pricing: { mode: "daily", rate_cents: 8_000 },
  });
  assert.equal(conflictWithRental.status, 200, JSON.stringify(conflictWithRental.value));
  assert.equal(conflictWithRental.value.availability.available, false, "replacement booking conflict is reported before confirmation");
  assert.ok(conflictWithRental.value.availability.conflicts.length > 0);
  const rejectedRentalConflict = await send(`/api/rentals/${rentalId}/switch/confirm`, "POST", {
    ...switchBase, replacement_vehicle_identification: vehicleC, pricing: { mode: "daily", rate_cents: 8_000 },
    preview_hash: conflictWithRental.value.preview_hash, confirm_contract_change: true,
  });
  assert.equal(rejectedRentalConflict.status, 409, "the server rejects a confirmed switch into another booking");

  const conflictWithMaintenance = await send(`/api/rentals/${rentalId}/switch/preview`, "POST", {
    ...switchBase, replacement_vehicle_identification: vehicleD,
    pricing: { mode: "daily", rate_cents: 8_000 },
  });
  assert.equal(conflictWithMaintenance.status, 200, JSON.stringify(conflictWithMaintenance.value));
  assert.equal(conflictWithMaintenance.value.availability.available, false, "maintenance conflict is reported before confirmation");
  assert.ok(conflictWithMaintenance.value.availability.conflicts.length > 0);
  const rejectedMaintenanceConflict = await send(`/api/rentals/${rentalId}/switch/confirm`, "POST", {
    ...switchBase, replacement_vehicle_identification: vehicleD, pricing: { mode: "daily", rate_cents: 8_000 },
    preview_hash: conflictWithMaintenance.value.preview_hash, confirm_contract_change: true,
  });
  assert.equal(rejectedMaintenanceConflict.status, 409, "the server rejects a confirmed switch into active maintenance");

  // Day four ends on Dec 5. A earns 4 × $60, B earns 6 × $80, total $720.
  const preview = await send(`/api/rentals/${rentalId}/switch/preview`, "POST", {
    ...switchBase, replacement_vehicle_identification: vehicleB,
    pricing: { mode: "daily", rate_cents: 8_000 },
  });
  assert.equal(preview.status, 200, JSON.stringify(preview.value));
  assert.equal(preview.value.availability.available, true);
  assert.deepEqual(preview.value.availability.conflicts, []);
  assert.equal(preview.value.previous_contract_total_cents, 60_000);
  assert.equal(preview.value.revised_contract_total_cents, 72_000);
  assert.equal(preview.value.contract_delta_cents, 12_000);
  // The old vehicle's completed segment is four days at $60/day. The route
  // also needs the old rate for the six-day comparator when calculating delta.
  assert.equal(preview.value.original_segment_subtotal_cents, 24_000);
  assert.equal(preview.value.replacement_segment_subtotal_cents, 48_000);
  assert.equal(preview.value.total_received_cents, 10_000);
  assert.equal(preview.value.previous_balance_cents, 50_000);
  assert.equal(preview.value.updated_balance_cents, 62_000);
  assert.equal(preview.value.requires_confirmation, true);
  const firstConfirmation = await send(`/api/rentals/${rentalId}/switch/confirm`, "POST", {
    ...switchBase, replacement_vehicle_identification: vehicleB,
    pricing: { mode: "daily", rate_cents: 8_000 },
    preview_hash: preview.value.preview_hash, confirm_contract_change: true,
  });
  assert.equal(firstConfirmation.status, 200, JSON.stringify(firstConfirmation.value));

  // Read immediately after confirmation: no reload/restart is needed to observe saved assignments.
  let rentals = (await request("/api/rentals")).value as Rental[];
  let saved = rentals.find((rental) => rental.identification === rentalId)!;
  assert.deepEqual(JSON.parse(saved.vehicle_assignments_json || "[]").map((assignment: any) => [assignment.vehicle_identification, assignment.start_date, assignment.end_date]), [
    [vehicleA, "2026-12-01", "2026-12-05"], [vehicleB, "2026-12-05", "2026-12-11"],
  ]);
  const historyAfterFirstSwitch = (await request("/api/backup")).value;
  const firstPriceTerms = historyAfterFirstSwitch.tables.rental_switch_price_terms.filter((term: any) => term.rental_identification === rentalId);
  assert.equal(firstPriceTerms.length, 1);
  assert.equal(Number(firstPriceTerms[0].original_vehicle_identification), vehicleA);
  assert.equal(Number(firstPriceTerms[0].replacement_vehicle_identification), vehicleB);
  assert.equal(Number(firstPriceTerms[0].original_segment_subtotal_cents), 24_000);
  assert.equal(Number(firstPriceTerms[0].replacement_segment_subtotal_cents), 48_000);
  assert.deepEqual(historyAfterFirstSwitch.tables.journal_entries.filter((entry: any) => originalJournalEntries.some((original: any) => original.identification === entry.identification)), originalJournalEntries);
  assert.deepEqual(historyAfterFirstSwitch.tables.journal_lines.filter((line: any) => originalJournalLines.some((original: any) => original.identification === line.identification)), originalJournalLines);
  let cars = (await request("/api/cars")).value as Car[];
  let blocks = (await request("/api/availability-blocks")).value as FleetAvailabilityBlock[];
  let availability = findVehiclesAvailableDuring({ cars, rentals, blocks, start: "2026-12-05", through: "2026-12-10" });
  assert.ok(availability.availableVehicleIds.includes(vehicleA));
  assert.ok(!availability.availableVehicleIds.includes(vehicleB));
  let calendar = fleetCalendarRows({ cars, rentals, start: "2026-12-01", end: "2026-12-11", today: "2026-12-05" });
  assert.deepEqual(calendar.rows.find((row) => row.car.identification === vehicleA)?.bookings.map((booking) => [booking.assignment.start_date, booking.assignment.end_date]), [["2026-12-01", "2026-12-05"]]);
  assert.deepEqual(calendar.rows.find((row) => row.car.identification === vehicleB)?.bookings.map((booking) => [booking.assignment.start_date, booking.assignment.end_date]), [["2026-12-05", "2026-12-11"]]);

  const blockedBooking = await send("/api/rentals", "POST", {
    rental_type: "short_term", vehicle_identification: vehicleB,
    vehicle_assignments_json: JSON.stringify([{ vehicle_identification: vehicleB, start_date: "2026-12-05", end_date: "2026-12-06" }]),
    renter: "Synthetic conflict attempt", start_date: "2026-12-05", end_date: "2026-12-06", daily_rate: 80,
  });
  assert.equal(blockedBooking.status, 400, "server remains authoritative for the replacement vehicle conflict");

  // Add a second switch. Keep the revised contract total and avoid D's adjacent, expired maintenance block.
  const secondSwitch = { switch_date: "2026-12-08", replacement_vehicle_identification: vehicleD,
    pricing: { mode: "keep_original" as const }, reason: "Synthetic second vehicle switch",
    expected_contract_version: Number((saved as Rental & { contract_version?: number }).contract_version || firstConfirmation.value.contract_version || 1) };
  const secondPreview = await send(`/api/rentals/${rentalId}/switch/preview`, "POST", secondSwitch);
  assert.equal(secondPreview.status, 200, JSON.stringify(secondPreview.value));
  assert.equal(secondPreview.value.availability.available, true);
  assert.deepEqual(secondPreview.value.availability.conflicts, []);
  assert.equal(secondPreview.value.revised_contract_total_cents, 72_000);
  const secondConfirmation = await send(`/api/rentals/${rentalId}/switch/confirm`, "POST", {
    ...secondSwitch, preview_hash: secondPreview.value.preview_hash, confirm_contract_change: true,
  });
  assert.equal(secondConfirmation.status, 200, JSON.stringify(secondConfirmation.value));
  rentals = (await request("/api/rentals")).value as Rental[];
  saved = rentals.find((rental) => rental.identification === rentalId)!;
  assert.deepEqual(JSON.parse(saved.vehicle_assignments_json || "[]").map((assignment: any) => [assignment.vehicle_identification, assignment.start_date, assignment.end_date]), [
    [vehicleA, "2026-12-01", "2026-12-05"], [vehicleB, "2026-12-05", "2026-12-08"], [vehicleD, "2026-12-08", "2026-12-11"],
  ]);
  availability = findVehiclesAvailableDuring({ cars, rentals, blocks, start: "2026-12-08", through: "2026-12-10" });
  assert.ok(availability.availableVehicleIds.includes(vehicleA));
  assert.ok(availability.availableVehicleIds.includes(vehicleB));
  assert.ok(!availability.availableVehicleIds.includes(vehicleD));
  calendar = fleetCalendarRows({ cars, rentals, start: "2026-12-01", end: "2026-12-11", today: "2026-12-08" });
  assert.deepEqual(calendar.rows.find((row) => row.car.identification === vehicleD)?.bookings.map((booking) => [booking.assignment.start_date, booking.assignment.end_date]), [["2026-12-08", "2026-12-11"]]);

  const paymentHistory = await request(`/api/rentals/${rentalId}/payments`);
  assert.equal(paymentHistory.status, 200);
  assert.deepEqual(paymentHistory.value.payments.map((row: any) => Number(row.identification)), [paymentId]);
  assert.equal(Number(paymentHistory.value.summary.total_received_cents), 10_000);
  const historyAfterSecondSwitch = (await request("/api/backup")).value;
  const allPriceTerms = historyAfterSecondSwitch.tables.rental_switch_price_terms.filter((term: any) => term.rental_identification === rentalId);
  assert.equal(allPriceTerms.length, 2);
  assert.deepEqual(allPriceTerms.map((term: any) => [Number(term.original_vehicle_identification), Number(term.replacement_vehicle_identification)]), [
    [vehicleA, vehicleB], [vehicleB, vehicleD],
  ]);

  await stopServer(server.child);
  server = await startServer(root, port, dataDir);
  rentals = (await request("/api/rentals")).value as Rental[];
  saved = rentals.find((rental) => rental.identification === rentalId)!;
  assert.deepEqual(JSON.parse(saved.vehicle_assignments_json || "[]").map((assignment: any) => [assignment.vehicle_identification, assignment.start_date, assignment.end_date]), [
    [vehicleA, "2026-12-01", "2026-12-05"], [vehicleB, "2026-12-05", "2026-12-08"], [vehicleD, "2026-12-08", "2026-12-11"],
  ]);
  const restartedAvailability = findVehiclesAvailableDuring({ cars, rentals, blocks, start: "2026-12-08", through: "2026-12-10" });
  assert.ok(restartedAvailability.availableVehicleIds.includes(vehicleA));
  assert.ok(restartedAvailability.availableVehicleIds.includes(vehicleB));
  assert.ok(!restartedAvailability.availableVehicleIds.includes(vehicleD));
  assert.equal(server.output().includes("sqlite_database_open"), true);

  // Monthly switch pricing must adjust only installments intersecting the
  // replacement assignment segment, preserving later vehicle periods.
  const monthlyRentalResult = await send("/api/rentals", "POST", {
    vehicle_identification: vehicleA,
    vehicle_assignments_json: JSON.stringify([
      { vehicle_identification: vehicleA, start_date: "2026-12-12", end_date: "2027-01-01" },
      { vehicle_identification: vehicleB, start_date: "2027-01-01", end_date: "2027-02-01" },
      { vehicle_identification: vehicleD, start_date: "2027-02-01", end_date: "2027-03-12" },
    ]),
    renter: "Synthetic monthly switch renter", booking_source: "Direct", start_date: "2026-12-12", end_date: "2027-03-12",
    rental_type: "monthly", monthly_rate: 600, billing_frequency: "monthly", contract_amount_cents: 180_000,
    entity_identification: 1, accounting_review_status: "confirmed",
  });
  assert.equal(monthlyRentalResult.status, 200, JSON.stringify(monthlyRentalResult.value));
  const monthlyRentalId = Number(monthlyRentalResult.value.identification);
  const monthlyBefore = (await request(`/api/rentals/${monthlyRentalId}/payments`)).value;
  const monthlySwitch = {
    switch_date: "2026-12-20", replacement_vehicle_identification: vehicleC,
    pricing: { mode: "monthly", rate_cents: 90_000 }, reason: "Synthetic monthly vehicle change",
    expected_contract_version: 1,
  };
  const monthlyPreview = await send(`/api/rentals/${monthlyRentalId}/switch/preview`, "POST", monthlySwitch);
  assert.equal(monthlyPreview.status, 200, JSON.stringify(monthlyPreview.value));
  assert.equal(monthlyPreview.value.replacement_segment_end_date, "2027-01-01");
  assert.equal(monthlyPreview.value.monthly_installment_adjustments.length, 1, "only the installment intersecting Dec 20–Jan 1 is adjusted");
  assert.equal(monthlyPreview.value.unapplied_monthly_credit_cents, 0);
  const monthlyConfirmed = await send(`/api/rentals/${monthlyRentalId}/switch/confirm`, "POST", {
    ...monthlySwitch, preview_hash: monthlyPreview.value.preview_hash, confirm_contract_change: true,
  });
  assert.equal(monthlyConfirmed.status, 200, JSON.stringify(monthlyConfirmed.value));
  assert.equal(Number(monthlyConfirmed.value.rental.contract_amount_cents), Number(monthlyPreview.value.revised_contract_total_cents));
  const monthlyAfter = monthlyConfirmed.value.installments as Array<any>;
  const beforeByPeriod = new Map((monthlyBefore.installments as Array<any>).map((row) => [`${row.service_start}/${row.service_end}`, Number(row.amount_cents)]));
  const changedPeriods = monthlyAfter.filter((row) => Number(row.amount_cents) !== beforeByPeriod.get(`${row.service_start}/${row.service_end}`));
  assert.deepEqual(changedPeriods.map((row) => [row.service_start, row.service_end]), [["2026-12-12", "2027-01-01"]], JSON.stringify({ before: monthlyBefore.installments, after: monthlyAfter }));

  const monthlyRateSwitch = {
    switch_date: "2027-01-15", replacement_vehicle_identification: vehicleC,
    pricing: { mode: "monthly", rate_cents: 90_000 }, reason: "Synthetic monthly rate change",
    expected_contract_version: Number(monthlyConfirmed.value.rental.contract_version),
  };
  const monthlyRatePreview = await send(`/api/rentals/${monthlyRentalId}/switch/preview`, "POST", monthlyRateSwitch);
  assert.equal(monthlyRatePreview.status, 200, JSON.stringify(monthlyRatePreview.value));
  assert.equal(monthlyRatePreview.value.replacement_segment_end_date, "2027-02-01");
  assert.equal(monthlyRatePreview.value.contract_delta_cents, 16_452);
  assert.equal(monthlyRatePreview.value.monthly_installment_adjustments.length, 1);
  const monthlyRateConfirmed = await send(`/api/rentals/${monthlyRentalId}/switch/confirm`, "POST", {
    ...monthlyRateSwitch, preview_hash: monthlyRatePreview.value.preview_hash, confirm_contract_change: true,
  });
  assert.equal(monthlyRateConfirmed.status, 200, JSON.stringify(monthlyRateConfirmed.value));

  const monthlyCreditSwitch = {
    switch_date: "2027-01-20", replacement_vehicle_identification: vehicleA,
    pricing: { mode: "discount_credit", adjustment_cents: -30_000 }, reason: "Synthetic monthly switch credit",
    expected_contract_version: Number(monthlyRateConfirmed.value.rental.contract_version),
  };
  const monthlyCreditPreview = await send(`/api/rentals/${monthlyRentalId}/switch/preview`, "POST", monthlyCreditSwitch);
  assert.equal(monthlyCreditPreview.status, 200, JSON.stringify(monthlyCreditPreview.value));
  assert.equal(monthlyCreditPreview.value.replacement_segment_end_date, "2027-02-01");
  assert.equal(monthlyCreditPreview.value.replacement_segment_subtotal_cents, 4_839);
  assert.equal(monthlyCreditPreview.value.monthly_installment_adjustments.length, 1);
  assert.equal(monthlyCreditPreview.value.monthly_installment_adjustments.reduce((sum: number, row: any) => sum + Number(row.amount_cents), 0), -30_000);
  assert.equal(monthlyCreditPreview.value.unapplied_monthly_credit_cents, 0, "credit capacity includes the earlier $900/month term in this billing period");
  const monthlyCreditConfirmed = await send(`/api/rentals/${monthlyRentalId}/switch/confirm`, "POST", {
    ...monthlyCreditSwitch, preview_hash: monthlyCreditPreview.value.preview_hash, confirm_contract_change: true,
  });
  assert.equal(monthlyCreditConfirmed.status, 200, JSON.stringify(monthlyCreditConfirmed.value));
  const monthlyAfterCredit = monthlyCreditConfirmed.value.installments as Array<any>;
  const afterRateSwitch = monthlyRateConfirmed.value.installments as Array<any>;
  const afterRateByPeriod = new Map(afterRateSwitch.map((row: any) => [`${row.service_start}/${row.service_end}`, Number(row.amount_cents)]));
  const creditChangedPeriods = monthlyAfterCredit.filter((row: any) => Number(row.amount_cents) !== afterRateByPeriod.get(`${row.service_start}/${row.service_end}`));
  assert.deepEqual(creditChangedPeriods.map((row) => [row.service_start, row.service_end]), [
    ["2027-01-01", "2027-02-01"],
  ]);
  const monthlyBackup = (await request("/api/backup")).value;
  const monthlyAdjustments = monthlyBackup.tables.rental_contract_terms.filter((term: any) => term.rental_identification === monthlyRentalId && term.adjustment_reason.includes("Vehicle switch"));
  assert.deepEqual(monthlyAdjustments.map((term: any) => term.service_end_date), ["2027-01-01", "2027-02-01", "2027-02-01"], "posted revenue adjustments end with each vehicle segment");
});
