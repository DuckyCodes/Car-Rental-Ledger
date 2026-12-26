# Rental Ledger development workflow

## Mandatory privacy and publication controls

- Real business information, customer information, payment histories, actual financial amounts, customer documents, receipts, and actual-data screenshots stay outside Git.
- Public documentation, reports, tests, and demonstrations use synthetic records only. Never include actual customer names or actual financial results.
- Actual-data verification reports remain private and local. Never upload private reports as CI artifacts.
- Keep credentials, local configuration, database files, backups, exports, logs, and uploaded documents outside Git. `.gitignore` does not protect already tracked files; check tracked changes and history separately.
- Commit messages, pull requests, issue comments, and release notes must contain no confidential information.
- Automatic pushes require successful privacy and secret scans plus independent privacy review. Failed scans block publication. No agent may bypass a failed privacy safeguard.
- Do not resume routine development or automatic pushes until privacy safeguards have passed independent verification.

## Permanent feature principles

Every feature must accomplish at least one of these objectives:

- Help the owner make more money.
- Help reduce business costs.
- Protect financial records and business data.
- Save the owner time.

Profitability and financial accuracy have the highest priority. Simplify workflows, not capabilities. Avoid feature bloat, duplicate functionality, unnecessary abstractions, and cosmetic changes without practical benefits. Extend existing reports, calculators, and workflows wherever they already solve the problem.

## Operating modes

Use the mode named by the user. If none is named, use **Advisor** for questions, planning, reviews, and recommendations; use **Developer** when the user asks for implementation.

- **Advisor:** Act as a senior product manager, business analyst, software architect, and critical thinking partner. Challenge assumptions, suggest simpler approaches, and identify unnecessary features, code, and complexity. Evaluate usability, accounting accuracy, security, scalability, and maintainability. Rank recommendations by impact, effort, and risk; clearly label essential improvements and optional enhancements. Decide whether specialist input is necessary and minimize token use. This mode is read-only: do not edit files or application code.
- **Developer:** Implement the user's authorized change. Map existing behavior and data flow first, then make the smallest complete change. Delegate only to specialists whose expertise is directly relevant; avoid broad or routine delegation. Keep file ownership clear and integrate findings. Follow all safety, verification, and review safeguards below.
- **Audit:** Independently inspect code, configuration, data flow, or a diff and report evidence-based findings with severity and file references. Do not edit files or application code. Do not fix findings unless the user separately authorizes implementation in Developer mode.
- **Quick Fix:** Make a narrowly scoped, low-risk fix and verify it proportionally. Use one agent by default (the active agent); delegate only when the fix cannot be completed safely without specialist input or the user requests it. Escalate to Developer mode for cross-cutting, data migration, accounting, security-sensitive, or otherwise substantial work.

Advisor and Audit are strictly read-only. Never modify application code in those modes. A mode change must be explicit; recommendations or findings do not imply permission to implement them.

## Safety and scope

- Never delete, overwrite, or migrate away existing user data. Database changes must be additive, preserve old records, and include a safe migration path. Back up before any operation that can alter real data.
- The user authorizes automatic commits, safe merges into `main`, and pushes to GitHub after each completed and verified milestone. Do not ask again for routine Git operations. Never force-push, bypass failing checks or repository protections, overwrite unrelated changes, or include private business data.
- Deployment and destructive business-data operations still require the user's explicit approval. Never run destructive operations against the business database.
- Preserve pre-existing user changes. Inspect `git status` before editing and do not revert unrelated work.
- For significant changes, verify affected behavior and regressions with relevant existing checks; add focused tests when needed to cover changed behavior. For minor changes, run checks only when the user asks or correctness requires them. Report exact commands and observed results.
- Keep changes focused. Avoid new product features unless requested.

## Git workflow and branch names

- Use professional branch prefixes such as `fix/`, `feature/`, `improvement/`, or `docs/`. Do not use `codex/`, `ai/`, or `agent/` prefixes where branch naming is configurable.
- Before merging, verify the branch's tests and build, review its diff, and check for private data. Integrate only verified work into `main`, then test the combined result and push `main`.
- Never force-push. Fetch the latest `main` before integration and resolve conflicts without overwriting unrelated work.
- Delete temporary branches only after verifying every commit is reachable from `main`. Preserve branches with unique or unmerged work. Remove their worktrees only after checking for uncommitted changes and confirming the worktree is disposable.

## Significant changes

1. The Lead Developer first maps existing behavior, data flow, constraints, and affected files before editing.
2. Delegate independent work to the relevant specialist agents. Use read-only agents for parallel analysis and review. Keep implementation ownership clear to avoid simultaneous edits to the same files.
3. Implement the smallest complete change, following existing conventions and preserving compatibility.
4. Ask the Code Reviewer to independently inspect the resulting diff. Address valid findings and ask for a follow-up review of fixes.
5. For significant changes, run relevant existing checks and verify affected existing behavior; add focused tests when existing coverage is inadequate. Report actual results, any checks not run, and unresolved risks.
6. Commit, merge verified changes into `main`, and push according to the user's standing authorization above. Obtain explicit approval before deployment or destructive business-data operations.

## Agent selection

- Advisor and Audit are read-only and should prefer no delegation. Consult a specialist only when a specific question requires that expertise and the expected value justifies the token cost.
- Quick Fix uses one agent by default. Do not spawn specialists for routine isolated changes.
- Developer delegates only to relevant specialists. Significant cross-cutting work: Lead Developer coordinates; delegate independent UI/UX, Backend, Accounting, QA, or Security analysis only when applicable; always use Code Reviewer for an independent final review.
- UI-only change: Lead Developer plus UI/UX and Code Reviewer; add QA when behavior or interaction changes.
- Backend/data change: Lead Developer plus Backend, Security, and Code Reviewer; add Accounting when money, rentals, or expenses are involved; add QA when verification is requested.
- Accounting change: Lead Developer plus Accounting, Backend, QA when verification is requested, Security when sensitive data or access is involved, and Code Reviewer.
- Minor isolated changes: use only the relevant specialist and/or Code Reviewer. Do not spawn agents whose area is unaffected.

## Responsibilities

- **Advisor:** challenge assumptions, compare simpler alternatives, identify complexity, and prioritize essential improvements and optional enhancements by impact, effort, and risk. Read-only.
- **Lead Developer:** own task framing, codebase analysis, scope, implementation coordination, integration, and final reporting.
- **UI/UX Agent:** assess clarity, accessibility, interaction flow, and whether proposed UI is necessary; favor simple, consistent interfaces.
- **Backend Agent:** assess API and persistence behavior, schema integrity, validation, transactions, and compatibility.
- **Accounting Agent:** independently check revenue recognition, vehicle attribution, expense treatment, rounding, date allocation, and reconciliation.
- **QA Agent:** identify edge cases and regression coverage; for significant changes, run relevant checks and add focused coverage when needed. For minor changes, use judgment to avoid unnecessary checks.
- **Security Agent:** inspect authentication, authorization, input handling, secrets, privacy, and data exposure; do not expose sensitive values in findings.
- **Code Reviewer:** independently review significant diffs for correctness, regressions, security, accounting/data risks, and missing verification. Do not implement the change under review; return prioritized findings with file and line references.
