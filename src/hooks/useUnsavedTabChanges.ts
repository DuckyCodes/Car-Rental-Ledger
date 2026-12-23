import { useEffect, useRef, useState } from "react";

type Message = { type: "query" | "dirty" | "clean"; source: string };

const tabId = typeof crypto !== "undefined" && "randomUUID" in crypto
  ? crypto.randomUUID()
  : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const localDirty = new Set<string>();
const remoteDirty = new Set<string>();
const listeners = new Set<() => void>();
let channel: BroadcastChannel | null = null;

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
      for (const source of localDirty) channel?.postMessage({ type: "dirty", source } satisfies Message);
      return;
    }
    if (applyRemoteDirtyMessage(remoteDirty, tabId, message)) notify();
  });
  window.addEventListener("pagehide", () => {
    for (const source of localDirty) channel?.postMessage({ type: "clean", source } satisfies Message);
  });
}

/** Applies one same-origin tab message to the current tab's remote dirty set. */
export function applyRemoteDirtyMessage(remote: Set<string>, currentTabId: string, message: Message) {
  if (!["dirty", "clean", "query"].includes(message.type)) return false;
  if (message.type === "query" || message.source.startsWith(`${currentTabId}:`)) return false;
  if (message.type === "dirty") {
    const existed = remote.has(message.source);
    remote.add(message.source);
    return !existed;
  }
  return remote.delete(message.source);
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
    channel?.postMessage({ type: isDirty ? "dirty" : "clean", source } satisfies Message);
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
