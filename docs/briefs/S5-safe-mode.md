# S5 addendum — Safe mode (same session `rosgrader-s5-ai-publish`, branch `s5-ai-publish`)

**User requirement (2026-10-01, PLAN §3 "Safe mode"):** while the app is being tested, nothing may change for real
students — no Moodle grade/feedback, no row in the real Google responses sheets, no email to anyone but the tester.
The user switches to live themselves afterwards. Build this **before** the Moodle-publish slice (3) and wire mail
(slice 1, already pushed) into it. Same rules as `S5-ai-publish-email.md`; TDD; additive migration.

## Design
1. **One guard module** `src/lib/safety/` (allowed path for this addendum):
   `getSafetyMode(db): { mode: 'safe'|'live', forcedByEnv: boolean }` and
   `assertOutboundAllowed(db, { kind: 'moodle_write'|'sheet_write'|'mail', target })` → throws `SafeModeBlocked`
   (typed, user-readable message). Mode resolution: `ROSGRADER_SAFE_MODE` unset or `1` → **safe, forced** (env is
   the default; nothing in the app can override it). `ROSGRADER_SAFE_MODE=0` → mode comes from a settings row whose
   **default is `safe`**; an admin may switch to `live` (see 5).
2. **Moodle — lowest level, defence in depth:** in `src/lib/moodle/client.ts` `callWs`, keep an explicit
   **read-only allowlist** (`core_webservice_get_site_info`, `core_enrol_get_enrolled_users`,
   `core_enrol_get_users_courses`, `core_user_get_users_by_field`, `mod_assign_get_*`, `tool_mobile_*`
   config/launch reads). In safe mode **any other function is refused before the HTTP request** — not just
   `mod_assign_save_grade`. Exception: course ids listed in `ROSGRADER_SAFE_MOODLE_COURSES` (a sandbox course the
   user owns) may receive writes. You may edit `client.ts` for this only. Test with the fake Moodle: in safe mode a
   write never reaches the server (assert request count 0), reads still work.
3. **Google Sheets:** `appendRow` and every write helper in `src/lib/google/sheets.ts` go through the guard; allowed
   only for spreadsheet ids in `ROSGRADER_SAFE_SHEET_IDS` (a copy the user makes). Blocked appends set the grade's
   sheet-sync state to **`skipped_safe_mode`** (new state, shown as "Not sent — safe mode") — not `failed`, no retry
   loop. Reads (weights, form import, images) are unaffected.
4. **Mail:** in safe mode the outbox only sends to addresses in `ROSGRADER_SAFE_MAIL_TO` (comma list, normalised);
   everything else is stored with status **`suppressed`** and shown in `/admin/outbox` with the full rendered message
   (minus invite tokens) so the tester can see what *would* have gone out. Suppressed mail is never sent later.
5. **Test grades:** grades saved while in safe mode get `isTest = true` (additive column). Publish to Moodle and the
   sheet append **exclude test grades** whatever the mode; the review screen and queue mark them "Test grade".
   Settings → **Go live** (admin only, env not forcing safe): shows counts (test grades, suppressed mails), requires
   typing `LIVE`, offers **Discard all test grades** (default ticked; discard = soft delete + audit), audits the switch.
   Switching back to safe is one click, also audited.
6. **Publish dry run:** in safe mode the publish page still shows the full preview, and **Apply** becomes
   **Dry run** — it records per-student "would send grade X, feedback Y" in the publish log (`dryRun = true`), sets
   no `publishedAt`, and makes no Moodle request.
7. **Visible everywhere:** a persistent banner in the app shell — amber **"Safe mode — nothing is sent to Moodle,
   Google Sheets or students"** (with "forced by server config" when env-forced); in live mode a small red
   **"Live"** chip for admins. Admin → Settings shows the mode, the allowlists (counts / masked), and who switched last.

## Tests (first)
Mode resolution matrix (env unset / 1 / 0 × settings safe/live); Moodle write blocked with 0 requests + sandbox course
allowed; every non-allowlisted WS function refused in safe mode; sheet append → `skipped_safe_mode` and no request;
allowlisted sheet id appends; mail suppressed vs allowlisted sent; test grades excluded from publish + append even in
live; Go-live refuses without `LIVE` and when env-forced; dry run makes no request and sets no `publishedAt`.
**e2e:** safe-mode banner visible; grade saved → "Test grade" + "Not sent — safe mode"; publish shows **Dry run**;
admin goes live (env 0) → banner gone, test grades discarded.

## Report
Add a "Safe mode" section to the PR description: env vars, states, screenshots of the banner + Go-live dialog.
