export type ExpenseArchiveFailure = { identification: number; error: string };
export type ExpenseArchiveBatchResult = { archived: number[]; failed: ExpenseArchiveFailure[] };

export async function archiveExpenseBatch(
  identifications: number[],
  archive: (identification: number) => Promise<unknown>,
): Promise<ExpenseArchiveBatchResult> {
  const uniqueIdentifications = [...new Set(identifications)];
  const result: ExpenseArchiveBatchResult = { archived: [], failed: [] };
  for (const identification of uniqueIdentifications) {
    if (!Number.isSafeInteger(identification) || identification <= 0) {
      result.failed.push({ identification, error: "Invalid expense identifier." });
      continue;
    }
    try {
      await archive(identification);
      result.archived.push(identification);
    } catch (error) {
      result.failed.push({
        identification,
        error: error instanceof Error ? error.message : "Archive request failed.",
      });
    }
  }
  return result;
}
