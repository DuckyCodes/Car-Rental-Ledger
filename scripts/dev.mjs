import { spawn, execFileSync } from "node:child_process";
import { createServer } from "node:net";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const rootKey = createHash("sha256").update(root.toLowerCase()).digest("hex").slice(0, 20);
const lockDir = path.join(os.tmpdir(), `car-rental-ledger-dev-${rootKey}`);
const stateFile = path.join(lockDir, "state.json");
const host = "127.0.0.1";
const lifecycleVersion = "2";
const vitePort = Number(process.env.VITE_PORT || 5173);
const apiPort = Number(process.env.PORT || 8787);
const ports = [vitePort, apiPort];
const viteEntry = path.resolve(root, "node_modules/vite/bin/vite.js");
const serverEntry = path.resolve(root, "server/index.ts");
const viteConfig = path.resolve(root, "vite.config.ts");
const children = new Map();
let shuttingDown = false;
let ownsLock = false;
let lockToken = randomUUID();

if (!ports.every((port) => Number.isInteger(port) && port > 0 && port <= 65535) || new Set(ports).size !== ports.length) {
  console.error("[dev] VITE_PORT and PORT must be different valid TCP ports.");
  process.exit(1);
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function readState() {
  try { return JSON.parse(fs.readFileSync(stateFile, "utf8")); }
  catch { return null; }
}

function writeState() {
  if (!ownsLock) return;
  const state = {
    root, rootKey, token: lockToken, lifecycleVersion,
    managerPid: process.pid, ports: { frontend: vitePort, backend: apiPort },
    processes: Object.fromEntries([...children].map(([name, value]) => [name, value.pid])),
    updatedAt: new Date().toISOString(),
  };
  const temporary = `${stateFile}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(state, null, 2), { mode: 0o600 });
  fs.renameSync(temporary, stateFile);
}

function processTable() {
  try {
    if (process.platform === "win32") {
      const command = "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,CommandLine | ConvertTo-Json -Compress";
      const text = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], { encoding: "utf8", timeout: 6000 }).trim();
      const value = text ? JSON.parse(text) : [];
      return (Array.isArray(value) ? value : [value]).map((item) => ({
        pid: Number(item.ProcessId), ppid: Number(item.ParentProcessId), command: String(item.CommandLine || ""),
      }));
    }
    const text = execFileSync("ps", ["-eo", "pid=,ppid=,args="], { encoding: "utf8", timeout: 3000 });
    return text.split(/\r?\n/).map((line) => {
      const match = line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/);
      return match ? { pid: Number(match[1]), ppid: Number(match[2]), command: match[3] } : null;
    }).filter(Boolean);
  } catch { return []; }
}

function nativeModulePaths(pid) {
  if (process.platform !== "win32") {
    try {
      return [execFileSync("readlink", [`/proc/${pid}/cwd`], { encoding: "utf8", timeout: 1000 }).trim()];
    } catch { return []; }
  }
  try {
    const command = `Get-Process -Id ${Number(pid)} -Module | Select-Object -ExpandProperty FileName | ConvertTo-Json -Compress`;
    const text = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], { encoding: "utf8", timeout: 5000 }).trim();
    const value = text ? JSON.parse(text) : [];
    return (Array.isArray(value) ? value : [value]).map(String);
  } catch { return []; }
}

async function verifiedLegacyPair(entries, table) {
  const frontend = entries.find((entry) => entry.name === "frontend");
  const backend = entries.find((entry) => entry.name === "backend");
  if (frontend?.pids?.length !== 1 || backend?.pids?.length !== 1) return null;
  const front = table.find((item) => item.pid === frontend.pids[0]);
  const back = table.find((item) => item.pid === backend.pids[0]);
  if (!front || !back || front.ppid !== back.ppid) return null;
  const manager = table.find((item) => item.pid === front.ppid);
  if (!manager || !/scripts[\\/]dev\.mjs/i.test(manager.command)) return null;
  if (!/node_modules[\\/]vite[\\/]bin[\\/]vite\.js/i.test(front.command)) return null;
  if (!/--import\s+tsx\s+server[\\/]index\.ts/i.test(back.command)) return null;
  const modulePaths = nativeModulePaths(back.pid).map((value) => path.resolve(value).toLowerCase());
  const expectedNative = path.resolve(root, "node_modules/better-sqlite3/build/Release/better_sqlite3.node").toLowerCase();
  const rootVerified = process.platform === "win32"
    ? modulePaths.includes(expectedNative)
    : modulePaths.includes(root.toLowerCase());
  if (!rootVerified) return null;
  // The old API's /api/health route was shadowed by a table route and returned 404
  // before touching SQLite; this distinguishes a responsive server without reading data.
  const [frontResult, backendResult] = await Promise.all([
    request(`http://${host}:${vitePort}/`), request(`http://${host}:${apiPort}/api/health`),
  ]);
  if (frontResult.status !== 200 || backendResult.status !== 404) return null;
  return { managerPid: manager.pid, frontendPid: front.pid, backendPid: back.pid };
}

function listenerPids(port) {
  try {
    if (process.platform === "win32") {
      const text = execFileSync("netstat.exe", ["-ano", "-p", "tcp"], { encoding: "utf8", timeout: 4000 });
      return [...new Set(text.split(/\r?\n/).flatMap((line) => {
        const fields = line.trim().split(/\s+/);
        if (fields[0] !== "TCP" || fields[3] !== "LISTENING" || !fields[1]?.endsWith(`:${port}`)) return [];
        const pid = Number(fields[4]);
        return Number.isSafeInteger(pid) && pid > 0 ? [pid] : [];
      }))];
    }
    const text = execFileSync("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"], { encoding: "utf8", timeout: 3000 });
    return [...new Set(text.split(/\s+/).map(Number).filter((pid) => Number.isSafeInteger(pid) && pid > 0))];
  } catch { return []; }
}

function expectedCommand(name) {
  return name === "frontend"
    ? [viteEntry, viteConfig, `rental-ledger-dev-${lifecycleVersion}`]
    : [serverEntry, `--rental-ledger-dev-version=${lifecycleVersion}`];
}

function isOwnedProcess(pid, name, table = processTable()) {
  const entry = table.find((item) => item.pid === Number(pid));
  if (!entry) return { owned: false, current: false, command: "" };
  const command = entry.command.toLowerCase();
  const paths = name === "frontend" ? [viteEntry, viteConfig] : [serverEntry];
  const owned = paths.every((value) => command.includes(value.toLowerCase())) && command.includes(root.toLowerCase());
  const current = owned && expectedCommand(name).every((value) => command.includes(value.toLowerCase()));
  return { owned, current, command: entry.command };
}

function canBind(port) {
  return new Promise((resolve) => {
    const server = createServer();
    server.once("error", (error) => resolve({ available: false, error }));
    server.listen(port, host, () => server.close(() => resolve({ available: true })));
  });
}

async function request(url, timeoutMs = 2500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { signal: controller.signal, redirect: "manual" });
    const body = await response.text();
    return { ok: response.ok, status: response.status, body };
  } catch { return { ok: false, status: 0, body: "" }; }
  finally { clearTimeout(timer); }
}

async function health(name, port) {
  const result = await request(name === "backend" ? `http://${host}:${port}/api/health` : `http://${host}:${port}/`);
  if (!result.ok) return false;
  return name === "backend" ? result.body.includes('"service":"rental-ledger-api"') : result.status === 200;
}

function processLabel(pid, table = processTable()) {
  return table.find((item) => item.pid === Number(pid))?.command || "process details unavailable";
}

async function describePort(port, name, table) {
  const pids = listenerPids(port);
  if (!pids.length) return { port, name, pids, state: await canBind(port).then((r) => r.available ? "stopped" : "occupied (PID unavailable)") };
  const owners = pids.map((pid) => ({ pid, ...isOwnedProcess(pid, name, table), command: processLabel(pid, table) }));
  const allOwned = owners.every((owner) => owner.owned);
  const allCurrent = owners.every((owner) => owner.current);
  const ready = allOwned && allCurrent && await health(name, port);
  return { port, name, pids, owners, state: ready ? "healthy current project" : allOwned ? (allCurrent ? "project health check failed" : "stale project instance") : "unrelated or unverified process" };
}

function printStatus(entries) {
  console.log("Car Rental Ledger development servers");
  for (const entry of entries) {
    console.log(`  ${entry.name}: ${entry.state} — ${host}:${entry.port}${entry.pids?.length ? ` — PID${entry.pids.length > 1 ? "s" : ""} ${entry.pids.join(", ")}` : ""}`);
    if (entry.owners && entry.state !== "healthy current project") {
      for (const owner of entry.owners) console.log(`    PID ${owner.pid}: ${owner.command}`);
    }
  }
}

function pidAlive(pid) {
  if (!Number.isSafeInteger(Number(pid)) || Number(pid) <= 0) return false;
  try { process.kill(Number(pid), 0); return true; }
  catch (error) { return error?.code === "EPERM"; }
}

async function acquireLock() {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      fs.mkdirSync(lockDir);
      ownsLock = true;
      writeState();
      return "acquired";
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
    }
    const state = readState();
    if (state?.root === root && pidAlive(state.managerPid)) return { existing: state };
    if (!state) { await delay(100); continue; }
    const stalePath = `${lockDir}.stale-${process.pid}`;
    try {
      fs.renameSync(lockDir, stalePath);
      fs.rmSync(stalePath, { recursive: true, force: true });
    } catch { await delay(100); }
  }
  return null;
}

function spawnService(name, args) {
  const child = spawn(process.execPath, args, {
    cwd: root, env: process.env, stdio: "inherit", windowsHide: true,
  });
  const record = { pid: child.pid, child, name };
  children.set(name, record);
  writeState();
  child.once("error", (error) => {
    console.error(`[dev] ${name} could not start: ${error.message}`);
    void stopOwnedServices(1);
  });
  child.once("exit", (code, signal) => {
    children.delete(name);
    writeState();
    if (!shuttingDown) {
      console.error(`[dev] ${name} exited (${signal || code}); stopping the other server.`);
      void stopOwnedServices(code && code !== 0 ? code : 1);
    }
  });
  return child;
}

function signalPid(pid, force = false) {
  if (!pidAlive(pid)) return;
  if (process.platform === "win32") {
    try {
      const args = ["/PID", String(pid), "/T"];
      if (force) args.push("/F");
      execFileSync("taskkill.exe", args, { stdio: "ignore", timeout: 5000 });
    } catch { /* It may have exited while being stopped. */ }
  } else {
    try { process.kill(Number(pid), force ? "SIGKILL" : "SIGTERM"); } catch { /* It may have exited. */ }
  }
}

async function stopOwnedServices(exitCode = 0, extraState = readState()) {
  if (shuttingDown) return;
  shuttingDown = true;
  process.exitCode = exitCode;
  let table = processTable();
  const records = new Map(Object.entries(extraState?.processes || {}).map(([name, pid]) => [name, Number(pid)]));
  for (const [name, record] of children) records.set(name, record.pid);
  for (const [name, pid] of records) {
    if (!pid) continue;
    const owner = isOwnedProcess(pid, name, table);
    if (!owner.owned) continue;
    const child = children.get(name)?.child;
    if (child && child.pid === pid && child.exitCode === null && child.signalCode === null) {
      try { child.kill("SIGTERM"); } catch { signalPid(pid); }
    } else signalPid(pid, process.platform === "win32");
  }
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline && [...records.values()].some(pidAlive)) await delay(100);
  const freshTable = processTable();
  for (const [name, pid] of records) {
    if (!pidAlive(pid)) continue;
    if (isOwnedProcess(pid, name, freshTable).owned) signalPid(pid, true);
  }
  releaseLock();
}

function releaseLock() {
  if (!ownsLock) return;
  const state = readState();
  if (state?.token === lockToken) {
    try { fs.rmSync(lockDir, { recursive: true, force: true }); } catch { /* Best effort cleanup. */ }
  }
  ownsLock = false;
}

function onSignal(signal) {
  const code = signal === "SIGINT" ? 130 : signal === "SIGHUP" ? 129 : 143;
  void stopOwnedServices(code);
}
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.once(signal, () => onSignal(signal));
process.once("exit", () => {
  for (const record of children.values()) {
    if (record.child.exitCode === null && record.child.signalCode === null) {
      try { record.child.kill("SIGTERM"); } catch { /* Best effort fallback. */ }
    }
  }
});

async function waitReady() {
  const deadline = Date.now() + 25_000;
  while (Date.now() < deadline) {
    if ([...children.values()].some(({ child }) => child.exitCode !== null || child.signalCode !== null)) return false;
    const [frontendReady, backendReady] = await Promise.all([health("frontend", vitePort), health("backend", apiPort)]);
    if (frontendReady && backendReady) return true;
    await delay(200);
  }
  return false;
}

function startChildren() {
  const server = spawnService("backend", ["--import", "tsx", serverEntry, `--rental-ledger-dev-root=${root}`, `--rental-ledger-dev-version=${lifecycleVersion}`]);
  const vite = spawnService("frontend", [viteEntry, "--host", host, "--port", String(vitePort), "--strictPort", "--config", viteConfig, "--mode", `rental-ledger-dev-${lifecycleVersion}`]);
  return { server, vite };
}

async function startOrReuse(restart = false) {
  // A prior manager may have crashed while its verified children stayed healthy.
  // Reuse them without replacing their state or creating a second pair of servers.
  const orphaned = readState();
  if (!restart && orphaned?.root === root && !pidAlive(orphaned.managerPid)) {
    const table = processTable();
    const expected = [
      { name: "frontend", port: vitePort },
      { name: "backend", port: apiPort },
    ];
    let reusable = true;
    for (const item of expected) {
      const recordedPid = Number(orphaned.processes?.[item.name]);
      const listeners = listenerPids(item.port);
      if (!recordedPid || !listeners.includes(recordedPid) || !isOwnedProcess(recordedPid, item.name, table).current || !await health(item.name, item.port)) reusable = false;
    }
    if (reusable) {
      console.log(`[dev] Reusing healthy Car Rental Ledger servers at http://${host}:${vitePort}/`);
      return;
    }
  }
  const result = await acquireLock();
  if (result === null) {
    console.error("[dev] Another startup or recovery is in progress, but its state could not be verified. Wait a moment and run npm run dev:status.");
    process.exitCode = 1;
    return;
  }
  if (typeof result === "object" && result.existing) {
    const deadline = Date.now() + 25_000;
    while (Date.now() < deadline) {
      const table = processTable();
      const entries = await Promise.all([
        describePort(vitePort, "frontend", table), describePort(apiPort, "backend", table),
      ]);
      if (!restart && entries.every((entry) => entry.state === "healthy current project")) {
        console.log(`[dev] Reusing healthy Car Rental Ledger servers at http://${host}:${vitePort}/`);
        return;
      }
      if (entries.some((entry) => entry.pids?.some((pid) => !isOwnedProcess(pid, entry.name, table).owned))) {
        printStatus(entries);
        console.error("[dev] A required port belongs to an unrelated or unverified process. Nothing was stopped.");
        process.exitCode = 1;
        return;
      }
      if (!pidAlive(result.existing.managerPid)) break;
      await delay(200);
    }
    console.error("[dev] A startup manager did not bring both servers to a healthy state within 25 seconds. No competing restart was started.");
    process.exitCode = 1;
    return;
  }

  try {
    const state = readState();
    const table = processTable();
    let entries = await Promise.all([
      describePort(vitePort, "frontend", table), describePort(apiPort, "backend", table),
    ]);
    const legacy = await verifiedLegacyPair(entries, table);
    if (legacy) {
      console.log(`[dev] Confirmed a legacy Car Rental Ledger process tree (manager PID ${legacy.managerPid}); restarting it with lifecycle supervision.`);
      if (process.platform === "win32") signalPid(legacy.managerPid, true);
      else signalPid(legacy.managerPid);
      const legacyPids = [legacy.frontendPid, legacy.backendPid];
      const legacyDeadline = Date.now() + 7000;
      while (Date.now() < legacyDeadline && legacyPids.some(pidAlive)) await delay(100);
      if (legacyPids.some(pidAlive)) {
        console.error("[dev] The verified legacy process tree did not stop within 7 seconds. No replacement was started.");
        process.exitCode = 1;
        releaseLock();
        return;
      }
      entries = await Promise.all([
        describePort(vitePort, "frontend", processTable()), describePort(apiPort, "backend", processTable()),
      ]);
    }
    const occupied = entries.filter((entry) => entry.pids?.length);
    if (entries.some((entry) => entry.state === "occupied (PID unavailable)")) {
      printStatus(entries);
      console.error("[dev] A required port is occupied, but its PID could not be confirmed. No process was started or stopped.");
      process.exitCode = 1;
      releaseLock();
      return;
    }
    if (occupied.some((entry) => entry.owners?.some((owner) => !owner.owned))) {
      printStatus(entries);
      console.error("[dev] A required port belongs to an unrelated or unverified process. No process was terminated.");
      process.exitCode = 1;
      releaseLock();
      return;
    }
    const running = new Set(occupied.flatMap((entry) => entry.owners || []).filter((owner) => owner.owned).map((owner) => owner.pid));
    if (running.size) {
      console.log("[dev] Recovering a stale or partial Car Rental Ledger startup.");
      for (const entry of entries) {
        for (const owner of entry.owners || []) if (owner.owned) signalPid(owner.pid);
      }
      const until = Date.now() + 6000;
      while (Date.now() < until && [...running].some(pidAlive)) await delay(100);
      for (const pid of running) if (pidAlive(pid)) {
        const processInfo = table.find((item) => item.pid === pid);
        const name = processInfo?.command.toLowerCase().includes(serverEntry.toLowerCase()) ? "backend" : "frontend";
        if (isOwnedProcess(pid, name).owned) signalPid(pid, true);
      }
    }
    if (restart) console.log("[dev] Restarting the verified Car Rental Ledger development servers.");
    startChildren();
    if (!await waitReady()) {
      console.error("[dev] Both servers did not become ready within 25 seconds. Shutting down the project-owned children.");
      await stopOwnedServices(1);
      return;
    }
    console.log(`[dev] Car Rental Ledger is ready at http://${host}:${vitePort}/`);
    console.log("[dev] Press Ctrl+C to stop both servers.");
  } catch (error) {
    console.error(`[dev] Startup failed safely: ${error.message}`);
    await stopOwnedServices(1);
  }
}

async function stopCommand() {
  const state = readState();
  let table = processTable();
  let entries = await Promise.all([describePort(vitePort, "frontend", table), describePort(apiPort, "backend", table)]);
  const legacy = await verifiedLegacyPair(entries, table);
  if (legacy) {
    console.log(`[dev] Stopping the confirmed legacy Car Rental Ledger process tree at manager PID ${legacy.managerPid}.`);
    if (process.platform === "win32") signalPid(legacy.managerPid, true);
    else signalPid(legacy.managerPid);
    const deadline = Date.now() + 7000;
    while (Date.now() < deadline && [legacy.frontendPid, legacy.backendPid].some(pidAlive)) await delay(100);
    entries = await Promise.all([describePort(vitePort, "frontend", processTable()), describePort(apiPort, "backend", processTable())]);
  }
  if (state?.root === root) {
    const activeOwnedChildren = Object.entries(state.processes || {}).filter(([name, pid]) => pidAlive(pid) && isOwnedProcess(pid, name, table).owned);
    if (pidAlive(state.managerPid)) {
      if (!activeOwnedChildren.length) {
        console.error(`[dev] Refusing to signal manager PID ${state.managerPid}; no live project-owned child verifies its ownership.`);
        process.exitCode = 1;
        return;
      }
      console.log(`[dev] Asking project manager PID ${state.managerPid} to stop its verified child processes.`);
      try { process.kill(Number(state.managerPid), "SIGTERM"); }
      catch { /* The manager may have exited between the check and signal. */ }
      const managerDeadline = Date.now() + 8000;
      while (Date.now() < managerDeadline && pidAlive(state.managerPid)) await delay(100);
      if (pidAlive(state.managerPid)) {
        const liveState = readState();
        if (liveState?.token === state.token && activeOwnedChildren.some(([name, pid]) => isOwnedProcess(pid, name).owned)) {
          signalPid(state.managerPid, true);
        }
      }
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline && activeOwnedChildren.some(([, pid]) => pidAlive(pid))) await delay(100);
    }
    table = processTable();
    for (const [name, pid] of Object.entries(state.processes || {})) {
      if (pid && !isOwnedProcess(pid, name, table).owned && pidAlive(pid)) {
        console.error(`[dev] Refusing to stop PID ${pid}; its command line does not prove project ownership.`);
        process.exitCode = 1;
        return;
      }
    }
    for (const [name, pid] of Object.entries(state.processes || {})) if (pid) {
      if (isOwnedProcess(pid, name, table).owned) signalPid(pid);
    }
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline && Object.values(state.processes || {}).some(pidAlive)) await delay(100);
    for (const [name, pid] of Object.entries(state.processes || {})) if (pidAlive(pid) && isOwnedProcess(pid, name).owned) signalPid(pid, true);
  }
  // Recover verified project children if an older/crashed manager left no usable registry.
  let freshTable = processTable();
  let freshEntries = await Promise.all([describePort(vitePort, "frontend", freshTable), describePort(apiPort, "backend", freshTable)]);
  for (const entry of freshEntries) {
    for (const owner of entry.owners || []) if (owner.owned) signalPid(owner.pid, process.platform === "win32");
  }
  const stopDeadline = Date.now() + 5000;
  while (Date.now() < stopDeadline) {
    const liveOwned = freshEntries.flatMap((entry) => entry.owners || []).some((owner) => owner.owned && pidAlive(owner.pid));
    if (!liveOwned) break;
    await delay(100);
    freshTable = processTable();
    freshEntries = await Promise.all([describePort(vitePort, "frontend", freshTable), describePort(apiPort, "backend", freshTable)]);
  }
  const remaining = await Promise.all([describePort(vitePort, "frontend", processTable()), describePort(apiPort, "backend", processTable())]);
  printStatus(remaining);
  if (remaining.some((entry) => entry.state === "unrelated or unverified process")) {
    console.error("[dev] Unrelated listeners were left running.");
    process.exitCode = 1;
  } else if (remaining.some((entry) => entry.pids?.length)) {
    console.error("[dev] A verified project listener remains active after the shutdown timeout.");
    process.exitCode = 1;
  } else console.log("[dev] Project-owned development servers stopped.");
  if (state?.root === root && !pidAlive(state.managerPid)) {
    try { fs.rmSync(lockDir, { recursive: true, force: true }); } catch { /* Best effort. */ }
  }
}

async function statusCommand() {
  const table = processTable();
  const entries = await Promise.all([describePort(vitePort, "frontend", table), describePort(apiPort, "backend", table)]);
  const legacy = await verifiedLegacyPair(entries, table);
  if (legacy) for (const entry of entries) entry.state = "verified legacy project instance";
  printStatus(entries);
  const state = readState();
  if (state?.root === root) console.log(`  manager: PID ${state.managerPid}${pidAlive(state.managerPid) ? " (running)" : " (stale state)"}`);
}

const command = process.argv[2] || "start";
if (command === "status") await statusCommand();
else if (command === "stop") await stopCommand();
else if (command === "restart") {
  await stopCommand();
  if (!process.exitCode) await startOrReuse(true);
} else if (command === "start") await startOrReuse(false);
else {
  console.error(`[dev] Unknown command: ${command}`);
  process.exitCode = 2;
}
