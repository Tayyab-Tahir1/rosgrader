# S9 fixes, round 2 — same cloud session, branch `s9-review-gate` (last round)

Supervisor verification of `2597b6b`: lint ✓ · typecheck ✓ · 88 files / **963 tests** ✓ · build ✓. Re-verification
(Opus): 10 of 11 items closed; 2 MEDIUM and 1 LOW remain, all reproduced. TDD, full DoD, and a "Fix round 2"
section in the PR (item → commit → test). Nothing else changes.

1. **[MEDIUM] Legacy settle approves changes made after the last publish** (`lib/review/legacy.ts`,
   `drizzle/0016…`, `db.ts` open hook). Settle from the evidence, not from the current score:
   - `approvedFinal` = the score of the last `publish_log` row for that task and student with `status='sent'` and
     `dry_run=0`.
   - Set `approvedFeedbackHash` only when the current final equals that score **and**
     `sha256(buildFeedback(current, t))` equals the sent feedback (or its stored hash) for `t` true or false.
     Otherwise leave the hash null, so the grade shows as "changed after approval" and goes to the reviewer.
   - A published grade with no sent `publish_log` row stays `submitted`.
   - Make settle **one-shot**: record completion in a settings row, and include non-current migrated rows, so the
     result never depends on when the app restarts.
   - Tests: the reviewer's repros. (a) Published 8, then −3 added, then upgrade: the grade is changed after
     approval and counted in the reviewer's badge. (b) A published real grade sits behind a test grade at upgrade;
     Go live, then restart: still changed, not silently approved. (c) Unchanged published grade: approved and not
     re-sent. Fix the misleading comment in `legacy.test.ts`.
2. **[MEDIUM] Edit and approve stamps adjustments the reviewer never saw** (`review.ts` editAndApprove). Pass the
   same `expected {final, feedbackHash}` the page computes for Approve. Inside the transaction, compare it with the
   pre-save score (`before`'s comment plus the current adjustments and override). On mismatch, refuse with
   "changed since you opened it — reload; nothing was saved". Test: the reviewer opens v1, another admin adds −5,
   save is refused, and nothing is written.
3. **[LOW] Approve all with duplicate ids double-stamps** (`review.ts` approveAll): dedupe `shown` by `gradeId`
   before processing. Test: `[s, s]` gives `approved: 1` and one audit row.
4. Rename or fix the test titled "...a changed comment as well" so it really changes the comment.

DoD (from `apps/web`, paste in the PR): `npm run lint` (0 warnings) · `npm run typecheck` · `npm test` ·
`npm run build` · `npm run test:e2e`.
