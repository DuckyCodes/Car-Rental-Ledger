import test from "node:test";
import assert from "node:assert/strict";
import { registerBeforeUnloadGuard } from "../src/hooks/useBeforeUnloadGuard";

class FakeBeforeUnloadTarget {
  listeners = new Set<(event: BeforeUnloadEvent) => void>();
  addEventListener(type: string, listener: EventListenerOrEventListenerObject) {
    if (type === "beforeunload" && typeof listener === "function") this.listeners.add(listener as (event: BeforeUnloadEvent) => void);
  }
  removeEventListener(type: string, listener: EventListenerOrEventListenerObject) {
    if (type === "beforeunload" && typeof listener === "function") this.listeners.delete(listener as (event: BeforeUnloadEvent) => void);
  }
  fire(event: BeforeUnloadEvent) { for (const listener of this.listeners) listener(event); }
}

test("beforeunload guard is absent for clean forms and is removed when dirty state clears", () => {
  const cleanTarget = new FakeBeforeUnloadTarget();
  const cleanCleanup = registerBeforeUnloadGuard(cleanTarget as unknown as Window, false);
  assert.equal(cleanTarget.listeners.size, 0);
  cleanCleanup();

  const dirtyTarget = new FakeBeforeUnloadTarget();
  const cleanup = registerBeforeUnloadGuard(dirtyTarget as unknown as Window, true);
  assert.equal(dirtyTarget.listeners.size, 1);
  const event = { prevented: false, returnValue: "", preventDefault() { this.prevented = true; } } as unknown as BeforeUnloadEvent;
  dirtyTarget.fire(event);
  assert.equal((event as any).prevented, true);
  assert.equal(event.returnValue, "");
  cleanup();
  assert.equal(dirtyTarget.listeners.size, 0);
});
