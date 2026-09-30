# S6 brief — worker `rosgrader-s6-relay` (Opus, core) — TalTech Uni-ID login relay, Moodle identity, admin governance

**Goal (one line):** implement the real login: the user types their Uni-ID email + password into ROSGrader's
`/login`, a headless **Google Chrome** driven by Playwright performs the Microsoft SSO into TalTech Moodle,
relays the MFA step (number match / push approve / TOTP) back to the UI, captures the Moodle mobile web-service
token, resolves the Moodle identity, and hands it to S1's `admitIdentity` gate.

Runs as a **cloud session** against **synthetic** replicas of the login pages. The live test with real
credentials is done afterwards on the user's Mac by the supervisor (you never see or handle real credentials).

Read first: `docs/PROGRESS.md` (S1, S3 entries) → `docs/PLAN.md` §2 "Moodle", §3 rows "Login", "Admins & access",
"Grader profile", §6, §11 (first risk) → `apps/web/src/lib/auth/{types,gate,session,dev-provider}.ts` →
`apps/web/src/app/login/**` (the `LoginPanel` already has `credentials | mfa-number | push-wait | totp` states)
→ `apps/web/src/app/invite/**`.

## Facts (verified 2026-09-30)
- `https://moodle.taltech.ee` login providers: `auth/oidc/?source=loginpage` ("TalTech Uni-ID", Microsoft Entra)
  and TARA (ID-card / Mobile-ID / Smart-ID — **out of scope**). No Moodle-local passwords.
- Mobile web service enabled; `typeoflogin=2`; `launchurl=/admin/tool/mobile/launch.php`. The launch URL
  `…/admin/tool/mobile/launch.php?service=moodle_mobile_app&passport=<random>&urlscheme=moodlemobile`, once the
  browser holds a logged-in Moodle session, answers with an HTTP redirect whose `Location` is
  `moodlemobile://token=<base64>`; base64 decodes to `<md5(wwwroot + passport)>:::<wstoken>[:::<privatetoken>]`.
- MFA seen by the user: Microsoft Authenticator **number match** and **push approve**; handle **TOTP code** too.
- Production host: Ubuntu 24.04, Node 20.20, **Google Chrome 143 installed** (use Playwright `channel: 'chrome'`,
  never download bundled browsers in prod). The user's Mac also has Chrome (live test).

## Rules
- Cloud session, branch **`s6-relay`** from `main` (S1 + S3 are merged), draft PR `S6: Uni-ID relay`; no merge
  / push to main; conventional commits, no AI trailers.
- Allowed paths: `services/relay/**` (new Node/TS package), `apps/web/src/lib/auth/uniid/**`,
  `apps/web/src/app/login/**`, `apps/web/src/app/invite/**` (only to carry the invite token through the real
  login), `apps/web/e2e/relay*.spec.ts`, `docs/runbooks/**`. **S2 runs in parallel** in
  `apps/web/src/lib/{moodle,google,excel,files}` and may add migrations — do not touch those or
  `src/lib/db/**` (except the governance migration, item 6); do **not** add dependencies to `apps/web/package.json` (use `fetch`) to avoid lock conflicts.
- **Credentials:** the password lives only in memory for one attempt; never logged, never persisted, never in
  error messages, traces, screenshots or test fixtures; Playwright tracing/video/screenshots **off** in relay
  code paths; the browser context is closed at the end of every attempt (success or failure).
- TDD; no network in tests (synthetic pages served locally); Node 20-compatible; files < 800 lines.
- Next.js 16: read `apps/web/node_modules/next/dist/docs/` before writing route handlers / streaming.

## Deliverables
1. **`services/relay/`** — small Node 20 TS service (Fastify or node:http), binds **127.0.0.1** only, shared
   secret header (`RELAY_SHARED_SECRET`) required on every call from the web app. API:
   - `POST /attempts {email, password}` → `{attemptId}`; `GET /attempts/:id` (or SSE `/attempts/:id/events`)
     → state: `starting | credentials_sent | mfa_number {number} | push_wait | totp_required | done {token,
     privateToken?} | error {code, message}`; `POST /attempts/:id/totp {code}`; `DELETE /attempts/:id`.
   - Driver (`src/driver.ts`) as an explicit **state machine** over page detection (by stable Microsoft ids /
     names / text: email field `input[type=email]`/`#i0116`, next `#idSIButton9`, password `#i0118`, number
     match display `#idRichContext_DisplaySign`, push wait "Approve sign in request", TOTP `#idTxtBx_SAOTCC_OTC`,
     "Stay signed in?" → **No**, wrong password `#passwordError`, account picker, "More information required",
     conditional-access / blocked pages) → map each to a state or a typed error (`bad_credentials`,
     `mfa_denied`, `mfa_timeout`, `unsupported_mfa`, `interaction_required`, `moodle_error`, `timeout`).
     Keep selectors in one table (`src/selectors.ts`) so they're easy to patch after the live test.
   - Flow: new incognito context → `https://moodle.taltech.ee/auth/oidc/?source=loginpage` → Microsoft login
     → back on Moodle (logged in) → request the launch URL with a fresh random `passport` and capture the
     `moodlemobile://token=` from the redirect (`page.on('response')` 3xx `location`, or
     `route`/`request` interception — whichever is reliable; document why) → decode + verify the md5 against
     `wwwroot + passport` → `done`.
   - Limits: 3 min per attempt, max 2 concurrent attempts, per-email and global rate limit (e.g. 5/15 min),
     human-like small delays, `channel: 'chrome'` configurable via `RELAY_BROWSER_CHANNEL` (tests may use
     Playwright's chromium).
   - Tests: synthetic replicas of each Microsoft/Moodle page (tiny static HTML with the same ids/text) served by
     a local test server + a fake Moodle launch endpoint that 303s to `moodlemobile://token=…`; cover happy
     paths for number-match / push / TOTP, wrong password, MFA denied/timeout, unexpected page, token md5
     mismatch, attempt timeout, secret header missing, password absent from all logs (spy the logger).
2. **Identity resolution** `apps/web/src/lib/auth/uniid/`:
   - `moodle-identity.ts`: with the token call `core_webservice_get_site_info` (userid, username, fullname,
     functions list) and `core_user_get_users_by_field` (field=id, values[0]=userid) for **email**; build
     `VerifiedIdentity` (email = Moodle profile email, lower-cased; S1's gate binds `moodleUserId`).
   - `relay-provider.ts`: `UniIdRelayProvider implements IdentityProvider` talking to the relay; on `done`,
     resolves identity, calls `admitIdentity(identity, inviteToken?)`, stores the token encrypted (S1 crypto),
     creates the session.
   - Capability report stored per user (which of the needed WS functions are available: `mod_assign_get_*`,
     `core_enrol_get_enrolled_users`, `mod_assign_save_grade`, …) so admins see missing capabilities.
3. **Login UI wiring** (`/login`, `/invite/[token]`): real flow behind `ROSGRADER_LOGIN_MODE=relay` (dev stub
   stays for `dev`); states rendered with the existing `LoginPanel` (big number for number-match, "Approve in
   Authenticator" with countdown, TOTP input), cancel, clear error copy per error code, never echo the password;
   rate-limit messages; the invite token survives the whole flow.
4. **Fallback (manual token handoff)** for when Microsoft changes the page: `/login/manual` explains how to open
   the launch URL in their own browser and paste the resulting `moodlemobile://token=…` link (browser shows it in
   the "open app?" prompt / devtools); the app decodes + verifies it and continues through the same gate.
   Admin setting to enable/disable.
5. **Live-test tooling for the supervisor** (not run by you): `services/relay/scripts/probe.ts` — given a token
   from env, print **only** capability info, course 37892 participant count, number of students with a non-empty
   `idnumber` (count only, never values), assignment names + due dates. `docs/runbooks/uniid-live-test.md`: exact
   steps to run web + relay locally on a Mac with Chrome and do a real login.
6. **Admin governance** (PLAN §3 "Admin governance") in `apps/web/src/lib/auth/governance.ts` +
   `users.ts` changes + additive migration (`users.admin_since`, backfilled from createdAt for existing admins;
   `admin_removal_proposals`; `admin_removal_votes`):
   - `changeRole`/`setActive` on an **admin target** by another admin → refused unless (a) exactly 2 active
     admins and the actor is the senior (earliest `adminSince`), or (b) it's executing a **passed proposal**.
   - `proposeAdminRemoval(target, action remove|demote)`, `voteOnProposal(yes|no)`, `cancelProposal` (proposer),
     automatic resolution: passes when yes ≥ max(2, floor(eligible/2)+1) where eligible = active admins except the
     target; rejected when that becomes impossible; expires after 7 days (checked on read + on every vote). On pass,
     apply the action in the same transaction (revoke the target's unused invites, kill sessions — reuse S1 logic),
     honour the last-admin rule. One open proposal per target. Target cannot vote; admins deactivated meanwhile
     lose their vote.
   - `stepDown(actor)` (admin → grader, or deactivate self) unless last admin. Graders: any admin may deactivate
     (unchanged). `adminSince` set on promotion, cleared on demotion.
   - Every step audited; `openProposalsForBanner()` for the UI.
   - Minimal UI in `apps/web/src/app/admin/users/**` + a banner component in `src/components/governance/**`:
     "Propose removal", vote buttons, status, banner shown to all admins while a proposal is open.
   - Tests: 1/2/3/4/5-admin scenarios (senior direct removal with 2; junior refused with 2; majority math with
     3–5; target can't vote; expiry; cancel; concurrent votes; last-admin rule; step down).
   - **Migration numbering:** S2 runs in parallel and owns numbering. Before your final push, `git fetch` — if S2
     is merged to main, rebase onto main and regenerate your migration with drizzle-kit so numbers don't collide.
   Allowed paths for this item additionally: `apps/web/src/lib/auth/**`, `apps/web/src/lib/db/**` (additive
   migration only), `apps/web/src/app/admin/users/**`, `apps/web/src/components/governance/**`.
7. `docs/runbooks/relay-ops.md`: env vars, systemd unit sketch (S7), how to patch selectors, known failure modes.

## Definition of Done (paste in the PR)
`services/relay`: `npm run lint` · `npx tsc --noEmit` · `npm test`. `apps/web`: `npm run lint` ·
`npm run typecheck` · `npm test` · `npm run build` · `npm run test:e2e` (relay e2e uses the synthetic pages).
Headline: state-machine coverage table (page → state/error → test name); proof that the password never appears
in logs (test name).

## Reply
Draft PR description: DoD outputs, the coverage table, env vars, deviations/skips and why, questions for the
supervisor (e.g. selectors you are unsure about — they'll be checked in the live test).
