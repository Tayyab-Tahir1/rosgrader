# S4 fixes — branch `s4-ui` (the S4 / S4b cloud session)

Supervisor fresh-clone verification of `d8547a2`: lint ✓ · typecheck ✓ · 68 files / **651 tests** ✓ · build ✓ ·
**63 e2e** ✓ (106 opt-in screenshot specs skipped). Independent review (Opus): **APPROVE** — 0 CRITICAL, 0 HIGH,
1 MEDIUM, 3 LOW. Small round: TDD, full DoD, "Fix round 1" section in the PR description (item → commit → test).

1. **(MEDIUM) No duplicate responses-sheet rows on retry** (`src/lib/google/sheets.ts:55`,
   `src/lib/grades/sheet-append.ts:40-44,117-119`, review `actions.ts:86-101`). Ambiguous failures (timeout, network
   error, 5xx, stale "sending") must never blind-retry. Implement **both**: (a) before any re-append, read the
   responses tab and look for an existing row matching (timestamp written for this grade + student code + grader
   code) — if found, record it as `appended` with its row number; (b) classify failures: definite 4xx before send →
   `failed` (retryable); timeout/5xx/network/stale → `unknown` → shown to admins as "may already be in the sheet —
   Check & reconcile" which runs (a) first. Tests with a fake Sheets client: write-then-timeout → retry finds the row,
   no second append; 4xx → plain retry; stale sending → reconcile.
2. **(LOW) Server-side similarity filtering** (`src/app/(app)/_lib/review-view.ts:54-61`): drop peers below the
   task's flag threshold before serialising to the client; test that a 0.6 peer is absent from the payload when the
   threshold is 0.7.
3. **(LOW) Rotation confirmation also gates viewing** for `via === "allocated"`: `?view=1` and the `file`/`original`
   routes require `assertRotationConfirmed` (admins and read-only own-grade viewing unaffected). Test.
4. **(LOW) Resubmit on an older version** (`save.ts:111`): keep the deliberate behaviour, but show a notice
   "graded with sheet v1; task now uses v2 — ask an admin to re-score" and list it as a deviation in the PR report.

DoD (from `apps/web`, `npm ci` in `services/relay` first): `npm run lint` · `npm run typecheck` · `npm test` ·
`npm run build` · `npm run test:e2e`.
