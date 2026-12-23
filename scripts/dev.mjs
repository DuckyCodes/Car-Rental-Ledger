import { spawn, execFileSync } from "node:child_process";
import { createServer } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const host = "127.0.0.1";
const ports = [5173, Number(process.env.PORT || 8787)];
const services = [];
let stopping = false;
let stopPromise;

function canBind(port) {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.once("error", (error) => resolve({ available: false, error }));
    probe.listen(port, host, () => probe.close(() => resolve({ available: true })));
  });
}

function listenerPids(port) {
  if (process.platform === "win32") {
    try {
      const output = execFileSync("netstat.exe", ["-ano", "-p", "tcp"], { encoding: "utf8", timeout: 3000 });
      return [...new Set(output.split(/\r?\n/).flatMap((line) => {
        const fields = line.trim().split(/\s+/);
        if (fields[0] !== "TCP" || fields[3] !== "LISTENING" || !fields[1]?.endsWith(`:${port}`)) return [];
        const pid = Number(fields[4]);
        return Number.isSafeInteger(pid) && pid > 0 ? [pid] : [];
      }))];
    } catch {
      return [];
    }
  }
  try {
    const output = execFileSync("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"], { encoding: "utf8", timeout: 3000 });
    return [...new Set(output.split(/\s+/).map(Number).filter((pid) => Number.isSafeInteger(pid) && pid > 0))];
  } catch {
    return [];
  }
}

function describeProcess(pid) {
  if (process.platform === "win32") {
    try {
      const command = `$p=Get-CimInstance Win32_Process -Filter "ProcessId = ${pid}"; if ($p) { $p | Select-Object ProcessId,Name,ExecutablePath,CommandLine | Format-List | Out-String -Width 400 }`;
      return execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], { encoding: "utf8", timeout: 4000 }).trim();
    } catch {
      try { return execFileSync("tasklist.exe", ["/FI", `PID eq ${pid}`, "/FO", "LIST"], { encoding: "utf8", timeout: 3000 }).trim(); }
      catch { return "Process details unavailable."; }
    }
  }
  try {
    return execFileSync("ps", ["-p", String(pid), "-o", "pid=,comm=,args="], { encoding: "utf8", timeout: 3000 }).trim();
  } catch {
    return "Process details unavailable.";
  }
}

async function checkPorts() {
  const results = await Promise.all(ports.map(async (port) => ({ port, ...await canBind(port) })));
  const conflicts = results.filter((result) => !result.available);
  if (!conflicts.length) return true;

  console.error("[dev] Cannot start because a required development port is already in use:");
  for (const { port, error } of conflicts) {
    console.error(`[dev] ${host}:${port} — ${error?.code || error?.message || "unavailable"}`);
    const pids = listenerPids(port);
    if (!pids.length) console.error("[dev] Could not determine the listener PID. Inspect this port with netstat before stopping any process.");
    for (const pid of pids) console.error(`[dev] Listener PID ${pid}:\n${describeProcess(pid)}`);
  }
  console.error("[dev] Stop only a process you have confirmed is a stale instance of this project, then run npm run dev again. No process was terminated.");
  return false;
}

function forceKillTree(child) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === "win32") {
    try { execFileSync("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", timeout: 5000 }); }
    catch { /* The process may already have exited. */ }
  } else {
    try { child.kill("SIGKILL"); } catch { /* The process may already have exited. */ }
  }
}

function stopChildren(signal = "SIGTERM", exitCode = 0) {
  if (stopPromise) return stopPromise;
  stopping = true;
  process.exitCode = exitCode;
  stopPromise = (async () => {
    const alive = services.filter((child) => child.exitCode === null && child.signalCode === null);
    if (!alive.length) return;
    for (const child of alive) {
      try { child.kill(signal); } catch { /* The process may already have exited. */ }
    }
    let timeout;
    await Promise.race([
      Promise.all(alive.map((child) => new Promise((resolve) => {
        if (child.exitCode !== null || child.signalCode !== null) resolve();
        else child.once("exit", resolve);
      }))),
      new Promise((resolve) => { timeout = setTimeout(resolve, 8000); }),
    ]);
    clearTimeout(timeout);
    for (const child of alive) forceKillTree(child);
  })();
  return stopPromise;
}

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.once(signal, () => {
    const code = signal === "SIGINT" ? 130 : signal === "SIGTERM" ? 143 : 129;
    void stopChildren("SIGTERM", code);
  });
}

// Best-effort fallback for a parent exit path that does not go through a signal handler.
process.once("exit", () => {
  for (const child of services) {
    if (child.exitCode === null && child.signalCode === null) {
      try { child.kill("SIGTERM"); } catch { /* The process may already have exited. */ }
    }
  }
});

if (!await checkPorts()) {
  process.exitCode = 1;
} else {
  const server = spawn(process.execPath, ["--import", "tsx", "server/index.ts"], {
    cwd: root, env: process.env, stdio: "inherit", windowsHide: true,
  });
  services.push(server);
  server.once("error", (error) => {
    console.error(`[dev] Express process failed to start: ${error.message}`);
    void stopChildren("SIGTERM", 1);
  });
  server.once("exit", (code, signal) => {
    if (!stopping) {
      console.error(`[dev] Express exited (${signal || code}); stopping Vite.`);
      void stopChildren("SIGTERM", code && code !== 0 ? code : 1);
    }
  });

  const vite = spawn(process.execPath, ["node_modules/vite/bin/vite.js", "--host", host, "--port", "5173", "--strictPort"], {
    cwd: root, env: process.env, stdio: "inherit", windowsHide: true,
  });
  services.push(vite);
  vite.once("error", (error) => {
    console.error(`[dev] Vite process failed to start: ${error.message}`);
    void stopChildren("SIGTERM", 1);
  });
  vite.once("exit", (code, signal) => {
    if (!stopping) {
      console.error(`[dev] Vite exited (${signal || code}); stopping Express.`);
      void stopChildren("SIGTERM", code && code !== 0 ? code : 1);
    }
  });
}
