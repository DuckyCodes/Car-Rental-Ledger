import test from "node:test";
import assert from "node:assert/strict";
import { applyRemoteDirtyMessage } from "../src/hooks/useUnsavedTabChanges";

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
  assert.equal(applyRemoteDirtyMessage(remote, "this-tab", { type: "dirty", source: "this-tab:form-1" }), false);
  assert.equal(applyRemoteDirtyMessage(remote, "this-tab", { type: "query", source: "other-tab" }), false);
  assert.equal(remote.size, 0);
});
