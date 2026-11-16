# ROSGrader — progress log

Read `docs/PLAN.md` first. One entry per session; the supervisor writes, workers report.

## 2026-09-30 — S0 Setup (supervisor)
- **Owner**: supervisor (local Claude Code session, Opus).
- **Scope**: repo bootstrap, `docs/`, `fixtures/forms/`.
- **State**: accepted.
- **Built**: private repo `Tayyab-Tahir1/rosgrader`; `docs/PLAN.md` (approved plan); this log; briefs
  `docs/briefs/S1-foundation.md`, `S3-checker.md`, `S2-integrations.md`; `fixtures/forms/task-{1,2,3.1,3.2}.json`
  = `FB_PUBLIC_LOAD_DATA_` of the real public grading forms (Task 3.2 dropdown student numbers and grader names
  replaced with synthetic values).
- **Evidence**: form parse — task-1: 6 items / 0 grid rows; task-2: 11 items / 29 grid rows; task-3.1: 17 items /
  23 grid rows; task-3.2: 9 items / 11 grid rows. `grep` for real codes/grader names in fixtures → 0 hits.
- **Open / deferred**: Apps Script "Grader" code (owner: Tayyab, needed by S6); GCP service account (owner: Tayyab,
  guided in S6); Moodle `idnumber` availability (S6).
- **Schedule**: on time.
- **Next**: S1 `rosgrader-s1-foundation` (cloud, Opus) ∥ S3 `rosgrader-s3-checker` (cloud, Opus) — disjoint paths.

## 2026-09-30 — S1 Foundation + design (PR #2) — fix round 1
- **Owner**: cloud worker `rosgrader-s1-foundation` (Opus); supervisor local.
- **Scope**: `apps/web/**`, `design-system/**`, `docs/mockups/**`, root `.gitignore`/`README.md`, `.github/workflows/**`.
- **State**: review → fix round 1 (`docs/briefs/S1-fixes.md`).
- **Built**: Next 16.3.7 app, Drizzle schema (11 entities), AES-GCM crypto, invite-only gate, sessions, proxy,
  users/invites admin, audit log, design system (IBM Plex, 3-layer tokens), 10 mockup screens × 4 variants.
- **Evidence (supervisor, clean checkout, Node 24 local)**: lint ✓ · tests 16 files / 90 passed ✓ ·
  **build ✗** Module not found `@/components/data/DataTable` (root `.gitignore` `data/` swallowed
  `src/components/data/` — supervisor's bug) · tsc ✗ `PageProps` before `next typegen`.
  Security review (Opus): 0 CRITICAL/HIGH; MEDIUM: invites survive creator demotion; grader code not unique.
  LOW: bind to moodleUserId; dev-login second kill switch; absolute session cap + CSP.
- **Merge gate**: fresh-clone build + full DoD green; all S1-fixes items tested.
- **Open**: none on design — user **approved the mockups** 2026-09-30 (no changes requested).

## 2026-09-30 — S3 Checker (PR #1) — fix round 1
- **Owner**: cloud worker `rosgrader-s3-checker` (Opus); supervisor local.
- **Scope**: `services/checker/**`, `tasks/**`, `fixtures/submissions/**`, `fixtures/peers/**`.
- **State**: review → fix round 1 (`docs/briefs/S3-fixes.md`).
- **Built**: FastAPI checker, safe unpack, 37 check kinds, specs for tasks 1/2/3.1/3.2 covering every form row,
  bwrap sandbox, winnowing similarity, report schema, synthetic + hostile fixtures, 17 golden files.
- **Evidence (supervisor on newpc, Python 3.12.3, venv via `--without-pip --system-site-packages`)**:
  py_compile ✓ · pytest 209 passed / 1 skipped ✓ · CLI task-2 wrong-rate → 1 Hz fails ✓; task-3.2 wrong-mass →
  "1 mistake" ✓ · `-m ros`: bwrap **blocked by AppArmor userns restriction** (skip reported correctly).
  Code review (Opus): 0 CRITICAL; HIGH: archive name launders package name; unresolvable rclpy → confident "No".
  MEDIUM: reassigned constants, `<frame>`/`<include>`, wheel-axis row, sandbox cgroup. LOW: API root path,
  row_key whitespace, schema_version.
- **Environment facts for S7**: newpc lacks `python3.12-venv` (no ensurepip) → use
  `python3 -m venv --without-pip --system-site-packages` + `python -m pip`, or ask user to `apt install
  python3.12-venv`; bwrap needs an AppArmor profile (`/etc/apparmor.d/bwrap`, userns allow) — sudo, user-approved.

## 2026-09-30 — S3 Checker — ACCEPTED, merged `cd8a695` (PR #1)
- **Evidence (supervisor, newpc Python 3.12.3)**: fix round 1 → py_compile ✓ · pytest **269 passed / 1 skipped**
  (ros: AppArmor) · `param-topic` → 7 rows to human, no confident "No" ✓ · `wheel-axis-on-joint` → coaxial row
  fails ✓. All 9 review items + Q2/Q3 covered by named regression tests (PR #1 "Fix round 1" table).
- **Contract for consumers**: `services/checker/report.schema.json` `schema_version "1"`; match rubric rows on
  `row_key_norm`; `/analyse` 180 s wall-clock, returns schema-valid `status:error` on timeout/crash.
- **Open**: sandbox on newpc needs AppArmor userns allowance for bwrap (S7, sudo, user-approved); Task 3.2
  expected masses unknown (needs_human); similarity threshold calibration on real data (S6).

## 2026-09-30 — S1 Foundation — ACCEPTED, merged `bd25e9a` (PR #2)
- **Evidence (supervisor, fresh clone of `027d280`)**: lint ✓ · `npm run typecheck` ✓ · 18 files / **115 tests** ✓ ·
  build ✓ · **22 e2e** ✓ (incl. nonce CSP + security headers). Worker CI on Node 20.20 green. Spot-checked tests
  for `identity_mismatch`, owner-change invite revocation, `code_locked`, localhost-only dev login.
- **Supervisor fix**: vendored skills' `data/` folders had been excluded by the old `.gitignore` → committed
  `8a6ce78` (cloud sessions now get the ui-ux-pro-max databases).
- **New user decisions (2026-09-30)**: multi-course support (→ S2) and admin governance by vote (→ S6); PLAN §3.
- **Next**: S2 `rosgrader-s2-integrations` (cloud, Sonnet) ∥ S6 `rosgrader-s6-relay` (cloud, Opus); then the
  local live Uni-ID test by the supervisor with the user.

## 2026-09-30 — S2 Integrations — ACCEPTED, merged (PR #3)
- **Evidence (supervisor, fresh checkout `2ceee59`)**: lint ✓ · typecheck ✓ · 29 files / **288 tests** ✓ · build ✓ ·
  e2e 22 ✓. Form parse counts task-2 29 / task-3.1 23 / task-3.2 11 grid rows; xlsx round-trip; sync idempotent;
  two courses side by side. Score semantics confirmed against the real Numeric tab.
- **Review (Sonnet)**: 0 CRITICAL/HIGH; supervisor raised real-title slug matching to HIGH. Fix round 1 added
  `task-slug.ts` (leading "Task N.M"), removed-assignment handling (migration 0004), blank-Done safety (`x`/blank),
  duplicate-header refusal, archive race guards, null-tolerant zod, download integrity, authorised file fetch,
  `eligibility.ts` for Distribute.
- **Migrations on main**: 0000–0004. S6 (`0003_admin_governance`) and S8 must rebase and renumber.
- **Next**: S6 security review → S6 fix round (incl. rebase) → live Uni-ID test; S8 running; then S4.

## 2026-09-30 — S6 Uni-ID relay + governance — ACCEPTED, merged (PR #4)
- **Evidence (supervisor, fresh clone `b68dc88`)**: relay lint/tsc ✓ · 53 tests ✓; web lint ✓ · typecheck ✓ ·
  40 files / **366 tests** ✓ · build ✓ · **31 e2e** ✓ (incl. JS-disabled login never puts the password in the URL;
  un-invited email never reaches the relay; governance bypass scenarios). Migrations 0000→0005 on main.
- **Review (Opus security)**: 0 CRITICAL; 3 HIGH (password-in-URL pre-hydration, open login oracle, governance
  bypass via promotion/reactivation) + 3 MEDIUM + 4 LOW — all fixed test-first.
- **User decision**: any admin may add admins; only admins older than a proposal vote on it; removed admins revert
  to grader. Emailed invites via dedicated no-reply Gmail → S5.
- **Open**: live Uni-ID test on the user's Mac (user chose later/tomorrow) — also confirms real Microsoft selectors,
  WS function availability, `idnumber`, and whether `tool_mobile_get_config` marks the mobile service.

## 2026-09-30 — S8 Native grading sheets — ACCEPTED, merged (PR #5)
- **Evidence (supervisor, fresh clone `13acc80`)**: lint ✓ · typecheck ✓ · 52 files / **537 tests** ✓ · build ✓ ·
  **37 e2e** ✓ (needs `npm ci` in `services/relay` too — e2e starts the synthetic relay). Migrations 0000→0006.
- **Built**: Rubric v2 (sections, grid/choice/text/media items, points per option, required, versions draft →
  published → frozen), media store (magic-byte sniffing, limits, range/ETag, sandboxed serving), Google Form import
  (structure + Numeric weights + Forms-API pictures), shared `GradingSheet` (Needs you / Auto / Edited / All, submit
  gating, view mode, zoom, video), admin builder with live preview, re-score existing grades after points change.
- **Review (Opus)**: 0 CRITICAL; HIGH duplicate-option score inflation, sheets on archived tasks — fixed; imported
  score now equals S2 `scoreFromWeights` (blank = 0, unrounded option points).
- **Next**: S4 (running, slices 1–4 pushed) merges main and builds slice 5 (review + grading sheet + grade save).

## 2026-10-01 — S4 Full UI — ACCEPTED, merged (PR #6)
- **Evidence (supervisor, fresh checkout `ab05c1c`)**: lint ✓ · typecheck ✓ · 70 files / **662 tests** ✓ · build ✓ ·
  **64 e2e** ✓ (106 opt-in screenshot specs skipped). Migrations 0000→0007.
- **Built**: grader queue (rotation highlight + hover card, drops, course switcher), Distribute/Distribute new/drops
  pool/rebalance with rotating +1, admin overview/graders/students timeline/tasks & courses/import-export/similarity/
  audit, point adjustments + overrides + late penalty, review workspace on S8's GradingSheet with analysis-on-open,
  grade save transaction (server validateAnswers, assigned version, markVersionGraded, audit), responses-sheet append
  with reconcile-before-retry, similarity side-by-side.
- **Review (Opus)**: APPROVE — 0 CRITICAL/HIGH; MEDIUM duplicate sheet rows on ambiguous retry — fixed; LOW
  similarity payload, rotation gate on viewing, older-version notice — fixed.
- **Note**: S4 ran out of session mid-slice-5; finished via `docs/briefs/S4b-grading.md` on the same branch.
- **Next**: S5 (AI BYOK + chatgpt-plan slot, Moodle publish, Gmail mailer/emailed invites); then live Uni-ID test and S7.

## 2026-10-01 — S5 AI (BYOK), Moodle publish, email, safe mode — ACCEPTED, merged (PR #7)
- **Evidence (supervisor, fresh checkout `9727c12`)**: lint ✓ (0 warnings) · typecheck ✓ · 82 files / **827 tests** ✓ ·
  build ✓ · **75 e2e** ✓ (108 opt-in screenshot specs skipped). Migrations 0000→0013.
- **Built**: Gmail outbox + emailed bound invites + governance/reminder mails; Publish to Moodle (preview, per-student
  retry, claims, marking workflow untouched); BYOK AI suggestions (redaction, no redirects, rate limit, `chatgpt-plan`
  slot); **safe mode** (new user requirement): read-only Moodle allowlist, sheet/mail gating, test grades, Dry run,
  Go live with typed `LIVE`, banner.
- **Review (Opus)**: round 0 — 3 HIGH (test overrides and queued mail outliving Go live, AI redaction gaps), 3 MEDIUM,
  3 LOW → all fixed in fix round 1, re-verified. Follow-ups N1–N7 (none triggerable before real grading) moved to S9.
- **Next**: S9 (admin review before publish, new user requirement + S5 follow-ups) running; then live Uni-ID test and S7.

## 2026-10-02 — S9 Admin review before publish + S5 follow-ups — ACCEPTED, merged (PR #8)
- **Evidence (supervisor, fresh checkout `794aa55`)**: lint ✓ (0 warnings) · typecheck ✓ · 88 files / **975 tests** ✓ ·
  build ✓ · **83 e2e** ✓ (115 opt-in screenshot specs skipped). Migrations 0000→0016.
- **Built**: reviewer per course (first admin chooses; falls back to the first admin), review states, Approve /
  Return / Edit and approve / Approve all (with holds), `/admin/review`, grader-side chips and notes, publish and
  sheet append gated on approval, reviewer-only publish; S5 follow-ups N1–N8.
- **Review (Opus)**: round 0 — 1 HIGH (unreviewed reason text could reach Moodle), 4 MEDIUM, 5 LOW → fixed; round 1
  re-verification — 2 MEDIUM (legacy settle, edit-and-approve unseen changes), 1 LOW → fixed in round 2. The last
  cloud session for this project.
- **Decision**: in safe mode, review actions on real grades are refused (test grades go through the full flow).
- **Next**: S10 fix round (local), then the live Uni-ID test and S7 deploy (with the `rosgrader` update command).

## 2026-10-02 — S10 Copy review — ACCEPTED, merged (PR #9)
- **Evidence (supervisor, fresh checkout `23dca1a`)**: checker 285 passed / 1 skipped · lint ✓ · typecheck ✓ · 94 files /
  **1031 tests** ✓ · build ✓ · **96 e2e** ✓. Reviewer stress scripts: 40–80 files per student `compare` ≤ 0.14 s (was
  171 s); real copies still found (moved function, insertions, next to starter code).
- **Built**: checker matched `regions` + `peer_versions` (additive, checker 0.2.0), copy groups, pop-up, file notice
  bar, highlighted sections + popover, compare view (2–4 columns), chips in queue / review list / admin similarity.
- **Review (Opus)**: round 0 — 5 MEDIUM (access widening via same-name files, quadratic regions, starter code
  highlighted, wrong peer file, stale peers), 3 LOW → round 1; re-verification found item 3 not closed + multi-file
  cost → round 2 closed both.
- **Note**: first local worker session (Mac worktree, local checker venv with Python 3.14, approved by the user).

## 2026-10-02 — S7 Deploy, updater, runbooks — ACCEPTED, merged (PR #11, supersedes #10)
- **Evidence (supervisor, fresh checkout `13cf9ae`)**: test:release 22/22 · test:deploy 107/107 · checker 282/1 · web
  982 tests ✓ · build ✓ · 86 e2e ✓; reviewer's rt2 data-safety scenarios all safe. newpc rehearsal (local file://
  origin): update, auto-rollback, failed update with grade written during health window kept in `failed-update-*`,
  SIGKILL mid-migration + `rosgrader recover`, sandbox build ok, 500-process bomb capped at 122.
- **Built**: `rosgrader` CLI (--version/--check/--update/--rollback/recover/status/logs/backup), systemd user units +
  target + 03:00 backup timer, install.sh, AppArmor bwrap profile, release script + CHANGELOG, version in footer/About,
  `/healthz`, runbooks (deploy-newpc, updates, google-service-account, go-live). newpc: python3.12-venv + AppArmor
  profile installed by the user; linger on; read-only deploy key.
- **Review (Opus, data safety)**: round 0 — 2 HIGH (auto-recovery and rollback could drop grades), 2 MEDIUM, 6 LOW;
  re-verification — 1 HIGH (lock left after a healthy update) + 5 MEDIUM from shared root causes → round 2 fixed all.
- **Found during merge check**: a clock time bomb in tests (first admin created with the real clock, the second with
  a fixed 2026-10-02T10:00Z) fails 6 publish tests after that hour on every commit since S9 — test-only fix in
  progress (`fix-test-clock`) before tagging v0.9.0.
- **Next**: test-clock fix → `npm run release -- 0.9.0` → deploy on newpc + Funnel :8443 → live Uni-ID login test
  (safe mode) → S11 passkeys ∥ S12 notifications → go-live (v1.0.0).

## 2026-10-02 — S14 Sign in with Microsoft (password first, Microsoft hand-off) — ACCEPTED, merged (PR #17; #16 with it)
- **Evidence (supervisor, fresh checkout `60b2b57`)**: relay lint/tsc + 94 tests · test:deploy 108/108 · web lint 0
  warnings · typecheck · 1203 tests ✓ (also under test:clock) · build ✓ · 108 e2e ✓ (fake Entra + fake SSO/Moodle).
- **Built**: OIDC auth code + PKCE (openid-client 6.8.8), exact iss/tid/aud/nonce, guests refused (`idp`, `#EXT#`,
  `acct`≠0); password-first relay sign-in with automatic hand-off to Microsoft (`login_hint`) on passkey / unknown
  pages; `moodle_connections` (migration 0017, one-way — back up first), Admin → Moodle connection (relay or paste),
  `serviceAccess` (reviewer → any admin) for sync/downloads, publish on the reviewer's own access; graders need no
  Moodle; Sign-in options (password on, guided off by default); Admin → Users "Set UPN" (graders and self only,
  typed twice, other admins mailed).
- **Review (Opus)**: round 0 — 0 CRITICAL/HIGH, 2 MEDIUM + LOWs from each reviewer → round 1 (14 items); re-review —
  iframe rate-limit drain + invite email-collision 500 → round 2; re-review — HIGH from the round-2 design (Set UPN
  let a junior admin take over the senior) → round 3; final re-review clean with mutation checks.
- **Follow-ups (not blocking)**: one admin can hold two governance votes by promoting an account they control or
  inviting themselves (pre-existing; promotions without a vote); an admin can bind a grader row to another admin's
  unstored UPN with no in-app unbind (add "unlink Microsoft"); invite page, dev-login and mail templates still say
  "Uni-ID"; RubricBuilder flake under load.
- **Next**: v0.10.0 → update newpc → user registers the Entra app (MS_* into newpc env) → live sign-in test (safe mode).

## 2026-10-02 — S15 cancelled; S16 Choose a sign-in method — ACCEPTED, merged (PR #18)
- **S15** (manual token sign-in as the hand-off) was cancelled by the user before any PR: the user does not want the
  manual sign-in. TalTech blocks Entra app registration (401) and the user will not ask IT, so Microsoft sign-in stays
  unconfigured; the manual switch stays in code, default off (also off on newpc).
- **Why S16**: the user's Security info shows Password, Microsoft Authenticator (passwordless) and a passkey in
  Authenticator; system-preferred MFA picks the passkey, fallback "Microsoft Authenticator - notification".
- **Evidence (supervisor, fresh checkout `d9a0441`; merge tree identical)**: relay lint/tsc + 119 tests · test:deploy
  109 · web lint/typecheck · 1216 tests ✓ (also under test:clock) · build ✓ · e2e 104 (Microsoft off) + 8 (Microsoft on).
- **Built**: relay clicks "Other ways to sign in" once on the passkey page; proof list → `choose_method` (push, app
  code, SMS, call; masked labels, passkey/FIDO dropped; 0 → self-help, 1 → auto); SMS code and call wait; remembered
  method type per browser (httpOnly cookie); self-help message pointing to Security info; `RELAY_TRACE_PROOFS` for the
  live check; e2e split into a Microsoft-off and a Microsoft-on run.
- **Review (Opus)**: 0 CRITICAL/HIGH/MEDIUM; 3 LOW (prototype-key check in commands.ts, rare chooser stall after
  4 method lists, untested passkey-loop branch) → follow-up PR.
- **Next**: v0.11.0 → newpc → live sign-in with the user (RELAY_TRACE_PROOFS=1 once) → confirm selectors.

## 2026-10-02 — S16 follow-ups — ACCEPTED, merged (PR #19)
- **Live check 1 (v0.11.0, user's account, structure-only trace)**: sign-in succeeded via the guided-step fallback.
  Microsoft showed either a passkey page on login.microsoft.com with only a Back button (no other-way link), or a
  new-UI "Approve sign in" page ("Sign in another way") the relay did not recognise; KMSI and Moodle ✔.
- **Evidence (supervisor, fresh checkout `0212505`; merge tree identical)**: relay lint/tsc + 151 tests · test:deploy
  109 · web lint/typecheck · 1222 tests ✓ (also under test:clock) · build ✓ · e2e 104 + 8.
- **Built**: new-UI "Approve sign in" detection (number only from #idRichContext_DisplaySign or a single visible
  stand-alone digit in the card **and** a "enter the number"-style cue; otherwise push), Back once on a passkey page,
  stalled-chooser fix, Object.hasOwn status check, wait-ports E2E_PORT, approve_shape/after_other_way traces (no text).
- **Review (Opus)**: 3 rounds — wrong-number-by-shape (MEDIUM) narrowed twice with mutation-checked tests; final round
  verified by the supervisor.
- **Next**: v0.11.1 → newpc → live check 2 (confirm Back target, number selector and cue wording) → trace off →
  S17 (grading sheets in one step).

## 2026-10-03 — Live check 2 (v0.11.1) — sign-in confirmed
- Two sign-ins with the user's real account: password → **"Approve sign in"** (new UI) → ROSGrader showed the number
  (`#idRemoteNGC_DisplaySign` / `.displaySign`, cue matched, one candidate) → Authenticator → KMSI → Moodle ✔.
- The passkey page did not appear in these attempts, so the Back path is still unconfirmed on the real tenant.
- `RELAY_TRACE_PROOFS` turned off on newpc. Follow-up (next relay touch): add `#idRemoteNGC_DisplaySign` to
  `MS.numberDisplay` explicitly and mark it ✔.

## 2026-10-03 — S19 codes, history, pending graders — ACCEPTED, merged (PR #20, `a551763`)
- **Evidence (supervisor, fresh checkout `6863d4d`)**: relay lint/tsc + 151 tests · test:deploy 109 · web
  lint/typecheck · 1289 tests ✓ (also under test:clock at 3 dates) · build ✓ · e2e 109 + 8 · CI green (one re-run:
  review.spec.ts:134 drawer Escape flake, which also fails on main).
- **Review (Opus)**: 4 fix rounds. Package-code squatting reclaim, grade count on reclaim with the acting admin
  audited, `grades: null` never deletes history, the dry run names every destructive change (retired workbook rows,
  reclaimed codes, including holders outside the course), and toggling Replace invalidates the dry run (409 on
  mismatch). Mutation-checked.
- **Follow-ups**: dry-run fingerprint (stale dry run when a file is swapped mid-request or the DB changes before
  Apply; a missing `dryRunOverwrite` skips the 409); confirm TalTech Moodle locks the ID-number profile field
  (otherwise a student could take a package-held code).

## 2026-10-03 — S18 files on open — ACCEPTED, merged (PR #21, `d35611f`)
- **Evidence (supervisor, fresh checkout `eae99ab`)**: test:deploy 110 · web lint/typecheck · 1278 tests ✓ (also
  under test:clock at 3 dates) · build ✓ · e2e 108 + 8. CI on the merged head `f997a9b`: 1345 tests, 0 skipped,
  e2e 113 + 8. CI now installs libarchive-tools and bubblewrap and checks that the sandbox starts.
- **Review (Opus)**: 2 fix rounds. Views and markers moved into `.rosgrader/`; checker input dir collisions (HIGH)
  fixed with de-duplicated names and copy only with COPYFILE_EXCL; `safeSegment` can't yield a leading dot (fuzzed);
  marker-write failure backs off; a transient archive failure is never stored as a done analysis.
- **newpc (read-only check)**: bsdtar, bwrap and prlimit are present; `bwrap --unshare-all` works.
- **Follow-ups**: an archive still pending or unavailable when the checker runs should not be stored as done
  (MEDIUM); tests for the EXDEV/EPERM copy path; `safeSegment` idempotence and stripping C1/bidi characters; the
  `.part` download name collision (pre-existing); the flaky e2e tests review.spec.ts:134 and rubric-sheet.spec.ts:54.
- **Next**: S20 (migration 0019), S21 (0020) and S13 (0021) started; S17 after S20.

## 2026-10-03 — S20 notifications — ACCEPTED, merged (PR #22, `7953588`)
- **Evidence (supervisor, fresh checkout `903bed7`)**: test:deploy 110 · web lint/typecheck · 1408 tests ✓ (also
  under test:clock at 3 dates) · build ✓ · e2e 116 + 8 (under the shared e2e lock) · CI green.
- **Built**: `notify()` for assigned, resubmitted, review_waiting (once per task completion, re-armed only by a new
  Moodle version; or once on the grade-by day), grade_due (2 days before and on the day), review_returned; in-app
  `/notifications` with an unread count; per-kind email opt-out; grade-by date (default: the Tallinn day 7 days after
  the due date, end of day); outbox auto-refresh (stops after 60 refreshes). Migration 0019; tables in schema-notify.ts;
  a journal test enforces idx/tag/strictly increasing `when`.
- **Review (Opus)**: 2 fix rounds. Re-fire on every grade save (HIGH), the on-the-day reminder for 00:00 due times,
  re-arming after a date move, SQLite engine errors rolling back with the action, the summary waiting for the re-grade,
  dedupe on `notifications` (safe with outbox pruning). Emails use student codes only; safe mode only through
  `enqueueMail`.
- **Note**: "graded for this version" compares app time with Moodle time; large clock skew could delay one summary.
- **Coordination**: one shared e2e lock (`/tmp/rosgrader-e2e.lock`) for all worktrees; merge order S20 → S21 → S13 to
  keep migration `when` increasing (drizzle skips a migration with an older `when`).

## 2026-10-03 — S21 AI key setup and text size — ACCEPTED, merged (PR #24, `4ee537d`)
- **Evidence (supervisor, fresh checkout `f5e728f`)**: journal idx/`when` monotonic (0018 → 0019 → 0020) · drizzle-kit
  "No schema changes" · test:deploy 110 · web lint/typecheck · 1504 tests ✓ (also under test:clock at 3 dates) ·
  build ✓ · e2e 119 + 8 (shared lock) · CI green.
- **Built**: `detectProvider` (AIza→Gemini, gsk_→Groq, sk-or-→OpenRouter before sk-→OpenAI; a recognised prefix wins
  over a mismatching pick); `<QuickKeySetup>` (get key → paste → test → save only after a passing test) in the grading
  page and Profile; app-wide S/M/L text size and a separate code zoom (90–160 %) per user (migration 0020), mirrored to
  a cookie/localStorage with a nonce'd pre-paint script; zoom-aware line maths in CodeViewer/CopyCodeViewer/CompareView.
- **Review (Opus)**: 0 CRITICAL/HIGH/MEDIUM; LOW polish done (provider mismatch, test gaps, px padding, zoom anchor).
  The e2e AI base-URL override only works with NODE_ENV development/test + ROSGRADER_E2E=1 + a loopback http host.
- **Also fixed**: the long-standing review.spec.ts:134 flake (a hover popover took the Escape; test-only fix).
- **Follow-up**: the top bar overflows at 320 px with Large text (pre-existing shell layout).

## 2026-10-03 — S17 grading sheets in one step — ACCEPTED, merged (PR #25)
- **Evidence (supervisor, fresh checkout `891c806`)**: test:deploy 110 · drizzle-kit "No schema changes" (no migration) ·
  web lint/typecheck · 1570 tests ✓ (also under test:clock at 3 dates) · build ✓ · e2e 122 + 8 (shared lock) · CI green.
- **Built**: Load sheet (form link → parse → publish → assign, one transaction, audited); Update from link with a diff
  and "Use the new version"; Publish → Use now; sheet status per task row ("Sheet vN", "Not loaded", "Link broken",
  "Points missing") and Load all; points quick fill and a total preview.
- **Review (Opus)**: 1 fix round. Redirect SSRF (followed redirects before the host check) → manual redirects with a
  per-hop allowlist check, max 5 hops, final host checked before the status; "Keep my edits" is a no-op; re-loading
  the same form shows the diff instead of switching; e2e seam is an allowlist (development/test + ROSGRADER_E2E=1).
- **Follow-ups**: index audit_log (target, action) for the "Link broken" query (migration); share one e2e-seam helper
  between lib/ai/providers.ts and lib/rubrics/form-source.ts.

## 2026-10-03 — S13 portability and retention — ACCEPTED, merged (PR #23)
- **Evidence (supervisor, fresh checkout `73995cd`)**: journal idx 0..21 with increasing `when` · drizzle-kit "No schema
  changes" · test:deploy 239 · test:release 22 · checker pytest 306 · web lint/typecheck · 1627 tests ✓ (also under
  test:clock at 3 dates) · build ✓ · e2e 126 + 8 (shared lock) · CI green.
- **Built**: retention (daily after 04:00 under the cleanup lock; purge only for a real publish of the current version
  of a non-test grade; archived courses only after N days archived *and* published; safe mode limits purging and
  "Delete files" to allowlisted sandbox courses; mail_outbox prune of sent/suppressed/failed > 90 days; notifications
  never pruned); Admin → Storage with "Courses to review" (in-app only); PWA manifest + static-only service worker;
  logout Clear-Site-Data "cache"; `rosgrader-move` (export/import with an env allowlist, transient rgmove-* rehearsal,
  opt-in Funnel); update guard (a migration that doesn't apply rolls the update back). install.sh and the 7 default
  units byte-identical (frozen-hash test). Migration 0021.
- **Review (Opus)**: 3 fix rounds. Safe mode ignored (HIGH), archived-course early purge (HIGH), stale publish vs
  newer resubmission, proxy static-file bypass tightened, env import moved from a denylist to an allowlist (a crafted
  archive could run code via PYTHONPYCACHEPREFIX), cleanup-lock races (serialised, token-owned, "error" on ENOSPC).
- **newpc on the next update** (see docs/runbooks/updates.md): installs rosgrader-tailscaled.service (not enabled) and
  rosgrader-move, prunes update copies beyond 5, adds the cleanup interlock. The move itself is a manual runbook.
- **Follow-ups**: s21-comfort.spec.ts:68 "database is locked" once in CI (test writes the DB directly while the
  server writes).

## 2026-10-03 — v0.12.1 sign-out hotfix (PR #26) and S23 ops follow-ups (PR #27) — merged
- **v0.12.1 (live on newpc)**: sign-out hung in real Chrome because `/login?signedout=1` sent `Clear-Site-Data:
  "cache"` (also on the RSC fetch). The header is removed; sign-out covers the app, runs the action, then does a full
  page load (an error page after 10 s or on failure). Fresh checkout: 1633 tests ×3 clocks, build, e2e 128 + 8.
- **S23 (PR #27)**: the update CLI pins the system Node for every node/npm/python3 call and checks the Node major
  (`.rg-node`); no analysis is stored while an archive is unopened; a random `.part` temp name (wx); `safeSegment` is
  idempotent and strips C1/bidi characters (legacy cached names are adopted, never served across files); checkerInput
  copy-path tests; relay reads `#idRemoteNGC_DisplaySign` (digits only). Review: MERGE-READY plus one small round.
  Fresh checkout merged with main: relay 154 · deploy 246 · release 22 · 1655 tests ×3 clocks · build · e2e 128 + 8.
- **The v0.13 update on newpc must run with the system PATH once** (docs/runbooks/updates.md), because the old CLI
  does the update.

## 2026-10-03 — S22 web follow-ups — ACCEPTED, merged (PR #28, `8a471c5`)
- **Evidence (supervisor, fresh checkout merged with main)**: journal through 0022 · drizzle-kit "No schema changes" ·
  deploy 246 · web lint/typecheck · 1676 tests ✓ (also under test:clock at 3 dates) · build ✓ · e2e 131 + 8 · CI green.
- **Built**: the Excel dry-run fingerprint (file sha + canonical plan + Replace, re-checked in an IMMEDIATE
  transaction, 409 `stale_dry_run`; late dry-run responses dropped); migration 0022 audit_log (target, action) index;
  a shared `isE2eSeamEnabled`; the top bar fits at 320/375/390 px at S/M/L; the "database is locked" e2e flake fixed at
  the root (busy_timeout first, settled DBs open without a write); rubric-sheet uses its keyboard paths; shared
  POINTS_LIMIT.
- **Review (Opus)**: MERGE-READY; LOW items → S22b. Also noticed: /admin/overview's matrix scrolls sideways at 320 px.
- **Next**: S22b (review lows) in parallel with S25 (demo videos), then v0.13.0.

## 2026-10-03 — S22b review lows — ACCEPTED, merged (PR #29, `fcd2268`)
- **Evidence (supervisor, fresh checkout merged with main)**: deploy 247 · web lint/typecheck · 1688 tests ✓ (also at
  3 clock dates) · build ✓ · e2e 131 + 8 · CI green (attempt 1 hit the auth.spec.ts:123 sign-out flake; sent to S13).
- **Built**: Workbook Apply always shows its results; `canonical()` refuses non-plain values; the user menu's label
  names the role; the publish/sheets/usage fakes also require the e2e seam; dbtool sets busy_timeout first; an
  apply-lock test.
- **Next**: S13 deflakes the failed-sign-out e2e; S25 demo videos; then v0.13.0.

## 2026-10-03 — S13 sign-out e2e deflake (PR #31) and S25 demo videos (PR #30) — ACCEPTED, merged
- **Evidence (supervisor, fresh checkout of main + #31 + #30)**: drizzle-kit "No schema changes" · deploy 247 ·
  release 22 · web lint/typecheck · 1694 tests ✓ (also at 3 clock dates) · build ✓ · e2e 132 + 8 (demo specs skipped
  without `DEMO=1`) · the failed-sign-out e2e passed 20 out of 20 repeat runs · CI green on both.
- **#31**: `getByRole("alert")` also matched Next's empty route announcer (11 of 100 failures reproduced); the alert is
  now found by its text, and only the action POST is routed. The test only; `sign-out.ts` is unchanged.
- **#30**: admin video (4:20, 5.4 MB, 20 chapters) and grader video (4:07, 5.7 MB, 21 chapters) in
  `public/demo/` with VTT chapters and posters; "How to use ROSGrader" on About; `proxy.ts` makes exactly the six
  `/demo/{admin,grader}.{mp4,vtt,jpg}` paths public. Frames checked by the supervisor: only synthetic names, codes and
  emails, safe mode on throughout.
- **Follow-up**: review-gate.spec.ts:300 "database is locked" in the e2e seed helper → S13 (`deflake-seed-lock`).
- **Next**: v0.13.0.

## 2026-10-03 — v0.13.0 released and live on newpc
- Release commit `0bb4f66`, tag `v0.13.0` pushed. newpc updated from v0.12.1 (DB level 22 → 23; pre-update backup
  taken; v0.11.1 pruned). Status: web, relay and checker active and healthy; `/healthz` 200; About shows v0.13.0
  and "How to use ROSGrader"; the six demo files return 200 signed out (range requests 206), and other `/demo/*` paths
  redirect to login. TinyURL 301 → :8443. Safe mode still forced (`ROSGRADER_SAFE_MODE` unset).
- The user was emailed the summary, video links and their remaining steps (test, invite, Moodle ID-number check,
  rotate the Gmail app password, go live when they decide).
- **Open**: S13 `deflake-seed-lock` (test-only); S24 custom domain on hold.

## 2026-10-03 — S13 seed-lock deflake — ACCEPTED, merged (PR #32)
- **Evidence (supervisor, fresh checkout merged with main)**: deploy 247 · lint/typecheck · 1697 tests ✓ (also at a
  clock date) · build ✓ · e2e 132 + 8 · review-gate + s21-comfort `--repeat-each=5 --workers=1` 55/55, no "database
  is locked" · CI green. (Repeats with 4 workers fail review-gate:70 by design: the spec is serial on one shared
  synthetic student.)
- **Cause**: the seed helper's DEFERRED read-then-write transactions lose the WAL snapshot race to the e2e server
  ("database is locked" at once; busy_timeout is not consulted). `e2eDb()` now wraps openDb in
  `immediateTransactions` (BEGIN IMMEDIATE by default). A guard test keeps every e2e DB open on that path. Test-only:
  no release needed.
- **Possible follow-up**: the app's own deferred write transactions would hit the same error if a second process
  wrote to the DB concurrently. Today only the web process writes, so this does not apply.

## 2026-10-04 — Live: Task 3.1 distribution reverted (operator change)
- At the user's request, the 2026-10-03 09:35 UTC Distribute on Task 3.1 (all 51 students to the only admin; no
  drafts or grades) was reverted on newpc. The user ran a checked script after `rosgrader backup`
  (`manual-20261004-000937.sqlite`): 51 allocations and distribution run 1 removed, and audit `allocation.revert` written.
  The Excel history was kept: 46 pending allocations and 59 grading marks.
- An "Undo distribution" button was offered and declined by the user; not planned.

## 2026-10-04 — S26 past grading from the responses sheets — ACCEPTED, merged (PR #33)
- **Evidence (supervisor, fresh checkout merged with main, at 9bf1ac3)**: drizzle-kit "No schema changes" · deploy 247 ·
  lint/typecheck · 1800 tests ✓ (also at 3 clock dates) · build ✓ · e2e 136 + 8 · CI green.
- **Built**: the "Form responses 1" + "Numeric" tabs come in from the linked sheet (service account; nightly sync plus
  Sync now) or an .xlsx upload (Admin → Import/Export). One plan and writer for both: dry run, then a fingerprinted
  apply in an IMMEDIATE transaction, idempotent. The sheet (or the task's uploads) is authoritative for its rows: missing
  rows are removed, and a sync and an upload take over each other's rows. Clear per task, behind a typed title. Mass-removal guard. New
  `sheet_gradings` + `sheet_syncs` (migration 0023). Graders see their allocated students' past gradings and their own,
  never the teachers' comment or peers' emails. Imported gradings count for rotation. Pending graders' rows move on claim.
- **Review (Opus, 3 rounds)**: round 1 FIX-FIRST. Fixed: H1 typed grader code → wrong attribution (now email first;
  a code needs 6 digits, a single owner and no email on the row, else "confirm"); H2 no reconciliation; M1 ExcelJS
  mergeCell blowup (a shared tag-level scanner, also on the workbook import, plus a byte-capped body reader on both
  routes); M2 bad timestamp; M3 seconds rounding and pairing; five test gaps; LOWs. Round 2: upload→sheet takeover
  HIGH, fixed. Round 3: MERGE-READY.
- **Follow-up**: `src/lib/retention/lock.test.ts` "stale lock raced by 3 takers" can time out (5 s) under heavy machine
  load; clean when quiet and on CI.

## 2026-10-04 — v0.14.0 released and live on newpc
- Tag `v0.14.0` pushed. newpc updated from v0.13.0. The first build attempt failed while Turbopack was downloading a Google
  font ("Can't resolve '@vercel/turbopack-next/internal/font/google/font'"); nothing changed, and v0.13 kept serving.
  The retry succeeded: DB level 23 → 24, pre-update backup taken, v0.12.0 pruned.
- Live: all units active and healthy, `/healthz` 200, About shows v0.14.0, the `sheet_gradings`/`sheet_syncs` tables exist
  (empty), and an unauthenticated POST to the upload route redirects to login. Safe mode is still forced.
- The user was emailed the upload steps for the Task 1/2/3.1 sheets.
- **Follow-up**: a font fetch at build time can fail the update; consider self-hosting the fonts (`next/font/local`).

## 2026-10-04 — S26b grade column and grader email links — ACCEPTED, merged (PR #34)
- **Trigger**: the user's first real dry run on v0.14.0 (Task 1) showed 0 grades and 51 unmatched graders. The supervisor
  then parsed all three real sheets locally against a copy of the live DB (real files kept in the session scratchpad only, then deleted) and found more shapes:
  - Task 1's Numeric grade column is "Total" and the .xlsx has empty trailing cells;
  - Task 2's Numeric headers are Estonian, its timestamps are empty in the export, and it has a "Bonus" column;
  - TalTech email aliases differ from account emails.
  The worker built synthetic fixtures for each.
- **Built**:
  - grade-column detection (never Bonus);
  - pairing without timestamps (email + code, then row position when the codes agree);
  - code padding;
  - grader email links (migration 0024: email → user or same-course pending grader, admin-only, audited, in the fingerprint, moved on claim);
  - `users.email_vouched` (0025, strict backfill). An email matches by itself only when vouched (Microsoft, or equal to an admin-typed invite email). Otherwise a sign-in creates an admin **suggestion** (Link/Dismiss).
  - Microsoft `findUser` matches a stored email only when vouched (closes an older UPN-capture). A refused Microsoft sign-in leaves `auth.ms_upn_needed` for the admin.
- **Evidence (supervisor, fresh checkout merged with main, at 870d875)**: deploy 247 · release 22 · lint/typecheck ·
  1850 tests ✓ (also at 3 clock dates) · build ✓ · e2e 136 + 8 · CI green. Real sheets on a DB copy:
  - Task 1: 50 imported, 43 graded. Its Numeric tab itself stops 7 rows early.
  - Task 2: 52, all graded. Task 3.1: 49, all graded.
  - 0 unmatched graders after 9 links; a re-import is all unchanged.
- **Review (Opus)**: 60d686b FIX-FIRST (HIGH: first-sign-in attach trusted the editable Moodle email). Fixed. 255455c and 870d875 MERGE-READY.

## 2026-10-04 — v0.14.1 released and live on newpc
- Tag `v0.14.1` pushed. newpc updated from v0.14.0: DB level 24 → 26, pre-update backup taken, v0.12.1 pruned.
- Live:
  - all units healthy, `/healthz` 200, About shows v0.14.1;
  - the new tables exist and `sheet_gradings` is still empty (the user imports);
  - the admin has email_vouched=0, as designed;
  - safe mode is still forced.
- The supervisor's local copies of the real sheets and the DB copy were deleted, and so was the manual backup it made for them.
- The user was emailed the import steps, the suggested grader links, and the Task 1 note (its Numeric tab stops 7 rows early).

## 2026-10-04 — S27 sheet gradings count as done; graduated rotation — ACCEPTED, merged (PRs #35, #38, #39, #40)
- **Trigger**: the user's feedback on v0.14.1. Students graded on the imported responses sheets still showed as pending, the history in My queue was a long per-student list, workbook names spelled differently from Moodle got no code (student 261931), and the rotation warning was all-or-nothing.
- **#35 (s17)**:
  - **Imported grading = graded.** The latest sheet grading per task and student counts as done, unless the submission was modified after it ("Resubmitted after the imported grade"). An app grade always wins.
  - It is wired into the queue, the overview, the board ("Already graded on the sheet"; allocations are not removed), Distribute eligibility, reminders and notify.
  - It never reaches publish, append, export or the review queue.
  - **Tolerant workbook name matching.** Token sets, accents, order and middle names. Unique matches only, at least 2 tokens. It never takes a held code. Matches are flagged in the dry run.
  - **Graduated rotation.** Distance is counted over live tasks: previous task = strong (confirm), 2 back = medium (confirm), 3 back = light note, 4+ = free. The server enforces confirmation on every path. Distribute stays fair first (costs 30/20/10, +500 on a previous-task repeat).
- **#38**: a comment-only correction of the Distribute cost wording (review LOW).
- **#39**: assertTaskAssignable. Distribute, reassign and drop refuse a removed task or an archived course; the workbook import skips grader assignments on removed tasks (from the S28a security review).
- **#40**: the review-gate e2e waits for the re-approve to land before opening Publish. Root cause: a test race under CI load, proven from the DB state and the audit log; no product change.
- **Evidence (supervisor, fresh checkout merged with main)**:
  - #35: deploy 247 · release 22 · lint/typecheck · 1884 tests ✓ (3 clock dates; one RescoreDialog load flake passed 6/6 alone) · build ✓ · e2e 137 + 8.
  - #39: 1890 ✓ · build ✓ · e2e 137 + 8.
  - #40: review-gate serial ×3 24/24.
- **Review (Opus)**: #35 clean, with 2 LOWs (a tolerant match may assign a free code, flagged in the dry run; the comment fixed in #38).

## 2026-10-04 — S27b history view — ACCEPTED, merged (PR #36)
- **Built (s21)**:
  - **My queue → History is now a summary.** KPI tiles; a card per task with a 0–100 histogram, median marker and min/median/max; no per-student cards.
  - **/queue/history.** A sortable, filterable, paged table. Each of the viewer's own rows expands to show the answers and the comment to the student (never the teachers' comment). Student links appear only where the review page would open.
  - **Admin → Import/Export → Past grading.** The per-task summary for all graders, gradings per grader, and the unmatched badge.
  - **Charts.** Inline SVG with role="img", per-bin titles, and an sr-only table.
- **Review (Opus)**: f77d147 had a MEDIUM: graders' own past feedback was unreachable for students they are no longer allocated to. It was fixed in 5fa20c2, and the re-review was clean.
- **Evidence (supervisor, merged with main)**: deploy 247 · lint/typecheck · 1922 tests ✓ (clock runs green apart from the known RescoreDialog load flake) · build ✓ · e2e 138 + 8.
- **Note**: GitHub Actions refused to start jobs from about 17:56 UTC ("recent account payments have failed"). #36 and #40 were merged on local verification alone, and the user was told about the billing issue.

## 2026-10-04 — v0.14.2 released and live on newpc
- Tag `v0.14.2` pushed. newpc updated from v0.14.1: DB level 26 → 26, pre-update backup taken, v0.13.0 pruned.
- Live:
  - all units active, public `/healthz` 200;
  - safe mode still forced;
  - read-only counts of imported gradings: Task 1 has 51 students (44 rows with a grade), Task 2 has 52, Task 3.1 has 50.
- The user was emailed the release notes, the 261931 re-import step, the GitHub billing issue, and the approval S28a needs.
- **Pending**: S28a Submissions tab (PR #37) for v0.14.3, then the go-live readiness check.

## 2026-10-04 — S28a Submissions tab and S27f history card fix — ACCEPTED, merged (PRs #37, #41)
- **#37 (s13)**: a Submissions tab per task, the first tab. It lists every submitted student with their state (to do, in progress, to review, approved, graded (imported)), the grader, late and similarity badges, filters and search, plus "Assign to…" for unassigned students through the board's reassign path (rotation confirmation, assertTaskAssignable). Students who have not submitted are listed too. The s13 security review found a removed task was not refused; it was fixed, and the same gap on the board went to #39.
  - At the user's request the supervisor merged origin/main into the branch: the conflict in allocation/page.tsx was resolved by taking the board-view.ts helpers, main's nearest-distance rotation rule was ported, and graded (imported) now comes from importedDoneKeys.
- **#41 (supervisor)**: on the user's screenshot, a long task title pushed its history card past its column. Cards and KPI tiles now use a minmax(0,1fr) track, and the title wraps. The new e2e check fails at 1024 px without the fix and passes with it.
- **Evidence (supervisor, main + both)**: deploy 247 · release 22 · lint/typecheck · 1934 tests ✓ (also at 2 clock dates) · build ✓ · e2e 144 + 8.
- **Review (Opus)**: both clean. One LOW: the Submissions tab shows a resubmission after an imported grade as plain "To do", without the queue's hint.

## 2026-10-04 — v0.14.3 released and live on newpc
- Tag `v0.14.3` pushed. newpc updated from v0.14.2: DB level 26 → 26, pre-update backup taken, v0.14.0 pruned.
- Live: all units active, public `/healthz` 200, safe mode still forced. The user was emailed.
- **Next**: a go-live readiness check, then wait for the user's explicit "go live now".

## 2026-10-05 — ROSGrader goes live
- The user said "go live now".
- Before switching: `rosgrader status` green; backup `manual-20261005-002238`; 0 test grades; nothing in the mail outbox.
- **Server**: `ROSGRADER_SAFE_MODE=0` set in `~/.config/rosgrader/env` (the previous file kept as `env.pre-live-20261005`), and `rosgrader-web` restarted healthy.
- **App**: the admin used Admin → Settings → Go live…, with "Discard all test grades" ticked. Audit `safety.go_live`: 0 discarded, 0 mails suppressed. Post-switch backup `manual-20261005-002921`.
- Known limitation at go-live: no Google service account, so sheet appends are unavailable; .xlsx imports still work.
- Released as v1.0.0.

## 2026-10-05 — S29 AI model fallback — merged (PR #42), released as v1.0.1
- **Bug (live)**: a newly invited grader's Gemini and Groq key tests failed with HTTP 404 (the live usage log showed 4 failed Gemini tests and 1 failed Groq test). Cause: the hard-coded default models had been retired. Groq retired llama-3.3-70b-versatile on 2026-08-16. Since 2026-09-18 Gemini 2.5 serves only accounts that used it before, and it shuts down on 2026-10-16.
- **Fix (supervisor)**:
  - `candidateModels` tries the grader's model first, then the provider's own listed chat models by rank. Speech, image, embedding and guard models are skipped.
  - The key test steps past up to 3 unavailable models, and quick setup saves the model that worked.
  - A suggestion whose saved model is no longer offered switches once, saves the new model and shows a notice. It switches only when the model is missing from the list, or when the error says it was retired; a 404 on a model that is still listed keeps it.
  - Custom servers never switch.
  - Listed and saved model ids are validated.
  - Defaults: gemini-flash-latest, openai/gpt-oss-120b. The user asked for an automatic pick when a model is unavailable.
- **Review (Opus)**: the first round found 3 MEDIUMs (transient-404 heal, custom/OpenRouter routing, typed model skipped). Fixed, and the re-review was clean. A follow-up LOW (the "deprecated" 400 match) was fixed too.
- **Evidence**:
  - At ce343c8, merged with main: deploy 247 · release 22 · lint/typecheck · 1955 tests ✓ (3 clock dates) · build ✓.
  - Final regex fix: AI, AI-component and review-route suites 128 ✓; lint and typecheck clean.
  - **The e2e run was stopped at the user's request ("No need of full tests. I want to fix this now")**, and CI is unavailable because of GitHub billing.
- **v1.0.1 live on newpc** (2026-10-05 12:53): DB level 26 → 26, pre-update backup taken, v0.14.2 pruned. All units active, public `/healthz` 200, still live (safe mode off). The user was emailed; the grader re-pastes the Gemini key.

## 2026-10-05 — S29b AI overload fallback — merged, released as v1.0.2
- On v1.0.1 the admin's Gemini key test failed with HTTP 503: Google said the model was overloaded. The model choice itself now worked (S29); the overload is a separate, transient failure.
- An overloaded or briefly failing model (500/502/503/504/529) now falls through to the next suitable listed model, up to 3 tries, for both the key test and suggestions. Suggestions keep the saved model and note which model answered. When every model is busy, the message says to wait a minute. Custom servers are unchanged.
- **Evidence**: 5 new tests; AI suites 133 ✓; full unit suite 1960 ✓; lint and typecheck clean. e2e skipped at the user's request for speed (no e2e-visible change); CI unavailable (GitHub billing).
- **v1.0.2 live on newpc** (2026-10-05 13:00), healthy, still live.

## 2026-10-05 — S29c OpenAI request settings — merged, released as v1.0.3
- The admin's OpenAI key test with gpt-6-luna failed with HTTP 400 "Unsupported parameter: 'max_tokens' ... Use 'max_completion_tokens' instead".
- **Fix**:
  - OpenAI requests use max_completion_tokens (4× the budget, minimum 256, to leave room for reasoning).
  - Any provider that refuses max_tokens or a non-default temperature gets one corrected resend per setting (at most 2).
  - A key test passes on an empty answer that came back with HTTP 200 (a reasoning model).
- **Evidence**: 7 new tests; AI suites 140 ✓; full unit suite 1967 ✓; lint (0 warnings) and typecheck clean. e2e skipped for speed at the user's request.
- **v1.0.3 live on newpc** (2026-10-05), healthy, still live. The user was emailed.

## 2026-10-05 — S30 move to the lab machine — merged (PR #45), released as v1.0.4
- The user moved hosting from newpc to a shared lab machine (`cfb@cfb-beast`, Ubuntu 24.04, Tailscale name `lab`).
  The app lives in its own folder, `~/ROSGrader`, so it stays out of other people's way.
- **v1.0.4 (custom install root)**:
  - install.sh records a non-default `ROSGRADER_ROOT` in `~/.config/rosgrader/root`, and both CLIs read it.
  - The unit files get that root written in. Roots that a unit line can't hold, such as one with a space, are refused before anything stops.
  - The default root installs byte-identical units, so newpc's own setup didn't change.
  - With a custom root, a CLI from an older release (which would look in `~/Projects/rosgrader`) is never installed.
- **Review (Opus)**: 1 HIGH (an import of an older archive would install a CLI that doesn't know the root) and 1 MEDIUM (an unsafe root was only caught after the services had stopped). Both fixed; the re-review was clean. test:deploy 259 ✓, and mutation checks on both guards were caught.
- **Lab preparation**:
  - System packages: Node 22, Chrome, ROS 2 Jazzy, bsdtar, age, the bwrap AppArmor profile, and linger. The user ran these with sudo from `~/ROSGrader/setup/`.
  - `install.sh --no-update` was run with `ROSGRADER_ROOT=~/ROSGrader`, and a read-only deploy key `lab-readonly` was added.
- **Cutover**, run by the user from the supervisor's commands:
  1. newpc updated to v1.0.4;
  2. newpc's :8443 Funnel closed;
  3. `rosgrader export`, then newpc's `rosgrader.target` and the backup timer stopped and disabled;
  4. the archive copied with `scp -3`;
  5. `rosgrader-move import --force --no-tailscale` on lab;
  6. `ROSGRADER_BASE_URL=https://lab.tail7ead09.ts.net`;
  7. `tailscale funnel --bg --https=443 http://127.0.0.1:7810`.
- **Live on lab** (2026-10-05, v1.0.4): all units active, public `/healthz` 200, 74 students and 306 submissions carried over, and Uni-ID sign-in confirmed by the user. newpc is kept stopped with its data as a rollback. newpc's other Funnel (443 → 7788) was not touched.

## 2026-10-05 — S31 wrong-provider model — merged (PR #46), released as v1.0.5
- **Live bug**: the admin's AI suggestions failed with HTTP 400. The Gemini key had been saved with the model `babbage-002`, an OpenAI model. The profile form ("More options") had kept the OpenAI model list after the provider was changed, and Gemini's plain 400 wasn't recognised as a wrong model.
- **Fix**:
  - The form's model list and test result belong to the provider they were loaded for. The model resets when the provider changes.
  - For presets the list is ranked (chat models, best first), and the default selection is the model that passed the test.
  - A 400 or 404 for a model the provider doesn't list now counts as a wrong model: suggestions switch to a listed one and save it, and the key test steps past it.
- **Review (Opus)**: clean, with 1 LOW accepted. The LOW: an unlisted alias plus an unrelated 400 could start a switch. It is rare, and a notice is shown.
- **Evidence**: 5 new tests (2 mutations caught); unit 1972 ✓; lint (0 warnings) and typecheck clean. e2e not run (speed; the form change is small).

## 2026-10-05 — S32 dismiss the admin-additions notice — merged (PR #47), released as v1.0.6
- The user wanted to close the banner "Tayyab Tahir created an admin invite". It showed for 7 days and had no close button.
- **Dismiss**:
  - Each admin can hide the additions they were shown. Their choice is stored per admin in app_settings (`governance.additions-dismissed.<id>`), with no migration.
  - Additions logged later still show, and other admins keep seeing theirs.
- **Review (Opus)**: clean.
- **Evidence**: 3 new unit tests (2 mutations caught); unit 1975 ✓; lint and typecheck clean; governance e2e ✓ (it now also clicks Dismiss and reloads).

## 2026-10-05 — S33 email + password sign-in, authenticator two-step, invite clean-up, Moodle watch — accepted, released as v1.1.0
- **Why:** TalTech users were refused at invite acceptance. The bound email had to equal the typed Uni-ID email
  (`uniid/precheck.ts:35`) and also the Moodle profile email or username (`gate.ts:132`), and TalTech has short and
  long address forms.
- **What the user asked for:**
  - email + password for people, with TalTech person sign-in removed
  - invites to any email (Gmail or TalTech), and a link to create a password
  - optional authenticator-app two-step: offered after the password is created (Skip), and in Profile to set up,
    change or turn off
  - self-service and admin password links
  - "create your password" links for joined users and the new invite mail for pending invites, sent when an admin
    clicks
  - delete and clear revoked or expired invites
  - people choose their own name
  - a Moodle connection that stays intact while admins rarely sign in
  - release v1.1
- **Owners:** supervisor `email-password-signin-auth-app`; local Opus (medium) workers in parallel in one worktree
  (`IAS0220_grading-s33`, branch `s33-password-signin`): `rosgrader-s33a-core` (lib, migration 0026, mail, runbook)
  and `rosgrader-s33b-ui` (pages, components, e2e). Briefs: `docs/briefs/S33-password-signin.md`, `S33a-core.md`,
  `S33b-ui.md`, `S33-fixes.md`.
- **Built:**
  - **Migration 0026** (level 26 → 27): `user_passwords`, `user_totp`, `password_tokens`, plus `invites.instructions`
    and `moodle_connections.token_seen_at` / `token_valid_until`.
  - **Passwords:**
    - scrypt (N=2^15, r=8, p=3), at most 2 hashes at a time with a queue cap of 20, and a fixed dummy hash for
      timing.
    - Policy: 12–128 characters, not containing the email local part.
    - Sign-in by email or unique username.
    - Limits: per client 20 per 15 min; per login, failures only, 10 per 15 min, reserved before the hash.
    - Failed sign-ins are audited as an HMAC target.
  - **TOTP** (RFC 6238 in-repo, ±1 step, atomic replay guard):
    - secrets encrypted, with a pending secret on setup
    - the setup password is needed except within 15 min of creation
    - change and turn off need the password
    - 20 failed codes per day cap
    - `twostep_failed` notice
    - admin reset: graders by any admin, admins by the senior admin, and never your own
  - **Password links:** 1 h self-service, 7 days from an admin or bulk. They are voided on every password set and on
    two-step enable, and the purpose is decided when the link is used.
  - **Accepting an invite** creates the user (email = username) with a password and the S19 history claim.
  - **Invites:** the email is required. Delete and clear apply only to revoked or expired invites. Bulk resend
    covers only old-instruction invites.
  - **Moodle:**
    - `connectUnbound` binding for admins without a Moodle account
    - the watch checks every 6 h; alerts go out on expiry, on a stopped sync (with a daily reminder) and on aging
      (14 days before the estimated key expiry)
    - key reuse handled (Moodle returns the same still-valid token)
    - "valid until" can be entered from Moodle's Security keys page
    - Tallinn-time dates
  - **TalTech person sign-in:** reachable only with the operator env `ROSGRADER_TALTECH_SIGNIN=1`. The relay connect
    purpose is unchanged.
  - **UI:** /login (+ code step), /login/forgot, /password/<token>, the invite accept form (refused while signed in),
    /welcome two-step offer, Profile name + Sign-in & security, the no-password banner (hidden for dev sessions),
    Admin → Users (Sign-in column, Send password link, Reset two-step, "Move to passwords" card, Delete / Clear
    revoked & expired), Settings sign-in text, Moodle connection health/key/stopped panel, the admin stopped banner,
    and the grader paused notice.
  - **e2e:** three runs: main (production-like, flag off), microsoft, and legacy (flag on, Microsoft unset). There is
    a new `password.spec.ts` (13 tests) and per-context `x-forwarded-for` client keys.
- **Reviews (Opus):**
  - Design review before dispatch: 20 items folded into the briefs. Notable: scrypt memory under `MemoryMax=2G`,
    password-link redaction in the outbox, cookie `kind`, username uniqueness, and the `Origin: null` behaviour of
    server actions (verified in `next/dist/server/app-render/action-handler.js`).
  - **Security review of the lib:** 1 HIGH (a stale set-up link skipped two-step; PoC), 3 MEDIUM, 5 LOW → fixed.
    The re-review found 2 regressions (R1 a cached busy dummy hash, an enumeration oracle; R2 concurrent guesses past
    the per-login limit) and 1 UI LOW → fixed.
  - **Code review of the UI:** 0 CRITICAL/HIGH; 5 MEDIUM and 10 LOW → all fixed.
  - Found in e2e: Microsoft sign-in still overwrote a chosen name → fixed in `microsoft/gate.ts`.
- **Evidence (supervisor, final worktree state, 2026-10-05 21:04–21:20, load 2–9):**
  - `npm run lint` (0 warnings) ✓ · `npm run typecheck` ✓
  - `npm test`: 222 files / **2100** ✓
  - `npm run test:clock`: 2100 ✓ at each of 3 dates
  - `npm run build` ✓
  - `npm run test:e2e`: main **144 passed** / 137 opt-in skipped (5.5 m) · microsoft **8 passed** · legacy **13
    passed** · 0 failed
  - root `test:deploy` **259/259** · `test:release` **22/22**
  - journal: 27 tags (DB level 27)
  - no console.log/TODO in changed files; largest file `schema.ts` at 776 lines
  - S33a lib alone: 1876 ✓
- **Accepted trade-offs:**
  - an attacker's failed guesses can still lock one login for at most 15 min (failures-only per-login limit)
  - no backup codes, by the user's choice: a lost phone means an admin resets two-step
  - safe mode still suppresses account mail to non-allowlisted addresses
  - publishing keeps using the reviewer's own Moodle connection
- **User steps after `rosgrader --update v1.1.0` on lab:**
  1. Profile → Sign-in & security → create a password (or use "Forgot password?").
  2. Reconnect Moodle. If Moodle returns the same key, reset it first in Moodle → Preferences → Security keys, then
     enter its "Valid until".
  3. Admin → Users → "Email set-up links" and "Resend them".
  4. Clear the revoked and expired invites.

## 2026-10-06 — S34 AI key form, collapsible past gradings, notifications click-to-read and grouping, Moodle renewal wording — merged (PR #49), released as v1.1.2
- **Why:**
  - An AI suggestion answered "The provider returned HTTP 400." The lab's `ai_usage` and audit rows showed a key tested
    as OpenAI (07:31:53Z) but saved as Gemini (07:32:20Z), with the model `gpt-6-luna`. Cause: React 19 resets a form
    after its `action`/`formAction` runs, and the reset put the controlled Provider list back on its first option
    (Gemini) while the state kept OpenAI. "Save key" then sent the OpenAI key as Gemini. Reproduced in jsdom and in
    Chromium. Gemini's bad-key error comes as a JSON array, so the detail was dropped and only "HTTP 400" was shown.
  - The user asked for a collapsible "Past gradings" section on the student page, click-to-read notifications, and
    notifications organised into collapsible date groups.
  - The Moodle "Security keys" page (`user/managetoken.php`) doesn't exist for TalTech teachers, so the renewal
    instructions were wrong.
- **Built:**
  - Profile → AI assistant → More options submits by hand (`onSubmit` + `startTransition`), so nothing resets. Test is
    the default when the submitter can't be named.
  - `keyProviderMismatch` refuses a recognisable key under another preset at Test and Save. Suggestions name a saved
    mismatched key before calling the provider.
  - `httpFailure` reads array-wrapped error bodies; a 400 that mentions an API key reads "rejected the key".
  - Past gradings start collapsed to "Past gradings N · latest … · date".
  - Notification titles link to `/notifications/<id>` (a GET route that marks only the user's own visible notification
    read and 303s to its safe app path; a plain `<a>`, so no prefetch).
  - `/notifications` groups by Tallinn day: Today / Yesterday / Earlier this week / one group per month. Recent groups,
    and older ones with unread items, start open.
  - The Moodle page, the aging alert and mail, and the runbook now say: reconnect after expiry; renew early only if
    the Security keys page exists.
- **Evidence:** new tests for the form reset, key mismatch, Gemini array error, `openNotification` (own, foreign,
  unknown, unsafe link), period grouping (DST, future, year boundary) and the collapsed section. Unit 2114 ✓; lint
  and typecheck clean; build ✓; full `npm run test:e2e` 144 + 8 + 13 ✓ (before the wording change), then
  `password.spec.ts` 13 ✓ after it. A code-reviewer pass found nothing critical or high; its medium and low points
  were applied.
- **User action on lab:** `rosgrader --update v1.1.2` (v1.1.1 was tagged before PR #49 merged and holds no changes). Then, in Profile → AI assistant, delete the Gemini key that
  holds the OpenAI key and add it again (the quick setup detects the provider).

## 2026-10-06 — S35 a Grader dropdown of names (Task 3.2)
- **Why:** grading the one Task 3.2 student, the sheet showed "Laura" as grader and refused Submit ("Some answers
  don't match the sheet's options"). On the lab, the Task 3.2 sheet's Grader item is a dropdown of first names
  (Laura, Bauka, Idris, Youcef, Tayyab, Ivan, Juhan, Dimitris). `identityAnswers` matched only grader codes, so it
  stored the bare code `256962`, which isn't an option. The browser then showed the first option, and validation
  refused the value. Graders without a code (Ivan, Dimitris) were refused outright. The Student number item matched.
- **Built:**
  - `identityAnswers` takes the grader (code and full name). A Grader dropdown takes the option for the code first,
    then the option equal to the full name, then the one option that is a single word of it ("Tayyab" for
    "Tayyab Tahir"). Ambiguous or missing matches are never guessed.
  - `saveGrade` refuses a grader the list doesn't name with "You aren't on this sheet's “Grader” list — an admin can
    add the name under Grading sheets", and no longer needs a code when the name matches.
  - A dropdown value that isn't on the list shows as "<value> — not on this list" instead of the first option.
- **Evidence:** 5 new tests: save under the name option, no code but a matching name, an unnamed grader refused,
  `identityAnswers` matching rules, and the off-list display. The display test showed the first option ("On both
  wheels") without the fix. Unit 2119 ✓; lint and typecheck clean; build ✓; full `npm run test:e2e` 144 + 8 + 13 ✓.

## 2026-10-08 — S36 review workspace: resizable panes, screenshot viewer, faster files
- **Why (user request):**
  - The panes of a student's submission had fixed widths. The user wanted to resize them as in VS Code.
  - Screenshots should open in a pop-up with zoom.
  - Files were slow to open, and images "loaded in pieces like in the 90s". Cause: the file route sent
    `cache-control: private, no-store`, so every tab switch or reopen downloaded the full-size PNG again over the lab's
    link, and large PNGs painted in strips as they arrived.
- **Built:**
  - **Panes:**
    - Draggable dividers between Files, Code/Screenshots and the report + sheet (`PaneResizer`, role=separator).
    - Keyboard: ← / → (Shift for bigger steps), Home / End. Double-click resets.
    - Widths are kept in the `rg_panes` cookie and read server-side, so the page renders at them.
    - CSS caps (22vw / 40–45vw) keep the code column usable when a width saved on a big screen is opened on a small one.
  - **Screenshot viewer** (`ImageLightbox`):
    - Full screen. Zoom with the wheel or a pinch (non-passive listener, so the page itself doesn't zoom), with
      − / % (fit) / + / 1:1, and with + − 0.
    - Drag to pan; double-click to zoom or fit; ← / → for the other screenshots; a link to the original.
    - Shows a preview first, then the original once loaded.
    - Opens from the gallery, the file tree, report evidence and the evidence drawer.
  - **Faster files:**
    - The file route sends an ETag (task + student + version + path + width) and answers 304 on a repeat.
    - With the page's version (`v`) it allows `private, max-age=600`; otherwise `private, no-cache`.
    - `w=1200|1600` returns a WebP preview via sharp: max 40M px input, 2 decodes at a time with exact handoff, one
      decode per image in flight, 48 MB LRU. GIFs, narrow images and unreadable bytes pass through.
    - Gallery images hold their place and fade in once loaded (`ShotImage`), with an error state.
    - sharp 0.35.5 is now an explicit dependency (it was already installed with Next, and the lab's `npm ci`
      installs it).
- **Evidence:**
  - New tests: panes cookie; previews (size, cache, dedup, pass-through, widths); viewer (open, steps with the focus
    kept, zoom, Escape, original link); divider (keys, drag, reset); e2e `workspace-s36.spec.ts` (drag + keys
    persist across a reload, double-click reset; viewer zoom/next/Escape with the original loaded; ETag → 304,
    cache headers, width allow-list).
  - Unit 2135 ✓; lint and typecheck clean; build ✓; full `npm run test:e2e` 147 + 8 + 13 ✓.
  - A code-reviewer pass found no critical issues. Its 2 high and 5 medium findings were fixed (focus after a step,
    width caps, student-scoped cache key, cache accounting and in-flight dedup, exact slot handoff, 10-minute instead
    of day-long caching, pinch not zooming the page), plus most low ones.

## 2026-10-08 — S37 automatic distribution, busy graders, deadline reminders
- **Why (user request):**
  - Graders start grading before the deadline, so admins wanted submissions handed out as they arrive, with a
    Settings switch that makes it fully manual again.
  - With it off, admins wanted a reminder after the deadline ("N ready to distribute").
  - A lone arrival had to respect rotation, and graders still busy with an earlier queue should get new work only once
    that queue is done or its grade-by date has passed.
  - User choices: assign each submission as it arrives; the deadline message an hour after the deadline; late work
    assigned as it arrives; a per-course switch only; busy = open earlier queue; the busy check ends at that queue's
    grade-by date; busy graders may fall behind and catch up.
- **Built:**
  - **Planner** (`distribute.ts`): the +1 slots are now part of the min-cost flow, with the rotation rank as a
    tie-break (costs ×10 000, so no rank sum outweighs a repeat). A student placed alone goes to a grader with room
    who did not grade them last. `busy` graders sit the plan out while others can take the students (`deferred`).
  - **`lib/allocation/auto.ts`:**
    - `autoDistributeTask` runs in an immediate transaction, on tasks in scope (grade-by date not passed), and only
      when unallocated work exists.
    - `busyGraders`, `setAutoDistribute` (audited `course.auto_distribute`), `waitingForDistribution`, and
      `autoDistributeCourse` (right after the switch goes on).
    - `runDistributionChecks` with deadline messages, deduplicated by task, deadline and slot.
  - **`auto-scheduler.ts`:** every 15 min. It syncs active courses that are older than 10 min, then runs the checks
    and kicks the mail worker. It starts in `src/instrumentation.ts` and in `ensureBackgroundWork`;
    `ROSGRADER_DISTRIBUTION_SCHEDULE=0` turns it off (e2e).
  - `commitPlan` was extracted from `applyDistribution`. Migration 0027 adds `courses.auto_distribute` and
    `distribution_runs.automatic`.
  - **Notifications:**
    - Automatic runs keep one "assigned" row per grader, task and Tallinn day. It holds the day's total and is unread
      again on each update, with one email.
    - New email kind `distribution` (admins only) with template `distribution_status`.
  - **UI:**
    - Admin → Settings has an "Automatic distribution" section, which lists what switching on hands out now.
    - The allocation page shows a banner while the switch is on and labels the last run "made automatically".
- **Evidence:**
  - New tests:
    - planner: lone arrival avoids a repeat, rotation tie-break, one-by-one arrivals stay even, busy sit-out,
      400 randomised ±1 cases
    - auto: off by default, per-arrival runs, rotation, drops stay manual, one row/one mail per day, summary,
      manual reminders and their week, scope, archived course, busy graders (sit out, catch up, returned grade,
      grade-by end, all busy, manual Distribute unaffected), Settings switch
    - scheduler: Moodle failure isolated, env switch
    - migration 0027
    - e2e `auto-distribution.spec.ts`
  - The code-reviewer pass found no critical or high issues. Fixed from its findings:
    - in-app flood (rows coalesced)
    - per-task errors when switching on
    - old tasks handed out on switch-on (scope = grade-by)
    - summary missed if the first hours fail (now any time in the week)
    - instrumentation guard and try/catch
    - cheap pre-check before building the board
    - a property test for ±1

## 2026-10-08 — S38 automatic distribution: expected share before the deadline
- **Why (user request):** with 6 of 8 graders busy, v1.3.0 gave every early arrival to the 2 free graders (40
  submissions → 20 each, fair share 5). The user specified the rule:
  - Each grader's cap is their share of the usual number of submissions (51 over 8 → 6 each, some 7).
  - Busy graders wait until the earlier task's grade-by date (or until their queue is done).
  - Once the task's own submission deadline passes, everything goes to everyone, busy or not.
- **Built:**
  - Planner: a hard per-grader `cap` (no overflow beyond it; students nobody may take stay unassigned). Busy graders
    always sit out, so with everyone busy the students wait.
  - `auto.ts`: `expectedSubmissions` (average of earlier tasks with submissions, else roster size), `holdsBack` (before
    the due date or without one). `previewDistribution` takes `{ busy, expected }` and caps each grader at
    `fairTargets(max(expected, actual), graders)`.
  - The allocation page banner shows the hold-back: the expected number (or the task's own count once higher), the
    share, who is busy and how many wait; no-deadline tasks are worded as such. Settings wording updated.
  - **Planner fix (also for manual "Distribute new"):** when someone already held more than the even level, the spare
    room below it went by id order (7 · 5 · 5 · 5 · 5 · 5 · 2 · 6). New students now fill the lowest loads first
    (water-filling); with nobody above the level the result is unchanged. A run's +1 holders are taken among the
    graders who could take work.
- **Then (same release, user asked for limitations 1 and 2):**
  - **Busy threshold:** busy = more than 2 (`BUSY_AFTER`) ungraded students left on earlier tasks still being graded.
  - **Evening out after the deadline** (`evenOutTask`, once per deadline, run by the 15-minute pass after the waiting
    work is handed out):
    - Students automatic distribution placed (`allocations.automatic`, migration 0028) that are still to-do (not
      opened, no draft, not graded, no admin-confirmed pair) move from graders above their fair share to those below
      it.
    - The fullest keep the +1. Repeat pairs are still avoided (the planner with caps).
    - A run of kind `even_out` and an audit entry `allocation.even_out` are recorded.
    - Receivers see it in their daily automatic row. The losing grader gets one "N students moved to other graders"
      notification.
    - `tasks.auto_evened_at` keeps it to once; it re-arms when the deadline moves later.
  - Manual Distribute refuses the kind `even_out` (form and planner).
  - A second code-reviewer pass found 1 high and 3 medium issues, all fixed:
    - an admin's reassign kept the automatic flag, so the evening-out could undo it; `reassignStudent` now clears it
    - an evening-out move that would make a repeat pair is now skipped
    - the once-per-deadline mark is set only after the waiting work has gone out
    - `markOpened` checks that the student is still the grader's
  - Migration 0028 also marks v1.3.0's automatic placements (same task and instant as an automatic run) as automatic,
    so tasks in flight at the upgrade can be evened out.
- **Evidence:**
  - New tests (S38b): threshold (2 not busy, 3 busy); evening out (30 of 51 expected → even split, run/audit/notifications, once only), opened, admin-placed and admin-reassigned students never move, repeat pairs skipped, switch off, re-arm on a later deadline, `even_out` refused by hand; migration 0028 with its backfill.
  - New tests: caps in the planner; the user's 8-grader example (40 arrivals → the free graders stop at 6–7 and the
    rest waits; a finished queue fills up; the earlier grade-by date frees everyone up to their share; the deadline
    hands everything out evenly; everyone busy → wait; more arrivals than expected raise the share; no deadline;
    manual Distribute unaffected); `expectedSubmissions` averaging; `holdsBack`; a cap stopping the +1; water-filling
    (fixed case + 300 randomised uneven starts); e2e banner check on a task before its deadline.
  - A code-reviewer pass found no critical or high issues; its medium finding (the banner's share ignored a higher
    actual count) and test gaps are fixed, and its weak-assertion note exposed the water-filling bug above.

## 2026-10-08 — S39 Excel Done marks count as graded; points from Moodle
- **Why (user request):** Task 3.2 was graded before the app was used. The imported grading workbook marks 51 of its
  60 students Done, but every grader's queue showed them ungraded. The Done marks were stored (`grading_marks`; they
  already kept those students from being handed out again). However, queues, the allocation board, the overview and
  the reminders only knew app grades and responses-sheet gradings.
- **Built:**
  - `importedGradings` (lib/history/responses/imported-done.ts) also returns a workbook Done mark as an imported
    grading (`source: "excel"`) when no responses-sheet grading exists:
    - named by the student's current holder on the task;
    - graded whatever comes later, as distribution, the overview and the reminders already read Done marks (the mark
      has no grading time to compare a resubmission with); a resubmission still notifies the holder;
    - the points are Moodle's (`external_grades`, source moodle) once Moodle has them, else null.
  - Every reader of imported gradings follows: queue state "graded", board/overview done counts, review and
    reminder progress, the submissions page. They are never published, appended or exported, as before.
  - The chip reads "Graded · points pending", then "8.5 · Moodle", with a title naming the workbook. The overview
    label names the source.
  - The 15-minute pass now also reads Moodle's grades into the grade history once an hour per course, on the senior
    admin's authority, under a timeout. It is audited only when something changed (`automatic: true`); the Admin →
    Import/Export button is still audited every time. Only a successful read starts the hour.
  - The allocation board's chip reads "Already graded outside the app".
- **Evidence:** new tests:
  - workbook marks: holder, workbook fallback, Moodle points, not-done ignored, stays graded after a later submission,
    sheet wins
  - the queue's graded state with points
  - chip labels
  - quiet background grade import, and the hourly pull: throttle, retry after failure, no admin
  - The real workbook was parsed locally with the app's parser (counts only): Task 3.2, 60 rows, 51 Done.
  - The code-reviewer pass found no critical issues. Its 2 high findings shared one root: an Excel "resubmitted" rule
    based on the mark's update time could be masked by a later re-import, and it disagreed with distribution. A Done
    mark is now graded everywhere. Medium and low findings fixed:
    - the hourly pull retries after a failure, and has tests
    - fewer queries
    - the holder is named "held by"
    - a client-safe constant
    - the board wording

## 2026-10-08 — S40 AI check: runs on first open, fills the sheet, cross-checks the checker

- **Asked (user):** with an AI key saved, the AI should pick the options itself (more reliable than the checker's
  lower-confidence picks), filling them together with the current suggestions; the button becomes "Run again".
  Decisions: run on the first open and keep the result; the AI replaces a checker answer only when confident (else
  "AI disagrees"); screenshots never automatically; no feedback paragraph.
- **Built:**
  - `lib/ai/gather.ts`: a run asks about the rows that need the grader, then the checker's single-choice answers
    (least confident first), each sent with the checker's answer and confidence; at most 30 rows (3 requests × 10),
    with a note for any left out. Multi-choice checker answers stay the checker's.
  - `lib/ai/prompt.ts`: the model confirms or corrects the checker's answer; the feedback paragraph is gone from the
    prompt and the parser.
  - `lib/ai/runs.ts` + `ai_runs` (migration 0029): the run is kept per task, student and grader, tied to the analysis
    it used; a new analysis (resubmission) makes it stale. Concurrent automatic calls share one request.
  - `lib/rubrics/ai-fill.ts`: the fill rules (pure). Empty "needs you" rows get the AI's option; an untouched checker
    answer is replaced at ≥ 70 % confidence with a reason; the grader's own answers and app-filled rows are never
    touched; "Run again" updates rows that still hold the earlier run's or the checker's answer; reopening only fills
    empty rows. Row markers: filled · changed · agrees · disagrees · suggests.
  - Review page: `aiSuggestAction(task, student, { screenshots, automatic })`; the page passes the kept run and
    whether the analysis is ready. `SheetHost` runs it once on the first open (complete mode, key saved, no kept run),
    applies the answers (the draft autosaves), and shows "AI" chips, reasons, "AI changed this · checker said … Undo",
    "AI disagrees … Use AI answer". The panel ("AI check") shows a summary, **Run again**, **Run again with
    screenshots** (vision models only) and the AI answers that weren't used. The submit summary counts "from AI".
- **Evidence:** unit tests for the fill rules, the kept run (stale on a new analysis, one per grader, shared
  in-flight request), the rows asked (order, checker answers, multi-choice left out), the prompt (checker's answer, no
  paragraph), migration 0029, and `SheetHost` (first-open run without screenshots, kept run not re-asked, the grader's
  answer kept on Run again, no run without a key or before the analysis, errors leave the sheet as it was); e2e: the
  automatic run fills rows with no click, nothing personal or image-like is sent, the grader's change wins and the
  AI's answer is one click away, reopening sends no request, Run again sends one.
- **Code review** (no critical findings; 2 high, 5 medium and the useful low ones fixed):
  - The grader's answers: rows they set since the sheet opened (answers, Undo, Accept all auto) are never changed.
    When a draft was saved before (`hadDraft`), a row holding the checker's answer counts as theirs, so only empty
    rows, or rows still holding the earlier run's answer, are filled.
  - The same kept run gives the same sheet on reopen: without a draft it is applied as on the first open, and an AI
    fill is saved at once rather than after the usual 1.2 s.
  - A request that fails on the way is shown in the panel, not thrown.
  - A failed automatic run isn't repeated for an hour (per student, grader and analysis); Run again always asks.
  - Run again clears a "needs you" row the new run no longer answers, unless the grader set it.
  - Manual runs are deduplicated too.
  - A kept run that doesn't read back is treated as none.
  - "AI agrees" goes once the grader moves away from that answer.
  - A multi-choice option is offered added to the grader's selection.
- **Then (user asked for all three):** a progress view while the AI runs.
  - A spinner in the panel.
  - **AI checking…** on the rows the run may change (not on rows the grader set meanwhile).
  - An **AI answers are in** note, with the counts, when a fresh run lands (closable; not shown for a kept run).
  - The summary leaves out zero counts.
  - A review of the indicators found no high issues. Its two medium findings are fixed:
    - one shared `rowsToAsk` (lib/ai/ask-rows) now decides the rows sent and the rows tagged, so they always match
      (code rows, the 30-row cap, and checker answers that aren't an option are all handled the same way);
    - the result is announced once, through a hidden live region.
  - The e2e run caught a stale "Draft saved": after the AI's fill was saved, a new edit kept showing it until its own
    save began, so leaving at once lost the edit. Any change now clears the label until it is saved.

## 2026-10-08 — S41 AI check: reference solutions, form instructions, file-only answers, tasks without checks

- **Asked (user):** the AI check never started on Task 4.1 ("Starts once the analysis is ready"): only Tasks 1–3.2 have
  a check spec. The user doesn't want to keep writing YAML specs: use the model solutions in
  `github.com/Centre-for-Biorobotics/ias0220_mujoco` and the grading forms' own instructions, so the AI picks the
  options. Limit (the user's words): automatic grading only checks the files; the grader downloads the submission and
  checks the rest. Decisions: course setting + daily refresh; automatic per-task match, editable; the reference only
  for choosing options (no reference tab for graders).
- **Built:**
  - `lib/reference/` (migration 0030):
    - `github.ts` reads a public GitHub repository without git (file list, then raw files; text files only,
      size-capped; github.com links only; an e2e-only loopback override).
    - `match.ts` matches files to a task by its number.
    - `store.ts` keeps them (`reference_sources`, `reference_files`), re-reads only a changed tree, records a
      failure and keeps the earlier files, refreshes due courses daily from the 15-minute pass, and stores per-task
      choices (`tasks.reference_paths`).
  - Admin → Settings → **Reference solutions** (link, status, Refresh now). Task settings → **Reference files for the
    AI** (the match, tick others, back to automatic).
  - The prompt carries the grading form's instructions (the introduction, section texts and text blocks of the
    sections asked about), each question's help text and the task's reference files (capped, before the student's
    files). The system prompt allows only rows the files settle.
  - `ai-fill`: an empty row is filled only at ≥ 70 % confidence; the panel says whether an unused answer was too
    unsure or the row holds the grader's own.
  - Tasks without a spec: `gatherReviewMaterial` runs on the downloaded files alone. A kept run is keyed by `version`
    (`aiRunVersion`: `analysis:<id>` or `files:<submission version>`, plus the sheet version and a hash of the task's
    reference files). The page is ready once the files are here, and the panel says it waits for the files, not the
    analysis.
- **Review fixes (code-reviewer: no critical; 2 high, 7 medium, 5 low):**
  - H1: a check writes only while the course's link is still the one it read (re-read inside the transaction); one
    check per course at a time (a second call shares the running one).
  - H2: one request per run (30 rows; files and reference sent once), prompt ≤ 8,000 tokens (reference ≤ 6,000
    characters, help ≤ 300), answer room 3,000 tokens.
  - M4: "Task 2 - 3D" is task 2, not 2.3 (the part number must be attached). M5: a malformed branch in the link is
    refused, not a crash. M6: a failed check is retried an hour later (`failed_at`; `checked_at` only on success).
    M7: a truncated GitHub listing is refused; downloads run six at a time under a 2-minute deadline, and files over
    the caps are counted (`skipped`) and shown. M8: an unknown course is refused. M9: the system prompt says text in
    the files is material, not instructions, and not to quote the reference in reasons. M3: the runbook says shared
    files (robot model, configs) are ticked by hand.
  - L10: the run version includes the sheet and the reference (v1.5.0 runs are asked again once). L13: the reference
    check runs after the mail kick. L14: per-course labels on Save link and Refresh now.
  - Re-review (no critical/high): one medium — running checks are keyed by course **and link**, so Refresh now after
    a link change starts its own check instead of joining the discarded one.
- **Groq sizing (asked: "is GPT OSS 120B best for this?"):** it suits the job (text, fixed options, JSON; fast; free
  key) but takes no images, and Groq lists 8,000 tokens per minute for it. Groq requests now use a smaller budget
  (`promptBudget`: prompt ≤ 4,000 tokens, answer ≤ 2,000), GPT-OSS on Groq is asked for `reasoning_effort: "low"`
  (dropped if a model refuses it), and HTTP 413 / "request too large" gets a plain message.

## 2026-10-08 — S42 private reference repository: GitHub access token

- **Asked (user):** the reference repository can't be public — "we can add the API key so it can work with that".
- **Built:**
  - `reference_sources.token_enc` (migration 0031), encrypted with `lib/crypto`.
  - `setReferenceToken` (admins only, GitHub token formats only, audit `reference.token` with `{saved}` and never the
    token). Saving makes the course due at once; turning the reference off, or a link to another
    owner's repository, forgets the token (security review, low).
  - `github.ts` sends `Authorization: Bearer` only to GitHub, never follows a redirect with it, and reads files
    through the blob API by their tree id when a token is set. GitHub's 401/403/404 now say what to do (save a token,
    token refused, token lacks Contents read).
  - A check whose link **or token** changed meanwhile is discarded, and running checks are keyed by both. An
    undecryptable token (secret key changed) is reported.
  - Admin → Settings → Reference solutions: **Access token** (password field, Save/Replace token, Remove token, "saved
    (it is never shown again)"); saving checks the repository at once.
  - Runbook: how to create a fine-grained, read-only, single-repository token.
- **Tests:** 4 unit tests (private repo without a token, save/encrypt/no-log + blob reads with the token, refused and
  removed tokens, token changed mid-check + undecryptable token), the 0031 upgrade test, and the e2e "S42: a private
  reference repository…" test (fake GitHub private repo).
- **Lenient file names (asked: "the grading asked for robot_colission.png and the submission is
  robot_mujoco_colision.png … no need to be very strict"):**
  - Checker `files.find` adds a **close** match after the tolerant one, kept tight on request ("minimal marginal like
    a human"): the same words in the same order, at most one extra word, and at most two typo edits in all (one per
    word from 4 letters, two from 8; a swap of neighbours counts as one). Numbers and words under 4 letters must be
    exact. It is reported as found with "(name differs from …)" (warn), so the row still gets its answer. Hits rank
    exact > alt > tolerant > close.
  - The AI's system prompt says the same for file and screenshot names (tasks without a spec rely on it).
  - Checker pytest 316 passed / 1 skipped in a scratch venv (user-approved), and no golden report changed.

## 2026-10-09 — S43 AI answers on the sheet like the checker's (Auto — verify, reasons)

- **Asked (user):** "the AI is working as auto grader to pick the options … but the tab of auto-verify shows 0. It
  should now display the options taken by the AI … and the reason … Same behavior as the previous auto grading."
- **Cause:** the sheet's tabs, chips and evidence lines read only the checker's answers. AI-filled rows counted as
  "Needs you", and on a task without a spec (no checker answers) the row meta, including the AI reason, wasn't drawn
  at all.
- **Built:** `withAiAnswers` (lib/rubrics/ai-fill) adds the AI's own answers (≥ 70 %, rows the checker didn't answer)
  to the sheet's auto answers, marked `source: "ai"`, with the reason as evidence. SheetHost passes them to the sheet,
  "Accept all auto" uses them, and the separate AI marker is dropped for those rows. Such a row is under **Auto —
  verify**, shows the **AI** chip, an "AI confidence" dot and "AI · N %: reason", and reads "edited · AI said X" with
  **Undo** once changed. The checker's rows are unchanged (a replaced checker answer still says "AI changed this ·
  checker said"). Row meta is shown whenever the checker or an AI run helps. No checker evidence opener on AI rows.
- **Tests:** 3 unit tests (withAiAnswers), 3 SheetHost tests (no-checker task: tab count, chip, reason, confidence;
  edited/Undo; with the checker). The S40 test now expects "edited · AI said" with Undo, and the S41 e2e checks the
  Auto — verify count and a reason in the real app.
- **Review (code-reviewer: no critical/high):** MEDIUM — after Run again that no longer answered a row the grader had
  changed, the row lost "AI said"/Undo and moved back to Needs you. SheetHost now remembers the earlier runs' answers of
  this visit for rows that still hold an answer (the latest run wins; an emptied row needs the grader); test added
  (fails without the fix). LOW (kept as intended, like the checker): Accept all auto also takes the AI's answers.


## 2026-10-10 — S44 the Student code comes from the system; graders may correct it or get it from Moodle

- **Reported (user, from a grader):** a Task 4.1 grade could not be submitted: the Student row showed the student's
  code with "— not on this list". The form's list of codes was frozen before the student enrolled. The user: "the
  system already have the IDs so it should get the ID from there. Not rely on the grading sheet", and "if ID do not
  exist then it can get from moodle and also grader can be able to edit the ID while grading".
- **Cause:** from Task 3.2 on, the forms' Student item is a dropdown of codes. The app filled it with the record's
  code, which the list lacked, and locked the row; `validateAnswers` then refused the value as an unknown option.
- **Built:**
  - A Student dropdown takes one of its options or any six-digit code (`validateAnswers`).
  - `saveGrade` files the Student value as follows:
    - nothing posted: the record's code;
    - one of the form's options, or the record's own code: kept as it is;
    - anything else: six digits that no other student holds, filed as the list's option for that code when there is
      one (labels such as `900001IASM` match too).
  - A Student value that differs from the record, or from the grade it replaces, is audited (`studentCode {record,
    filed, previous}` in `grade.save` / `grade.resubmit`), and a reviewer's change is listed in the grader's note. The
    student's record is left as it is. The grader code stays app-filled and locked.
  - On the sheet the Student item is a field (`StudentCodeField`):
    - the record's code, with the form's options as suggestions;
    - a note: from the record / changed (with **Use 900001**) / six digits needed;
    - with no code on record, **Get from Moodle**.
  - The field is editable on first grades, resubmits and reviewer edits. The checker, the AI and Accept all auto never
    fill it.
  - Get from Moodle (`fetchStudentCode`, `fetchStudentCodeAction`) reads the student's Moodle ID number and their
    `ias0220_<code>` file names, then saves the code on the record through `applyStudentCode` (audited
    `student.code_found`). Only the student's grader or an admin may ask, and only while the course is writable.
  - The Moodle sync also reads matriculation-style ID numbers (`codeFromIdnumber`: six digits plus letters).
  - The review page's no-code notice now points to the field.
- **Tests:**
  - unit: save, model, the sheet (field, notes, Use, Get from Moodle, the six-digit warning), SheetHost (no
    AI/checker fill), the lookup;
  - e2e `student-code.spec.ts`, on the synthetic Task 3.2 form: a code missing from the list is submitted, and a
    student with no code gets it typed after Moodle has none;
  - `history.spec` 5 updated for the new notice text.
- **Review (code-reviewer: 2 HIGH, security-reviewer: no critical/high), all fixed with tests that fail without them:**
  - HIGH: on Needs you, an empty Student row vanished at the first digit (answered identity rows were All-only). A row
    with no code on record when the sheet opened now stays under Needs you for the visit.
  - HIGH: a slow Get from Moodle reply answered through the onChange of the click, undoing rows changed meanwhile. It
    now answers through the latest one.
  - MEDIUM: a pasted code with spaces left Submit disabled (`validateAnswers` now trims). The lookup took any lone six
    digits in a file name; it now takes only `ias0220_<code>` names, and its note says where the code was found. An
    option label holding no or several codes was filed unchecked; it is refused unless it is the app's own pick. A
    typed code already on another student's grade for the task is refused. The audit also notes a change from the
    previous grade, and the reviewer's change note lists the Student code.
  - MEDIUM/LOW (lookup): it checks the course is writable, audits under the grader, gives a fixed message on a
    conflict (the stored note can name other values), and reports an expired Moodle access (`expireAccess`) or logs
    another failure.
  - LOW: the lookup note is a live region present from the start, focus returns to the field after a lookup, and the
    Use button names the record.
  - Kept as decided: a code typed for a student with no record isn't written to the record (an admin sets it under
    Students, or Get from Moodle does). Graders can learn that a code exists, but they already see the form's code
    list. The Moodle ID number is trusted, as the course sync already does: students can't change it in TalTech's
    Moodle (confirmed by the user).


## 2026-10-13 — S45 TA meetings: each TA's Moodle group, a meeting log per student, Outlook email, Excel export

- **Asked (user):** "add a section in the app so the users (both admin and graders) can see that list [the Moodle
  participants of their group], click on the student and then put the comments, select the task … select the date of
  the meeting, also tick mark if the student attended or not … score from 0 to 10", "The admins should be able to see
  the full information … and also able to export it to excel sheet", an email button that opens Outlook with To and
  Subject set, "only pick those who have the roles as student only", and "multiple comment boxes or attachments".
- **Decided with the user:** one Moodle group per TA, named after the TA; "student only" applies to Meetings only
  (grading keeps its roster); desktop Outlook through `mailto:`; the current TA sees the whole history, edits only
  their own entries; the rating is asked only when the student attended, with its scale explained, and is optional;
  the task list is the live tasks plus "General / other"; attachments are images or PDF, 10 MB each, ten per meeting.
- **Built:**
  - Sync: `core_enrol_get_enrolled_users` already returns each participant's `groups`; the sync now stores them
    (`moodle_groups`, `moodle_group_members`, migration 0032) with each enrolment's role shortnames
    (`course_students.moodle_roles`). No new Moodle function. Memberships are replaced on each sync that sees groups;
    a sync where nobody is in any group, or no participant carries `groups`, changes nothing.
  - A group's TA is matched on each sync unless an admin set it: the one active user whose name is the group's name
    (case and accents ignored), else the one app user among its teacher members (Moodle id, email or a grader email
    link). Automatic changes are audited (`meeting.group_auto_map`).
  - `/meetings` (in the side menu for graders and admins): the TA's students (student role only) with last meeting,
    attended/total, average rating and last task; search; filters All / Not met this week / Absent last time; Email
    (one student, To + "Hi …"), **Email all** (BCC) and **Email absentees** of a recent day (BCC), all with the subject
    "TA meeting — IAS0220"; **Copy addresses** when a link would pass Outlook's ~2 000-character limit. Admins can view
    any TA's list.
  - `/meetings/[student]`: Log a meeting (date, task, Attended/Absent, the 0–10 rating only when attended, comment
    boxes added and removed, attachments) and the timeline of every meeting, with Edit and Delete for its TA or an
    admin. Attachments are checked by their bytes (PNG, JPEG, WebP, `%PDF-`), stored as `<dataDir>/meetings/<course>/
    <uuid>.<ext>` and served only to staff who may see the student; images open inline, PDFs download.
  - Admins: **All meetings** (per-TA summary, filters by TA, task, attendance, dates, student, and **Export to Excel**
    with the same filters: sheets Meetings, Students, TAs) and **Groups** (each Moodle group's TA, set by hand,
    cleared, or handed back to automatic matching; audited `meeting.group_map`).
  - Create, change and delete are audited (`meeting.create|update|delete`; a deleted meeting's comments are kept in
    the audit entry). Archived courses are read-only.
- **Tests:** unit — sync and matching, access (other group, history from an earlier TA, author/admin edits), save
  (validation, absent clears the rating, archived course, files by bytes/size/count, partial-write cleanup), queries
  and filters, mailto encoding and length, export sheets, form parsing, migration 0032 on a 0031 database;
  component — the meeting form; e2e `meetings.spec.ts` — a TA's list and mailto links, logging an attended meeting
  with two comments, a rating and a PNG, then an absence, Email absentees, another TA reading the history but not
  editing, an admin re-mapping a group, filtering and exporting (the xlsx is read back). Screens:
  `docs/screens/meetings-*` (1440 and 1024, light and dark).
- **Review (code-reviewer and security-reviewer: no critical/high), fixed with tests that fail without the fix:**
  - MEDIUM: a sync that saw groups but nobody in them wiped every group's members; now ignored.
  - MEDIUM: a failed write of a later attachment left the earlier ones on disk; all are removed.
  - MEDIUM: a lecturer who is the only app user in every group took all of them; the group's name now wins.
  - MEDIUM: the export prefixed text starting with `=`/`-` with `'`, which Excel shows literally; exceljs writes
    strings as text, so values are written as typed.
  - MEDIUM (security): uploads read up to ~100 MB into memory with no limit on parallel posts; a declared size over
    the cap is refused before reading, and each user has one meeting save at a time (429).
  - MEDIUM (security): automatic group matches changed who sees a group without a trace; now audited.
  - LOW: the attachment count is checked again inside the transaction; file removal after a delete is best effort;
    a TA gets the same refusal for an unknown student id as for another group's student.
  - Kept as decided: the current TA sees earlier TAs' notes (asked for); "not met in 7 days" counts a meeting with any
    TA; the deleted meeting's comments stay in the admin-only audit log.
  - Noted, not changed (pre-existing): `src/proxy.ts` puts the app CSP on every response, replacing the `sandbox` CSP
    the review file route sets.


## 2026-10-16 — S46 Publish from Review, TA-meeting markers, strict rotation, full grading history

- **Asked (user):** "once the reviewer approves the grades then they are not being published on the moodle"; a marker
  on the Overview "if the students have attended the meetings or not with the score and the TA name (different icon
  and color)", the same in Review, and "a toggle switch so … only students who have attended the sessions" are
  published; later "set the threshold for score in TA sessions so those students who are less than that threshold
  will not [be published]"; a student allocated (not yet graded) to a grader on Task 4.1 was given to the same grader
  on 4.2; My queue → History "only showing till task 3.1", and should look professional.
- **Found:** approval never sent anything to Moodle, and the separate Tasks → Publish page had never been run (live
  database, read-only: 49 approved grades on Task 4.1, 11 on 4.2, no publish log rows). `priorGradings` read grades,
  Done marks and imported rows but not plain allocations. The history read only imported responses-sheet rows.
- **Decided with the user:** Publish moves into Review (tick or untick any student, non-attendees flagged red, the
  switch and the minimum rating on that tab); a meeting counts for a task only when logged for it; publishing relies
  only on a working Moodle connection (the reviewer's, else any connected admin's); the previous task's grader is never
  repeated unless nobody else can take the student, and before the deadline such a student waits.
- **Built:**
  - `lib/meetings/marks.ts`: one light query per course; the latest attended meeting for the task gives rating and
    TA, else the latest absence. Shown in magenta (new `--status-meeting` tokens, AA in both themes) with calendar
    icons on the Overview (plus a TA-meeting filter and legend), the Review list (new column) and the review
    workspace header, admins only.
  - Review → **Publish** tab (badge: approved grades never sent): one task at a time, every Ready/Changed student
    ticked, select all/none, TA meeting column, red flag for students who would go out without an attended meeting
    or below the minimum rating. **Only students who attended a TA meeting** (per course, migration 0033) holds them
    (`no_meeting`), and **with a TA rating of at least N/10** holds lower or unrated ones (`low_meeting_score`).
    Already-published unchanged students stay Published. Reviewer only; audited. The Review list flags the same
    students. Tasks → Publish redirects to the tab.
  - Publishing uses the reviewer's Moodle connection, else another connected active admin's (those able to call
    `mod_assign_save_grade` first); the tab and the result name the account; the audit records it. An account Moodle
    refuses (expired or no right) stops the run without failing the student, is marked expired when the token is, and
    the next account sends the rest. A score changed since the page loaded is not sent.
  - Rotation: earlier-task allocations count as `assigned` priors (not when someone already graded the student on that
    task); a previous-task pair costs more than any imbalance, so it is used only when no other grader can take the
    student, and with hold-back caps the student waits; the distribution pass runs tasks in course order. Wording
    says "assigned … (not graded yet)" where nothing was graded.
  - History: app grades (with review state and published), workbook Done marks and sheet/upload rows, deduped per
    task and student; each task on its own scale. Redesigned `/queue/history`: KPI strip, four inline-SVG charts in an
    OriginPro style (boxed axes, inward major and minor ticks, takeaway titles, sr-only tables): gradings per task by
    review state, score strip, per-task histograms, gradings per Tallinn week; the table filters by review state and
    source and expands app rows to the comment, adjustments and a link to the grade.
- **Review (code-reviewer ×2, security-reviewer; no critical), fixed with tests:**
  - MEDIUM (security): a non-reviewer admin's publish post read the assignment with another admin's token before
    being refused; the reviewer is checked first.
  - HIGH: an account refused during the saves turned every student into a failure and never fell back; now the run
    stops and the next account continues. MEDIUM: a permission error on the first account aborted the fallback;
    a stale page could send a re-approved, different score; the current holder of a student graded by someone else
    counted as "assigned".
  - MEDIUM: an older imported row stretched a task graded out of 10 to a 0–100 axis. LOW: point medians rounded,
    case-sensitive code search.
  - Noted, not changed: with the strict rule a split can be uneven (by design); history loads the course's grades
    per request (class-sized); a regraded app grade lists only the current grader; a Done mark follows the current
    allocation holder.

## 2026-10-20 — S47 Videos in the review's Media tab

- **Asked (user):** "Students will also provide the videos like in mkv or mp4 or any other format. So it should be
  able to play the videos as well in the screenshots section", and "change the name of the screenshots to something
  like media". Chosen: play natively, and convert with ffmpeg when installed.
- **Built:**
  - Submission entries `.mp4 .m4v .mov .webm .mkv .ogv .avi .wmv .flv .mpg .mpeg .3gp` are `video` (`.ts` stays
    TypeScript). The workspace tab **Media** (was Screenshots) lists videos, then screenshots; a video picked in the
    tree or from evidence opens there, highlighted; the full-sheet drawer and the code pane play it too.
  - `GET /review/<task>/<student>/video?path=…` streams the student's file with byte ranges (seeking), same access as
    the file route; a video inside the zip is inflated once (one at a time) to `.rosgrader/media/` of the version, at
    most 200 MB each and 1 GB per version, removed with the version by the daily cleanup. `fileResponse` is shared with
    rubric media.
  - The player tries the original when `canPlayType` allows, and otherwise (or on a decode error) POSTs for a playable
    copy, polling while it is made. `lib/files/video-convert`: ffprobe reads the container and codecs; only real
    containers are read (MP4/MOV, Matroska/WebM, AVI, ASF, FLV, Ogg, MPEG-PS/TS, each with its own demuxer,
    `-protocol_whitelist file`); 8-bit 4:2:0 H.264 and AAC/MP3 are copied, the rest re-encoded to H.264/AAC ≤ 1920 px;
    one conversion at a time (≤ 8 waiting), two threads, niced, 20 min at most; in the bsdtar sandbox (`sandboxWrap`,
    factored out of `sandboxArgv`), never unwrapped in production. Failures that depend on the file are remembered;
    a sandbox that doesn't start (checked once) or a busy server backs off 5 minutes. Without ffmpeg the player tries
    the original and then offers the download.
  - `deploy/install.sh` warns when ffmpeg is missing; runbooks (deploy-newpc "Videos in submissions", move-server) and
    CI install it. The e2e fake checker accepts multi-file submissions.
- **Review (code-reviewer, security-reviewer; no critical), fixed with tests:** unbounded disk from many inflated
  entries (per-version budget, one inflate at a time); ffmpeg could follow a playlist renamed `.mp4` to local files
  (container allowlist, forced demuxer, file-only protocol); two polls at once started two conversions, and the
  backoff clock started at enqueue time; the status GET started work (now a same-origin POST); transient I/O errors
  were remembered as permanent; 10-bit/4:4:4 H.264 was copied into an unplayable MP4; an audio copy refused with
  non-H.264 video was not retried; partial writes and writes still pending at close in the inflate; the 304 came
  before the copy was checked. Noted, not changed: a browser that plays the container but not its audio (AC3 in MKV)
  plays silently; Playwright's Chromium has no H.264, so the e2e checks MP4s by their bytes and an opt-in run in the
  installed Chrome (`SCREENSHOTS=1`) plays all three clips.

## 2026-11-03 — S51 Grades made with an older sheet version; fix wording in place

- **Asked (user):** graders graded some students with sheet vN, then the reviewer published vN+1 (fixed typos). The
  reviewer wants to accept those grades on vN, or send them back to be regraded on vN+1, and to fix the text of vN
  without pushing a new version.
- **Built:**
  - `grades.older_sheet` (migration 0034): `accepted` | `regrade` | null. `olderSheetNotice` reports both, and only an
    unaccepted one holds Publish ("needs re-score") and Approve all.
  - Reviewer: **Approve on v<n>** (`approveGrade` `keepOlderSheet`, also on an already-approved grade); **Edit**
    on an older-version grade saves on that version and accepts it; **Return…** offers **Regrade with the current
    sheet** (`returnGrade` `regrade`, note optional, first line added by the server). The grader's page then opens
    the assigned version with `regradeAnswers` (carried by `keyNorm`, invalid options dropped), and `saveGradeIn`
    refuses to keep the older version. **Approve all** can include grades held only for an older version
    (`acceptOlderSheet`). Re-score skips accepted grades and counts them.
  - **Fix wording** (`/admin/rubrics/<id>/wording`, `lib/rubrics/text-fix`): text-only correction of a published or
    frozen version in place. Ids, types, points, required, roles, media and answer keys must match. Relabelled options
    and columns keep `formerLabels` (the checker's old wording maps through `sheetUnits` aliases), and grades,
    history copies and drafts are relabelled. Identity lists are locked, archived courses refused, lint errors
    refused, and every change is audited in `rubric.text_fix`.

## 2026-11-12 — S52 Bonus parts capped at the maximum; only handed-in work is distributed; bold criteria

- **Asked (user):** some tasks have bonus parts, so the sheet can give more than Moodle's 100. The maximum is a
  threshold: 85 + 5 bonus = 90, 100 + 5 bonus = 100 (the user chose this over a separate bonus tab). Students who
  had extra time but never submitted were handed out to graders; only students with submissions should be. Criterion
  statements on the sheet should be bold so they stand apart from the options.
- **Built:**
  - `tasks.max_grade` (migration 0035) from `mod_assign_get_assignments.grade` at every sync (null for a scale, no
    grade, or not synced yet). `computeFinalScore` caps rubric + adjustments at it (`cappedAtMax`); overrides are
    taken as set. The score breakdown shows a "Task maximum" line.
  - `hasSubmittedWork`: only Moodle `submitted` counts. A `reopened` attempt (extra time given by reopening) waits for
    the student, and a `submitted` record with no files and no online text (`submissions.has_text`, read from the
    online-text plugin's `editorfields`) holds nothing. `eligibleForDistribution` and automatic distribution use it.
    Students handed out before this show **Nothing submitted** on the grader's queue and the allocation board.
  - Sheet criterion statements (question and grid-row labels) are semibold and wrap long words.
- **Noted, not changed:** grades already approved above the maximum now show their capped score and count as
  "changed after approval", so the reviewer approves them again. Before, they were blocked from publishing anyway.


## 2026-11-16 — S53 The total stays at 100; compulsory / bonus / total shown apart; bonus and comment fields highlighted; lost student comments recovered

- **Asked (user):** Task 6.2 showed 110 (bonus answered) although the cap is 100. Wherever a sheet with a bonus part
  is shown, the compulsory part, the bonus part and the total should be shown apart, also in the Submit summary.
  The Submit summary showed "—" for the comment. Bonus parts ("[Bonus] …") and the comment fields should stand out
  on the sheet in their own colours.
- **Found:** the final score was already capped (v1.12), but the sheet header, the Submit summary and the grades
  table showed the sheet's raw sum. The "—" was a data bug: the Task 6.1/6.2 sheets were imported with the comment
  field titled "Comments: reasons for losing points or else", which the import did not recognise as the comment to
  the student. Grades on those sheets stored no comment, so Moodle got the score without it.
- **Built:**
  - `SCORE_CEILING = 100` and `taskCap(moodleMax)`: no task counts more than 100, even with no Moodle maximum known.
  - `bonusKeys`/`scoreParts` (a section, question, grid or row whose title has the word "bonus"), `sheetTotals`
    (capped total plus the split), `loadScoreParts` (kept out of `loadScores`, which the nav badge calls).
    Shown in the sheet header, the Submit summary (with a note when the bonus was cut), the review page's score
    breakdown and the grades table's Rubric column.
  - Sheet zones: bonus parts are magenta, the comment fields cyan, each with a row tint, a left bar and a chip
    (Bonus / To the student / To the teachers). A grid titled as a bonus is one block with one chip. Light and dark.
  - `unitsOf` treats the only unmarked long text titled "comment" (not "teacher") as the comment to the student
    when no field has that role (exactly one candidate, else nothing is guessed).
  - `recoverStudentComments`, once when the database opens (like `settleLegacyApprovals`): copies the comment the
    grader wrote into grades that stored none and audits `grades.comments_recovered`. An approval of the comment-less
    text stays an approval (the reviewer saw the comment on the sheet); grades already in Moodle show as updates on
    the publish page, so publishing again sends the comments. Unreadable sheet versions are skipped and named in
    the audit entry (`unreadableVersions`).
- **Kept as decided in S52:** an admin's override is taken as set, and the cap applies after adjustments (a late
  penalty on a 108-point sheet still ends at 100: bonus fills lost points).
- **Live data seen (read-only, zen, v1.12.0):** 57 current grades on the three Task 6.x versions, 55 with a written
  comment, none stored; 19 of them published.
