export type ExpenseNoteFailure = { identification: number; error: string };
export type ExpenseNoteBatchResult = { appended: number[]; failed: ExpenseNoteFailure[] };

export function validateExpenseNote(note: string): string {
  const normalized = note.trim();
  if (!normalized || normalized.length > 500) throw new Error("Enter a note between 1 and 500 characters.");
  return normalized;
}

export async function appendExpenseNoteBatch(
  identifications: number[],
  note: string,
  append: (identification: number, note: string) => Promise<unknown>,
): Promise<ExpenseNoteBatchResult> {
  const normalizedNote = validateExpenseNote(note);
  const result: ExpenseNoteBatchResult = { appended: [], failed: [] };
  for (const identification of [...new Set(identifications)]) {
    if (!Number.isSafeInteger(identification) || identification <= 0) {
      result.failed.push({ identification, error: "Invalid expense identifier." });
      continue;
    }
    try {
      await append(identification, normalizedNote);
      result.appended.push(identification);
    } catch (error) {
      result.failed.push({ identification, error: error instanceof Error ? error.message : "Append request failed." });
    }
  }
  return result;
}
