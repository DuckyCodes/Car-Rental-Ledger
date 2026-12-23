export type RentalArchiveFailure = { identification: number; error: string };
export type RentalArchiveBatchResult = { archived: number[]; failed: RentalArchiveFailure[] };

export async function archiveRentalBatch(
  identifications: number[],
  archive: (identification: number) => Promise<unknown>,
): Promise<RentalArchiveBatchResult> {
  const result: RentalArchiveBatchResult = { archived: [], failed: [] };
  for (const identification of new Set(identifications)) {
    if (!Number.isSafeInteger(identification) || identification <= 0) {
      result.failed.push({ identification, error: "Invalid rental identifier." });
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

export function visibleRentalSelection(visibleIds: number[], selectedIds: Set<number>): number[] {
  return visibleIds.filter((identification) => selectedIds.has(identification));
}

export function resetRentalSelection(): Set<number> {
  return new Set();
}

export function selectionAfterRentalArchive(selectedIds: Set<number>, archivedIds: number[]): Set<number> {
  const archived = new Set(archivedIds);
  return new Set([...selectedIds].filter((identification) => !archived.has(identification)));
}
