import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const source = (relativePath: string) => readFile(fileURLToPath(new URL(relativePath, import.meta.url)), "utf8");

test("calendar reschedule flow makes selection, target vehicle and shifted timeline explicit", async () => {
  const page = await source("../src/components/pages/CalendarPage.tsx");
  assert.match(page, /Reschedule booking/);
  assert.match(page, /Choose the rental booking you want to move/);
  assert.match(page, /Choose the new start date on the rental’s first vehicle row/);
  assert.match(page, /shiftRentalSchedule\(rescheduleRental, startDate/);
  assert.match(page, /onChooseDate=\{chooseCalendarDate\}/);
  assert.match(page, /all vehicle-switch dates move together/i);
});

test("rental edit shows the full move preview and keeps API validation errors with the draft", async () => {
  const form = await source("../src/components/forms/RentalForm.tsx");
  const app = await source("../src/App.tsx");
  assert.match(form, /Reschedule preview/);
  assert.match(form, /previous_assignments\.map/);
  assert.match(form, /next_assignments\[index\]/);
  assert.match(form, /Your rental draft is still open/);
  assert.match(app, /saveError=\{error\}/);
});
