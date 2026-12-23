export const MAX_BACKUP_BYTES = 128 * 1024 * 1024;
export const MAX_RECEIPT_BYTES = 12 * 1024 * 1024;
export const MAX_RECEIPT_COUNT = 5000;
const safeReceiptName = (name: unknown): name is string => typeof name === "string" && name.length <= 120 && /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(name) && !name.includes("..") && !name.includes("/") && !name.includes("\\");

export type ValidatedReceipt = { name: string; bytes: Buffer };
export type BackupValidation = { valid: true; receipts: ValidatedReceipt[] } | { valid: false; error: string };

/** Validate attachment structure and bounds before any database or filesystem mutation. */
export function validateBackupReceipts(input: any): BackupValidation {
  if (input?.version !== 2) return { valid: true, receipts: [] };
  if (input.receipts == null) return { valid: true, receipts: [] };
  if (!Array.isArray(input.receipts) || input.receipts.length > MAX_RECEIPT_COUNT) return { valid: false, error: "Backup receipt list is invalid or exceeds the supported count." };
  const names = new Set<string>();
  const receipts: ValidatedReceipt[] = [];
  let aggregateBytes = 0;
  for (const receipt of input.receipts) {
    if (!receipt || !safeReceiptName(receipt.name) || typeof receipt.data !== "string" || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(receipt.data))
      return { valid: false, error: "Backup contains an invalid receipt attachment." };
    if (names.has(receipt.name)) return { valid: false, error: "Backup contains duplicate receipt filenames." };
    names.add(receipt.name);
    const bytes = Buffer.from(receipt.data, "base64");
    if (bytes.length > MAX_RECEIPT_BYTES) return { valid: false, error: `Receipt ${receipt.name} exceeds the 12 MB per-file limit.` };
    aggregateBytes += bytes.length;
    if (aggregateBytes > MAX_BACKUP_BYTES - 1024 * 1024) return { valid: false, error: "Backup receipt data exceeds the total supported size." };
    receipts.push({ name: receipt.name, bytes });
  }
  return { valid: true, receipts };
}

export function parseBackupJson(body: Buffer | string): { valid: true; input: any } | { valid: false; error: string } {
  const bytes = Buffer.isBuffer(body) ? body.length : Buffer.byteLength(body);
  if (bytes > MAX_BACKUP_BYTES) return { valid: false, error: "Backup exceeds the 128 MB restore limit." };
  try { return { valid: true, input: JSON.parse(body.toString()) }; }
  catch { return { valid: false, error: "Backup is not valid JSON." }; }
}
