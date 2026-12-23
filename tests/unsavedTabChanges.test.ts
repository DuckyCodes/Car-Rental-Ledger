import test from "node:test";
import assert from "node:assert/strict";
import { applyRemoteDirtyMessage, expireRemoteDirty } from "../src/hooks/useUnsavedTabChanges";

test("remote dirty form messages show a warning until that tab becomes clean", () => {
  const remote = new Set<string>();
  assert.equal(applyRemoteDirtyMessage(remote, "this-tab", { type: "dirty", source: "other-tab:form-1" }), true);
  assert.deepEqual([...remote], ["other-tab:form-1"]);
  assert.equal(applyRemoteDirtyMessage(remote, "this-tab", { type: "dirty", source: "other-tab:form-1" }), false);
  assert.equal(applyRemoteDirtyMessage(remote, "this-tab", { type: "clean", source: "other-tab:form-1" }), true);
  assert.equal(remote.size, 0);
});

test("local and query messages do not create remote dirty warnings", () => {
  const remote = new Set<string>();
  const seenAt = new Map<string, number>();
  assert.equal(applyRemoteDirtyMessage(remote, "this-tab", { type: "dirty", source: "this-tab:form-1" }, 100, seenAt, 100), false);
  assert.equal(applyRemoteDirtyMessage(remote, "this-tab", { type: "query", source: "other-tab" }, 100, seenAt, 100), false);
  assert.equal(remote.size, 0);
});

test("remote dirty leases expire after a crashed tab stops heartbeating", () => {
  const remote = new Set<string>();
  const seenAt = new Map<string, number>();
  assert.equal(applyRemoteDirtyMessage(remote, "this-tab", { type: "dirty", source: "other-tab:form-2", sentAt: 1000 }, 1000, seenAt, 100), true);
  assert.equal(expireRemoteDirty(remote, seenAt, 1100, 100), false);
  assert.equal(expireRemoteDirty(remote, seenAt, 1101, 100), true);
  assert.equal(remote.size, 0);
  assert.equal(applyRemoteDirtyMessage(remote, "this-tab", { type: "dirty", source: "other-tab:form-2", sentAt: 1000 }, 1102, seenAt, 100), false);
  assert.equal(remote.size, 0);
});
