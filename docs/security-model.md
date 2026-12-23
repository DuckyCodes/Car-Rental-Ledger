# Security model

## Supported deployment

Rental Ledger is a single-user local application. The API listens on `127.0.0.1` (`server/index.ts:1130-1131`), and the development client is also configured for `127.0.0.1` (`package.json` `client` script; `scripts/dev.mjs` `host`). The server's browser CORS policy allows the local UI origin `http://127.0.0.1:5173` (`server/index.ts:153`). The database and receipt attachments are stored under the local `data/` directory by default (`server/index.ts:23-26`); pre-restore safety backups are also under that directory (`server/index.ts:1063-1069`).

This design assumes the operating-system user and other processes running under that user's account are trusted. Loopback binding prevents remote machines from connecting directly; it does not isolate the API from local processes, browser extensions, malware, or another local user with access to the same files.

## Authorization limits

Role checks such as staff, manager, and administrator use one server-wide `RENTAL_LEDGER_ROLE` value (`server/index.ts:160-163`). They do not authenticate an individual request or identify separate users. `RENTAL_LEDGER_ACTOR` is likewise a server-wide audit label. The frontend API helper sends JSON requests without an authentication token, cookie, or per-user credential (`src/api.ts:3-12`).

CORS is a browser cross-origin policy, not authentication. A local program can call the loopback HTTP API without going through the browser CORS check. Do not treat CORS, the role environment variable, or the loopback address as a boundary between local users or processes.

## Data and backup handling

The application database, receipt files, and safety backups are local files. The server supports `RENTAL_LEDGER_DATA_DIR` and `RENTAL_LEDGER_DB_PATH` overrides (`server/index.ts:23-26`); these are useful for isolated tests and must point only to an intended local data directory. Backup and restore endpoints expose or replace application records and attachments, and the safety backup is stored under the local data directory (`server/index.ts:1063-1069`), so these are privileged local operations even though the listener is loopback-only.

Protect the operating-system account and project data directory with normal local file-access controls. Avoid syncing or copying the live SQLite database while the server is writing to it unless using a consistent SQLite backup procedure.

## Before any remote or multi-user use

Do not bind the API to `0.0.0.0`, a LAN address, or a public interface as-is. Remote or multi-user exposure requires a separate security design and implementation, including authenticated users, request-scoped authorization, protected credentials, transport encryption, CSRF protections for browser sessions, origin policy, rate and payload limits, and audited account management. CORS configuration alone does not make remote exposure safe.
