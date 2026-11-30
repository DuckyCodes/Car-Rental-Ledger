# Accounting foundation: implementation record and remaining work

## Existing data flow and risk

- SQLite stores operational records in `cars`, `rentals`, `expenses`, and `valuations`. Rentals combine booked amounts, platform amounts, and deposit totals; those fields do not prove when money was received or a deposit was returned.
- The prior dashboard derives revenue and projected cash activity from rental periods, configured expenses, and loan schedules. Those values are estimates and cannot establish cash receipts, incurred expenses, or opening balances.
- Existing expenses have no reliable paid status, vendor, tax classification, or payment trail. Vehicle purchase and original loan fields do not establish the acquisition funding split or current loan balance.
- The accounting migration therefore leaves existing history unposted, adds review flags, and requires new rentals/expenses to be classified before they post into the ledger.

## Implemented in this change

- Added versioned additive SQLite schema for entities, chart of accounts, journal headers and lines, rental payments, expense payments, dated contract adjustments, audit records, and classification flags. It does not rewrite or backfill operational history.
- Added balanced-journal validation, integer-cent helpers, source idempotency keys, reversal entries, and transaction-wrapped create/edit/delete/payment operations.
- Added dated rental receipts, refunds, deposits, deposit refunds/retentions, deferred revenue, service-period revenue recognition, AR, partial receipts, and rental contract adjustments.
- Added expense accrual/AP and multiple payment events, including shareholder-paid amounts posted as shareholder loan or contribution balances. Finance principal, interest, and capital treatments remain separate.
- Added entity fields and classification forms, payment history panels, accounting statements and exports, trial balance/general ledger, AR/AP, balance-sheet check, cash movement, and posted vehicle activity.
- Added a version 2 backup that includes accounting records and receipt files. Restore writes a safety snapshot first; a legacy restore is refused when accounting journals or payment records would be lost.
- Added unit and in-memory SQLite integration tests for migration repeatability, deferred/earned revenue, partial receipts, balanced journals, AP, multiple expense payments, shareholder funding, and pending payment behavior.

## Current assumptions

- Default entities are a corporation and shareholder. The corporation's legal name and shareholder name are placeholders for the user to set.
- Existing vehicle ownership, operating entity, rental contract value, expense entity, historical cash, and past payment/deposit facts are unknown. These records remain unassigned and are not posted automatically.
- Rental recognition is allocated across calendar months by service days, with the final cent residual assigned so cumulative recognized revenue equals the contract amount.
- Actual manual loan payment entries can be represented by the existing finance principal and interest treatments. Estimated amortization rows are not journaled as cash activity.

## Remaining before this can serve as complete corporate books

- Cash/bank setup and statement reconciliation, verified opening balances, and true bank-account-specific balances.
- Full recurring-expense occurrence scheduling and payment allocation across generated periods.
- Tax configuration and treatment postings; tax fields are collected, but GST/HST collection and eligible input tax credits are not yet calculated or filed. Nonstandard tax treatment requires accountant review.
- Vehicle acquisition funding entries, fixed asset basis confirmation, depreciation posting, and consolidated entity reporting with linked inter-entity eliminations.
- Rental payment allocations/refund workflow edge cases, richer customer statements, and full vehicle equity/profitability reports based on verified market and lender balances.
- Integration tests for refunds, deposits, void reversals, contract extensions/early returns, and safe restore round trips.

The Accounting tab represents posted ledger data only. The older overview and profitability pages remain operational estimates and are labeled accordingly. Do not use this release as a substitute for accountant review or a reconciled bank ledger until the remaining workflows are implemented and verified.
