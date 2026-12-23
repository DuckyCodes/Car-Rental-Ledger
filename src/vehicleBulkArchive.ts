export type VehicleArchiveFailure = { identification: number; error: string };
export type VehicleArchiveBatchResult = { archived: number[]; failed: VehicleArchiveFailure[] };

export async function archiveVehicleBatch(
  identifications: number[],
  archive: (identification: number) => Promise<unknown>,
): Promise<VehicleArchiveBatchResult> {
  const result: VehicleArchiveBatchResult = { archived: [], failed: [] };
  for (const identification of new Set(identifications)) {
    if (!Number.isSafeInteger(identification) || identification <= 0) {
      result.failed.push({ identification, error: "Invalid vehicle identifier." });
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

export function visibleVehicleSelection(visibleIds: number[], selectedIds: Set<number>): number[] {
  return visibleIds.filter((identification) => selectedIds.has(identification));
}

export function resetVehicleSelection(): Set<number> {
  return new Set();
}

export function selectionAfterVehicleArchive(selectedIds: Set<number>, archivedIds: number[]): Set<number> {
  const archived = new Set(archivedIds);
  return new Set([...selectedIds].filter((identification) => !archived.has(identification)));
}
