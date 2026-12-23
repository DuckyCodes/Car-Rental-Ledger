export type ValuationArchiveFailure = { identification: number; error: string };
export type ValuationArchiveBatchResult = { archived: number[]; failed: ValuationArchiveFailure[] };

export async function archiveValuationBatch(
  identifications: number[],
  archive: (identification: number) => Promise<unknown>,
): Promise<ValuationArchiveBatchResult> {
  const result: ValuationArchiveBatchResult = { archived: [], failed: [] };
  for (const identification of new Set(identifications)) {
    if (!Number.isSafeInteger(identification) || identification <= 0) {
      result.failed.push({ identification, error: "Invalid valuation identifier." });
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

export function visibleValuationSelection(visibleIds: number[], selectedIds: Set<number>): number[] {
  return visibleIds.filter((identification) => selectedIds.has(identification));
}

export function selectionAfterValuationArchive(selectedIds: Set<number>, archivedIds: number[]): Set<number> {
  const archived = new Set(archivedIds);
  return new Set([...selectedIds].filter((identification) => !archived.has(identification)));
}
