import test from "node:test";
import assert from "node:assert/strict";
import { needsModalUnsavedConfirmation } from "../src/components/Ui";

test("a modal only warns when the user changed a form and its values differ",()=>{
  assert.equal(needsModalUnsavedConfirmation("initial","loaded from async request",false),false,"programmatic hydration is not an edit");
  assert.equal(needsModalUnsavedConfirmation("initial","edited",true),true,"user-edited values are protected");
  assert.equal(needsModalUnsavedConfirmation("same","same",true),false,"restoring the original value needs no warning");
  assert.equal(needsModalUnsavedConfirmation(null,"value",true),false,"a modal without a captured form has no false-positive prompt");
});
