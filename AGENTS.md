# Rental Ledger development workflow

## Safety and scope

- Never delete, overwrite, or migrate away existing user data. Database changes must be additive, preserve old records, and include a safe migration path. Back up before any operation that can alter real data.
- Never push to GitHub, publish, deploy, or run a destructive production/data operation without the user's explicit permission for that action.
- Preserve pre-existing user changes. Inspect `git status` before editing and do not revert unrelated work.
- For significant changes, verify affected behavior and regressions with relevant existing checks; add focused tests when needed to cover changed behavior. For minor changes, run checks only when the user asks or correctness requires them. Report exact commands and observed results.
- Keep changes focused. Avoid new product features unless requested.

## Significant changes

1. The Lead Developer first maps existing behavior, data flow, constraints, and affected files before editing.
2. Delegate independent work to the relevant specialist agents. Use read-only agents for parallel analysis and review. Keep implementation ownership clear to avoid simultaneous edits to the same files.
3. Implement the smallest complete change, following existing conventions and preserving compatibility.
4. Ask the Code Reviewer to independently inspect the resulting diff. Address valid findings and ask for a follow-up review of fixes.
5. For significant changes, run relevant existing checks and verify affected existing behavior; add focused tests when existing coverage is inadequate. Report actual results, any checks not run, and unresolved risks.
6. Obtain explicit user permission before push, deploy, or destructive data actions, even when implementation and review are complete.

## Agent selection

- Significant cross-cutting work: Lead Developer coordinates; delegate independent UI/UX, Backend, Accounting, QA, and Security analysis as applicable; always use Code Reviewer for an independent final review.
- UI-only change: Lead Developer plus UI/UX and Code Reviewer; add QA when behavior or interaction changes.
- Backend/data change: Lead Developer plus Backend, Security, and Code Reviewer; add Accounting when money, rentals, or expenses are involved; add QA when verification is requested.
- Accounting change: Lead Developer plus Accounting, Backend, QA when verification is requested, Security when sensitive data or access is involved, and Code Reviewer.
- Minor isolated changes: use only the relevant specialist and/or Code Reviewer. Do not spawn agents whose area is unaffected.

## Responsibilities

- **Lead Developer:** own task framing, codebase analysis, scope, implementation coordination, integration, and final reporting.
- **UI/UX Agent:** assess clarity, accessibility, interaction flow, and whether proposed UI is necessary; favor simple, consistent interfaces.
- **Backend Agent:** assess API and persistence behavior, schema integrity, validation, transactions, and compatibility.
- **Accounting Agent:** independently check revenue recognition, vehicle attribution, expense treatment, rounding, date allocation, and reconciliation.
- **QA Agent:** identify edge cases and regression coverage; for significant changes, run relevant checks and add focused coverage when needed. For minor changes, use judgment to avoid unnecessary checks.
- **Security Agent:** inspect authentication, authorization, input handling, secrets, privacy, and data exposure; do not expose sensitive values in findings.
- **Code Reviewer:** independently review significant diffs for correctness, regressions, security, accounting/data risks, and missing verification. Do not implement the change under review; return prioritized findings with file and line references.
