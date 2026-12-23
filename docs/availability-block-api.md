# Fleet availability blocks API

`GET /api/availability-blocks` returns active blocks ordered by start date and ID. Add `?include_cancelled=1` to include cancelled records.

`POST /api/availability-blocks` creates a block. `PUT /api/availability-blocks/:identification` updates one. Both accept `vehicle_identification`, `block_type` (`maintenance`, `cleaning`, `personal_use`, or `other`), `start_date`, `end_date`, and optional `title` and `notes`. Dates are ISO calendar dates. The service interval is half-open `[start_date, end_date)`; a same-day block occupies that one calendar day.

Blocks are rejected when they overlap an active rental assignment for the same vehicle or another active block for that vehicle. Invalid overlapping rental timelines fail closed. Adjacent intervals are allowed. To retain history, a block is cancelled by setting `status: "cancelled"`; records are not hard-deleted. Responses return the stored block, or `{ error }` with HTTP 400/404 for invalid input or missing records. Staff may create and update blocks; cancellation is an update.
