import { useEffect, useRef, useState } from "react";

type Message = { type: "query" | "dirty" | "clean"; source: string; sentAt?: number };

const tabId = typeof crypto !== "undefined" && "randomUUID" in crypto
  ? crypto.randomUUID()
  : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const localDirty = new Set<string>();
const remoteDirty = new Set<string>();
const remoteSeenAt = new Map<string, number>();
const listeners = new Set<() => void>();
let channel: BroadcastChannel | null = null;
const remoteLeaseMs = 2 * 60_000;
const heartbeatMs = 30_000;

const notify = () => listeners.forEach((listener) => listener());
const makeToken = () => typeof crypto !== "undefined" && "randomUUID" in crypto
  ? crypto.randomUUID()
  : `${Date.now()}-${Math.random().toString(36).slice(2)}`;

function ensureChannel() {
  if (channel || typeof BroadcastChannel === "undefined") return;
  channel = new BroadcastChannel("rental-ledger-unsaved-forms");
  channel.addEventListener("message", (event: MessageEvent<Message>) => {
    const message = event.data;
    if (!message || typeof message.source !== "string") return;
    if (message.type === "query") {
      if (message.source === tabId) return;
      for (const source of localDirty) channel?.postMessage({ type: "dirty", source, sentAt: Date.now() } satisfies Message);
      return;
    }
    if (applyRemoteDirtyMessage(remoteDirty, tabId, message, Date.now(), remoteSeenAt, remoteLeaseMs)) notify();
  });
  window.addEventListener("pagehide", () => {
    for (const source of localDirty) channel?.postMessage({ type: "clean", source } satisfies Message);
  });
  window.addEventListener("pageshow", () => {
    for (const source of localDirty) channel?.postMessage({ type: "dirty", source, sentAt: Date.now() } satisfies Message);
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    for (const source of localDirty) channel?.postMessage({ type: "dirty", source, sentAt: Date.now() } satisfies Message);
  });
  window.setInterval(() => {
    const now = Date.now();
    for (const source of localDirty) channel?.postMessage({ type: "dirty", source, sentAt: now } satisfies Message);
    if (expireRemoteDirty(remoteDirty, remoteSeenAt, now, remoteLeaseMs)) notify();
  }, heartbeatMs);
}

export function expireRemoteDirty(remote: Set<string>, seenAt: Map<string, number>, now: number, leaseMs: number) {
  let changed = false;
  for (const source of remote) {
    if (now - (seenAt.get(source) ?? 0) <= leaseMs) continue;
    remote.delete(source);
    seenAt.delete(source);
    changed = true;
  }
  return changed;
}

/** Applies one same-origin tab message to the current tab's remote dirty set. */
export function applyRemoteDirtyMessage(
  remote: Set<string>,
  currentTabId: string,
  message: Message,
  now = Date.now(),
  seenAt = remoteSeenAt,
  leaseMs = remoteLeaseMs,
) {
  let changed = expireRemoteDirty(remote, seenAt, now, leaseMs);
  if (!["dirty", "clean", "query"].includes(message.type)) return changed;
  if (message.type === "query" || message.source.startsWith(`${currentTabId}:`)) return changed;
  if (message.type === "dirty") {
    const sentAt = Number.isFinite(message.sentAt) ? Math.min(now, Number(message.sentAt)) : now;
    if (now - sentAt > leaseMs) return changed;
    const existed = remote.has(message.source);
    remote.add(message.source);
    seenAt.set(message.source, sentAt);
    return changed || !existed;
  }
  seenAt.delete(message.source);
  return remote.delete(message.source) || changed;
}

/** Reports unsaved form presence to other same-origin Rental Ledger tabs. */
export function useBroadcastUnsavedForm(isDirty: boolean) {
  const tokenRef = useRef("");
  if (!tokenRef.current) tokenRef.current = makeToken();
  const token = tokenRef.current;
  useEffect(() => {
    ensureChannel();
    const source = `${tabId}:${token}`;
    if (isDirty) localDirty.add(source);
    else localDirty.delete(source);
    channel?.postMessage({ type: isDirty ? "dirty" : "clean", source, ...(isDirty ? { sentAt: Date.now() } : {}) } satisfies Message);
    return () => {
      localDirty.delete(source);
      channel?.postMessage({ type: "clean", source } satisfies Message);
    };
  }, [isDirty, token]);
}

/** Lets the app show a status warning when another browser tab has a dirty form. */
export function useUnsavedChangesInOtherTabs() {
  const [hasRemoteChanges, setHasRemoteChanges] = useState(() => remoteDirty.size > 0);
  useEffect(() => {
    ensureChannel();
    const update = () => setHasRemoteChanges(remoteDirty.size > 0);
    listeners.add(update);
    channel?.postMessage({ type: "query", source: tabId } satisfies Message);
    return () => { listeners.delete(update); };
  }, []);
  return hasRemoteChanges;
}
