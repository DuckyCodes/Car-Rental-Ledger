import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

test("vehicle cost detail table stays inside a horizontally scrollable wrapper", () => {
  const source = readFileSync(new URL("../src/components/reports/VehicleReportTable.tsx", import.meta.url), "utf8");
  assert.match(source, /<div className="table-wrap" role="region" aria-label="Vehicle cost detail table" tabIndex=\{0\}>\s*<table>/);
});
