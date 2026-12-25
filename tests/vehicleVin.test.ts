import test from "node:test";
import assert from "node:assert/strict";
import { normalizeVehicleVin } from "../src/vehicleVin";

test("vehicle VIN normalization trims and uppercases a valid 17-character VIN", () => {
  assert.equal(normalizeVehicleVin(" aaaaaaaaaaaaaaaaa "), "AAAAAAAAAAAAAAAAA");
  assert.equal(normalizeVehicleVin(""), null);
  assert.equal(normalizeVehicleVin(null), null);
});

test("vehicle VIN validation rejects invalid length and excluded VIN letters", () => {
  assert.throws(() => normalizeVehicleVin("AAAAAAAAAAAAAAAA"), /exactly 17/);
  assert.throws(() => normalizeVehicleVin("AAAAAAAAAAAAAAAIA"), /valid VIN characters/);
});
