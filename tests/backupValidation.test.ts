import test from "node:test";
import assert from "node:assert/strict";
import { MAX_BACKUP_BYTES, MAX_RECEIPT_BYTES, parseBackupJson, validateBackupReceipts } from "../server/backupValidation";

test("version 2 backup receipt validation accepts bounded valid attachments", () => {
  const source = Buffer.from("synthetic receipt content");
  const result = validateBackupReceipts({ version: 2, receipts: [{ name: "receipt-123.pdf", data: source.toString("base64") }] });
  assert.equal(result.valid, true);
  if (result.valid) assert.deepEqual(result.receipts[0].bytes, source);
});

test("backup receipt validation rejects path traversal, duplicate names and invalid base64", () => {
  for (const receipt of [
    { name: "../outside.pdf", data: "YQ==" },
    { name: "folder\\receipt.pdf", data: "YQ==" },
    { name: "receipt.pdf", data: "YQ==" },
  ]) assert.equal(validateBackupReceipts({ version: 2, receipts: [receipt] }).valid, receipt.name === "receipt.pdf");
  assert.equal(validateBackupReceipts({ version: 2, receipts: [{ name: "one.pdf", data: "not base64!" }] }).valid, false);
  assert.equal(validateBackupReceipts({ version: 2, receipts: [{ name: "same.pdf", data: "YQ==" }, { name: "same.pdf", data: "Yg==" }] }).valid, false);
});

test("backup validator retains legacy compatibility and bounds receipt count and size", () => {
  assert.deepEqual(validateBackupReceipts({ version: 1, receipts: [{ name: "old.pdf", data: "not-used" }] }), { valid: true, receipts: [] });
  assert.equal(validateBackupReceipts({ version: 2, receipts: Array.from({ length: 5001 }, (_, i) => ({ name: `r${i}.pdf`, data: "" })) }).valid, false);
  assert.equal(MAX_RECEIPT_BYTES, 12 * 1024 * 1024);
  assert.equal(MAX_BACKUP_BYTES, 128 * 1024 * 1024);
});

test("backup JSON parser accepts valid JSON and rejects malformed input", () => {
  assert.deepEqual(parseBackupJson(Buffer.from('{"version":2}')), { valid: true, input: { version: 2 } });
  assert.equal(parseBackupJson(Buffer.from("{" )).valid, false);
});

test("backup JSON parser accepts a synthetic payload larger than the former 15 MB limit", () => {
  const payload = `{"padding":"${"a".repeat(16 * 1024 * 1024)}"}`;
  const parsed = parseBackupJson(payload);
  assert.equal(parsed.valid, true);
});
