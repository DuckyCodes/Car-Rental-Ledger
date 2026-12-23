import test from "node:test";
import assert from "node:assert/strict";
import { registerNavigationCloseGuard, requestRegisteredNavigationClose } from "../src/navigationCloseGuard";

test("registered navigation guard blocks route change when a dirty edit is discarded", () => {
  let prompts = 0;
  const remove = registerNavigationCloseGuard(() => { prompts += 1; return false; });
  assert.equal(requestRegisteredNavigationClose(), false);
  assert.equal(prompts, 1);
  remove();
  assert.equal(requestRegisteredNavigationClose(), true);
});

test("record switch does not replace a dirty vehicle note draft until discard is confirmed", () => {
  let currentEdit = "vehicle A";
  let allow = false;
  const remove = registerNavigationCloseGuard(() => allow);
  const editVehicleB = () => {
    if (!requestRegisteredNavigationClose()) return;
    currentEdit = "vehicle B";
  };
  editVehicleB();
  assert.equal(currentEdit, "vehicle A");
  allow = true;
  editVehicleB();
  assert.equal(currentEdit, "vehicle B");
  remove();
});

test("navigation guards allow route changes after confirming discard and unregister on cleanup", () => {
  let allow = false;
  const remove = registerNavigationCloseGuard(() => allow);
  assert.equal(requestRegisteredNavigationClose(), false);
  allow = true;
  assert.equal(requestRegisteredNavigationClose(), true);
  remove();
  assert.equal(requestRegisteredNavigationClose(), true);
});
