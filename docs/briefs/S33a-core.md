# S33a brief — worker `rosgrader-s33a-core` (Opus, medium) — password sign-in, authenticator two-step, invite clean-up: logic, data, mail

**Goal (one line):** build the server-side half of S33. That covers the DB migration, password hashing and policy,
password sign-in with an optional TOTP second step, invite acceptance with a password, password set-up/reset links,
invite delete/clear/bulk resend, the Moodle-connect binding relaxation, and mail templates. All of it is unit-tested,
behind the **contract** below that S33b (pages and e2e) builds against **at the same time, in the same worktree**.

## Read first (in order)
1. `docs/briefs/S33-password-signin.md`: the approved design. "What people will see", "Design" and "Audit events"
   are binding.
2. `docs/PLAN.md` §3 rows "Admins & access", "Admin governance", "Email", "Safe mode", "Sign in with Microsoft".
3. The code you extend:
   - `apps/web/src/lib/auth/{gate,invites,session,server,cookie,authorize,admin-rules,users,types}.ts`
   - `src/lib/auth/uniid/{client-limit,attempt-cookie,start,precheck}.ts`
   - `src/lib/moodle/access/connections.ts`
   - `src/lib/mail/{templates,outbox}.ts`
   - `src/lib/crypto.ts`
   - `src/lib/db/{schema,db}.ts`
   - `src/lib/db/migrations.test.ts`
   - `src/test/helpers.ts`
   - `src/proxy.ts`
   - `next.config.ts`
4. `node_modules/next/dist/docs/` for any Next 16 API you touch (`cookies()` is async).

## Rules
- Worktree `/Volumes/PortableSSD/Projects/IAS0220_grading-s33` (branch `s33-password-signin`); run commands from
  `apps/web`. Node is the system `node` (v24). `node_modules` are installed.
- **Allowed paths:**
  - `apps/web/src/lib/**`
  - `apps/web/drizzle/**`
  - `apps/web/src/proxy.ts`
  - `apps/web/next.config.ts`
  - `apps/web/package.json` + `apps/web/package-lock.json`
  - `apps/web/.env.example`
  - `apps/web/src/test/**`
  - `docs/runbooks/sign-in.md`
- **Never touch:**
  - `apps/web/src/app/**`, `src/components/**`, `e2e/**` (S33b owns them and is editing them right now)
  - `docs/PLAN.md` and `docs/PROGRESS.md`
- **One install allowed:** `npm install uqr@0.1.3 --save-exact` (MIT, zero deps; QR matrix). Nothing else. TOTP is
  written in-repo on `node:crypto` `createHmac` (no otp library).
- TDD: write the test, see it fail, then implement. No network in tests. Use synthetic data only (`@example.test`).
  Files must stay under 800 lines; aim for under 300.
- **No Prettier, ever** (the repo has none; it reflows ~40 files). Format by hand like the surrounding code (wide
  lines, ~160–200 chars). Run only `npx eslint` and `npx tsc`.
- Migration: `npm run db:generate` from a new `src/lib/db/schema-auth.ts` (re-exported at the bottom of
  `schema.ts`). Name it `0026_s33_password_signin`. Hand-add the `purpose` CHECK as in 0020. Append the tag to the
  hard-coded list in `migrations.test.ts`, and add an "0026 on an existing 0025 database" test. The journal `when`
  must increase.
- **Do not commit, merge or push.** If you fork subagents, give each a narrow brief (files plus task). They report
  only to you, and you re-verify their work. They never message the supervisor and never edit docs/PLAN.md or
  docs/PROGRESS.md.

## Step 1 — the contract (do this FIRST, within ~20 min, then tell the supervisor)
Create every export below with these exact names and types. The bodies may throw `new Error("S33a: not implemented")`
until filled in. S33b imports these while you work, so do not rename. If a signature must change, message the
supervisor first. Every function takes `now: Date = new Date()` last where time matters. `Db` is from `@/lib/db/db`;
`Reader = Pick<Db, "select">`; `Actor` comes from `@/lib/auth/types`. Business-rule refusals throw
`DomainError(code, userMessage)` (`@/lib/auth/types`). The UI shows `.message`, so make messages short, plain and
user-facing.

| Module | Exports |
|---|---|
| `@/lib/db/schema` | `AUTH_METHODS` includes `"password"`. New tables `userPasswords`, `userTotp`, `passwordTokens` (+ inferred types), from `schema-auth.ts` |
| `@/lib/auth/taltech` | `taltechSignInEnabled(env = process.env): boolean`, true only when `ROSGRADER_TALTECH_SIGNIN === "1"` |
| `@/lib/auth/server` | **add** `currentSessionToken(): Promise<string \| null>` (the raw rg_session cookie value) |
| `@/lib/auth/password/policy` | `PASSWORD_MIN = 12`, `PASSWORD_MAX = 128`, `passwordProblem(password: string, who: { email: string; fullName?: string \| null }): string \| null` (null = acceptable, else the user message) |
| `@/lib/auth/password/accounts` | `type PasswordSignIn = { ok: true; userId: number; twoStep: boolean; fingerprint: string } \| { ok: false; reason: "invalid" \| "rate_limited"; retryAfterSec?: number }`; `signInWithPassword(db: Db, input: { login: string; password: string; clientKey: string }, now?): Promise<PasswordSignIn>`; `hasPassword(db: Reader, userId: number): boolean`; `createPassword(db: Db, actor: Actor, password: string, now?): Promise<void>`; `changePassword(db: Db, actor: Actor, input: { current: string; next: string; keepSessionToken: string \| null }, now?): Promise<void>`; `signInStatus(db: Reader, userIds: readonly number[]): Map<number, { password: boolean; twoStep: boolean }>`; `usersWithoutPassword(db: Reader): number` (active users) |
| `@/lib/auth/password/step-cookie` | `interface PendingTwoStep { userId: number; fingerprint: string; next?: string }`; `stepCookieName()`, `stepCookieOptions()`, `stepCookieDeletion()`, `sealStep(p: PendingTwoStep, now = Date.now()): string`, `openStep(value: string \| undefined, now = Date.now()): PendingTwoStep \| null` (5-minute life; copy the `uniid/attempt-cookie.ts` pattern, cookie `rg_2fa`) |
| `@/lib/auth/totp/totp` | `generateSecret(): string` (base32, 20 bytes); `totpCode(secretBase32: string, at: Date): string`; `verifyTotp(secretBase32: string, code: string, at: Date, lastUsedStep: number \| null): number \| null` (the matched step or null; window ±1; refuses steps ≤ lastUsedStep); `otpauthUri(secretBase32: string, accountEmail: string): string` (issuer "ROSGrader"); `groupSecret(secretBase32: string): string` ("ABCD EFGH …") |
| `@/lib/auth/totp/store` | `interface TwoStepSetup { secret: string; uri: string; qr: boolean[][] }` (secret grouped; qr = `uqr` `encode(uri).data`); `twoStepEnabled(db: Reader, userId: number): boolean`; `beginTwoStepSetup(db: Db, actor: Actor, input: { password?: string }, now?): Promise<TwoStepSetup>`; `confirmTwoStepSetup(db: Db, actor: Actor, code: string, now?): { ok: true } \| { ok: false; reason: "wrong_code" \| "no_setup" \| "rate_limited" }`; `disableTwoStep(db: Db, actor: Actor, password: string, now?): Promise<void>`; `adminResetTwoStep(db: Db, actor: Actor, userId: number, now?): void`; `type TwoStepSignIn = { ok: true; userId: number } \| { ok: false; reason: "wrong_code" \| "expired" \| "rate_limited"; retryAfterSec?: number }`; `completeTwoStepSignIn(db: Db, pending: PendingTwoStep, code: string, now?): TwoStepSignIn` |
| `@/lib/auth/password/links` | `type LinkPurpose = "setup" \| "reset"`; `type LinkPreview = { status: "ok"; purpose: LinkPurpose; email: string; fullName: string; expiresAt: Date } \| { status: "used" \| "expired" \| "unknown" }`; `previewPasswordLink(db: Reader, token: string, now?): LinkPreview`; `type UseLinkResult = { ok: true; userId: number; purpose: LinkPurpose; twoStep: boolean } \| { ok: false; reason: "used" \| "expired" \| "unknown" }`; `usePasswordLink(db: Db, token: string, password: string, now?): Promise<UseLinkResult>`; `requestPasswordReset(db: Db, input: { login: string; clientKey: string }, now?): Promise<void>` (never reveals whether the account exists); `sendPasswordLink(db: Db, actor: Actor, userId: number, now?): void`; `sendSetupLinksToAll(db: Db, actor: Actor, now?): { sent: number }` |
| `@/lib/auth/invites-accept` | `type AcceptResult = { ok: true; userId: number } \| { ok: false; reason: "unknown" \| "used" \| "expired" \| "revoked" \| "no_email" \| "already_a_user" }`; `acceptInvite(db: Db, token: string, input: { fullName: string; password: string }, now?): Promise<AcceptResult>` (a weak password or bad name → DomainError) |
| `@/lib/auth/invites` | **extend** `previewInvite` with `suggestedName: string \| null` (the linked pending grader's Excel name). **Add** `deleteInvite(db: Db, actor: Actor, inviteId: number, now?): void` (revoked or expired only; otherwise DomainError `invite_active` / `invite_used`); `clearFinishedInvites(db: Db, actor: Actor, now?): number`; `resendPendingInvites(db: Db, actor: Actor, courseName: string \| null, now?): { sent: number; unbound: number }`; `pendingInviteSummary(db: Reader, now?): { bound: number; unbound: number }`. **Change** `createInvite`: the email is required (DomainError `email_required`, "Enter the person's email address.") and `assertNoAccountFor` applies to every invite |
| `@/lib/auth/uniid/start` | `StartInput.connect` gains `unbound?: boolean`. When true, any typed email may start a connect attempt (binding is decided in `saveConnection`) |

## Step 2+ — implement (in this order; each with tests first)
1. **Schema + migration 0026**: `user_passwords`, `user_totp`, `password_tokens`, as in the design.
2. **hash.ts** (`lib/auth/password/hash.ts`, internal):
   - async `scrypt` with N=2^17, r=8, p=1, `maxmem: 256 * 1024 * 1024`, 16-byte salt, 32-byte key
   - stored as `scrypt$17$8$1$<b64url salt>$<b64url hash>`
   - `verifyPassword` uses `timingSafeEqual` and returns false on a malformed string
   - a lazily computed dummy hash is verified when the user doesn't exist or has no password, so failures take as long
     as successes
   - the fingerprint for the step cookie is `sha256(hash).slice(0, 16)`
3. **policy.ts.**
4. **Limits** (`lib/auth/password/limits.ts`): `ClientLimiter` singletons on `globalThis`, as in `uniid/client-limit.ts`.
   - sign-in: 20 per client key and 10 per normalised login, per 15 min
   - code: 5 per userId per 5 min
   - forgot: 5 per client and 3 per login, per hour
   - setup confirm: 10 per user per 15 min
5. **accounts.ts**: `findSignInUser` matches `lower(email) = login` first, else `lower(username) = login` only when
   exactly one user matches. Only active users.
   - `signInWithPassword` returns the same `{ ok: false, reason: "invalid" }` for an unknown login, an inactive user,
     no password, or a wrong password. It always runs one scrypt verify.
   - Audit `login.password` with `{ result }`. On failure the target is `login:<sha256(login).slice(0,12)>`, never the
     typed text.
   - It updates `lastLoginAt` only on full success: no second step, or after `completeTwoStepSignIn`.
   - `createPassword` refuses `password_exists`. `changePassword` checks the current password (`wrong_password`)
     and refuses the same password (`same_password`). It deletes every session of the user except
     `sha256(keepSessionToken)`.
   - Both send a `security_notice` mail.
6. **step-cookie + `completeTwoStepSignIn`**: the user is still active, two-step is still on, and the fingerprint
   equals the current hash's (a password change in between invalidates the cookie). Apply the code limiter. The
   atomic `UPDATE user_totp SET last_used_step = ? WHERE user_id = ? AND (last_used_step IS NULL OR last_used_step
   < ?)` must change exactly 1 row.
7. **invites-accept.ts**: call `passwordProblem` first and hash **before** the transaction (better-sqlite3 transactions
   are sync). Then one IMMEDIATE transaction:
   - `checkInvite(tx, token, [normalizeEmail(boundEmail)], now)` from `gate.ts`; map its reasons to `AcceptResult`
   - no bound email → `no_email`
   - an existing user with that email or username → `already_a_user`
   - insert the user with email = username = boundEmail, `fullName` (trimmed, 2–100 chars), role, `invitedBy`,
     `emailVouched: true`, `adminSince` for admins, `moodleUserId: null`, `createdAt`, and `lastLoginAt`
   - insert `user_passwords`
   - the exported `claimInvite` (export it from gate.ts if needed; keep its behaviour). It handles the pending-grader
     history claim, `noteAccountEmail` and `invite_accepted`.
   - A `TransactionRollbackError` → `{ ok: false, reason: "used" }`.
8. **links.ts**: the token is `randomToken(32)`; only `sha256` is stored.
   - setup lasts 7 days; a self-service reset lasts 1 hour; an admin-sent link lasts 7 days and is a reset if the user
     has a password, otherwise setup
   - issuing a link marks the user's older unused tokens used (`used_at = now`)
   - `usePasswordLink`: policy check → hash → IMMEDIATE transaction (claim with `WHERE used_at IS NULL AND expires_at
     > now`, user active, set password, `destroyUserSessions`) → audit `password.reset` or `password.create`
   - `requestPasswordReset`: applies both forgot limiters silently; only an active user found by `findSignInUser` gets
     mail
   - `sendPasswordLink`: admin only (`assertAdmin`); target active
   - `sendSetupLinksToAll`: active users with no password, excluding the actor; audit `password.links_bulk {count}`
   - mail goes through `enqueueMail`, then the caller kicks the worker; check how `createEmailedInvite` does it
9. **totp/totp.ts** (RFC 6238; test with the Appendix B SHA-1 vectors, seed `12345678901234567890` → 8 digits at the
   listed times, plus 6-digit truncation) and **totp/store.ts**:
   - begin keeps `pending_enc_secret` (`encrypt()`). It needs a password set (`no_password`), and the current
     password when two-step is already on (`wrong_password`).
   - confirm moves pending to active, sets `enabled_at`, and sets `last_used_step` to the confirming step. Audit
     `twostep.enable` or `twostep.change`, plus a security notice.
   - `disableTwoStep` checks the password. `adminResetTwoStep`:
     - `assertAdmin`
     - target ≠ actor (`self`, "Use Profile to change your own two-step.")
     - target grader → any admin; target admin → only the senior admin (`activeAdmins` order in `admin-rules.ts`),
       else `not_allowed`
     - audit `twostep.admin_reset`
     - security notice to the target
10. **invites.ts changes** as in the contract. Deleting removes only the `invites` row; the audit keeps the history
    (`invite.delete`, `invite.clear {count}`, `invite.resend_bulk {sent, unbound}`). `resendPendingInvites` reuses
    `resendInvite` per bound pending invite.
11. **Moodle connect binding** (`lib/moodle/access/connections.ts` `saveConnection`): when `user.moodleUserId ===
    null` **and** `user.msOid === null`, skip the "same person" email/username match (the first Moodle account
    connected gets bound). The taken/held checks and every later reconnect keep today's rules. Add the `start.ts`
    `unbound` flag. Test both.
12. **Mail** (`lib/mail/templates.ts`):
    - `invite` gains an optional `email`. The text becomes "Open the link to create your password. You'll sign in with
      <email>.", and "TalTech Uni-ID" is gone.
    - New `password_link` `{ link, purpose: "setup" | "reset", email, expiresAt, actorName: string | null }`. Setup
      text: "ROSGrader now uses your email and a password. Create yours: … You'll sign in with <email>."
    - New `security_notice` `{ event: "password_created" | "password_changed" | "twostep_on" | "twostep_off" |
      "twostep_reset", actorName: string | null, link }`
    - `redactTokens` (`outbox.ts:102`) also hides `/password/<token>`. Template tests cover all three.
13. **proxy.ts**: add `"/password/"` to `PUBLIC_PREFIXES`. **next.config.ts**: `Referrer-Policy: no-referrer` for
    `/password/:path*`.
14. `.env.example`: document `ROSGRADER_TALTECH_SIGNIN` ("1 = also show the old TalTech Uni-ID sign-in for people;
    emergency/bootstrap only; Moodle connection does not need it").
15. `docs/runbooks/sign-in.md`: what users do (accept invite, forgot password, two-step), what admins do (move to
    passwords card, send link, reset two-step, delete invites), recovery (a lost phone → an admin resets; the last
    admin → `ROSGRADER_TALTECH_SIGNIN=1` in `~/.config/rosgrader/env` + restart, then Profile), and safe-mode note.

## Definition of Done (run from `apps/web`, paste the output)
- `npx vitest run src/lib src/test` → all green. Report the count and list your new test files.
- `npm run lint` → 0 problems in your paths. S33b may still have work in progress in `src/app`; report its errors
  separately and do not fix them.
- `npm run typecheck`, with the same separation.
- `git status --short` → only your allowed paths (plus S33b's).
- `wc -l` of every new file.
- A headline check: write a tiny vitest that times one `hashPassword` and one failed sign-in for an unknown user and
  for a wrong password. Report the ms values; they should be close.

## Reply
To **`email-password-signin-auth-app`** (the supervisor) via SendMessage:
1. right after Step 1: "contract ready" plus any deviation
2. at the end: the DoD outputs, the files, and anything skipped and why

Keep reports compact; no code dumps.

## Design-review findings (binding; these override the steps above where they differ)
1. **scrypt memory:** the web unit has `MemoryMax=2G`, so use **N=2^15, r=8, p=3** (32 MiB; an OWASP-equivalent
   setting).
   - Store as `scrypt$15$8$3$…`, with `maxmem: 64 * 1024 * 1024`.
   - Allow at most **2 hashes at a time** (an in-process semaphore). Other requests queue.
   - Rate limiters run **before** any hash.
   - `verifyPassword` parses the parameters from the stored string. Re-hash on a successful sign-in when they differ
     from the current ones.
2. **Step cookie:** the sealed payload carries `kind: "2fa"`, and `openStep` refuses anything else (`rg_uniid` is
   sealed with the same key). The code-attempt limit is per userId on the server, never counted in the cookie.
3. **Accounts are unique across email and username:**
   - New users get `username = normalised email`.
   - `assertNoAccountFor` (all invites) and `acceptInvite` refuse when an existing user has that value as
     `lower(email)` **or** `lower(username)`.
   - Password links and security notices always go to the stored `users.email`, never to the typed login.
4. **Transactions:** hash first, then an IMMEDIATE transaction that re-checks state:
   - the invite is still pending
   - the token is still unused and unexpired
   - the user is still active
   - for `changePassword`, `set_at` is unchanged
   Catch `TransactionRollbackError` from `claimInvite`.
5. **Recovery on deactivated users:** `sendPasswordLink`, `adminResetTwoStep`, `usePasswordLink` and
   `requestPasswordReset` refuse or ignore inactive users.
6. **Admin two-step reset of an admin** (senior admin only): also email every other active admin, following the
   `notifyUpnSet` pattern in `lib/mail/notify.ts`, then audit.
7. **`beginTwoStepSetup` password rule:**
   - The password is required when two-step is already on.
   - When it is off, the password is also required unless `user_passwords.set_at` is within the last 15 minutes.
     That window is the /welcome step right after the password was created.
   - If the password is required but missing or wrong, throw `DomainError("password_required" | "wrong_password")`.
8. **Sessions:** add `destroyOtherSessions(db, userId, keepTokenHash)` to `lib/auth/session.ts`. Every password
   creation (invite, link, Profile) sends a `security_notice`.
9. **Contract additions** (in `@/lib/auth/server`): `currentAuthMethod(): Promise<AuthMethod | null>`, the auth method
   of the current session. Extend `lookupSession` to return it. S33b uses it to hide the "create your password" banner
   for `dev` sessions, so screenshot specs don't change.
10. **`deleteInvite` / `clearFinishedInvites`:** decide revoked/expired **inside** the transaction, and only delete rows
    that are revoked or expired at `now`. Cancel still-queued invite mail (`cancelQueuedMail`) where it can be found.
11. **`requestPasswordReset`** takes at least ~400 ms (+ jitter), whether or not the account exists, as
    `settleAfter` does in `app/login/relay/route.ts`.
12. **Housekeeping:** in the existing daily cleanup (`lib/retention/run.ts`), delete `password_tokens` that are used or
    expired more than 7 days ago, and clear `pending_enc_secret` older than 1 day. (Store a `pending_at` column for
    that.)
13. **Not changing:** safe mode still suppresses account mail to non-allowlisted addresses (existing behaviour; the
    app is live). Publishing keeps using the reviewer's own Moodle connection. The full name is trimmed and 2–100
    characters long.
14. **Runbook:** note that `ROSGRADER_SECRET_KEY` now also protects authenticator secrets; losing it means everyone
    re-adds two-step.

## User addition (2026-10-05): people choose their own name
The name a person types is the name the app uses everywhere (`users.full_name`: attribution, notifications, admin
lists).
- **Contract addition** in `@/lib/auth/users`: `updateFullName(db: Db, actor: Actor, fullName: string, now?: Date):
  void`.
  - The actor changes only their own name.
  - Trim it and collapse inner whitespace; it must be 2–100 characters, otherwise `DomainError("invalid_name",
    "Enter your name (2–100 characters).")`.
  - No change → no-op; otherwise audit `user.name` `{ from, to }`.
- **Sign-in must no longer overwrite the name.** `gate.ts` `loginFields` refreshes `fullName` from Moodle on every
  Uni-ID login (only reachable with the TalTech flag or dev login). Change it so `fullName` is set only when the user
  row is created, and update the affected gate tests.
- `acceptInvite` already takes `fullName`, and the same validation applies (share one helper).

## User addition (2026-10-05): keep the Moodle connection intact
Context: admins rarely open the app, while graders use it every day. Until now every admin Uni-ID sign-in quietly
renewed that admin's Moodle token. With password sign-in that renewal is gone, so the app must watch the connection
and get an admin to reconnect **before** graders are blocked. Nothing can renew a token without a human: we never
store Uni-ID passwords, and MFA is needed.
1. **`lib/moodle/access/watch.ts`**: `checkMoodleConnections(db, deps, now): Promise<{ checked: number; expired:
   number; ok: number }>`.
   - For every `status = "ok"` connection of an active admin, call `core_webservice_get_site_info` with its token,
     through the existing Moodle client and its error classes.
   - Success → `markAccessOk`.
   - An **auth error** (invalid or expired token, access exception: reuse the classification `sync.ts` uses) →
     `markAccessExpired`.
   - A network or timeout error → no change, logged once.
   - `deps` injects the client for tests.
   - Add `ensureMoodleWatchScheduler()`: every 6 h plus once 2 minutes after start, `unref`'d, kept on `globalThis`,
     and off when `ROSGRADER_MOODLE_WATCH_SCHEDULE === "0"`. It never runs when safe-mode config forbids reads? No:
     reads are allowed in safe mode, so the watch runs in both modes.
2. **Expiry alert on the transition only:** `markAccessExpired` returns whether the status changed from ok to expired.
   On that transition, wherever it happens (watch, `sync.ts`, publish):
   - **the owner** gets an in-app notification and an email: "Your Moodle connection expired — reconnect", with a link
     to `${baseUrl}/admin/moodle`
   - if **no usable connection is left for any active course** (`serviceAccess` is null), **every active admin** gets
     "Moodle sync has stopped for all graders — one admin needs to reconnect", in-app + email
   - These mails are mandatory for admins (like governance mails; not opt-out). Add a mail template `moodle_access`
     `{ kind: "expired" | "stopped" | "reminder" | "aging", link, connectedAt?: iso }` and the notification kind(s)
     needed in `lib/db/notify-kinds.ts` + `lib/notify/**`. App-only rendering for the bell, with email sent through
     the outbox directly as governance does, so the Profile → Notifications switches don't list it.
3. **Daily reminder while stopped:** each watch tick, if sync is still stopped, email every active admin at most once
   per calendar day (dedupe key `moodle_stopped:<yyyy-mm-dd>`).
4. **Aging reminder:** Moodle mobile tokens usually expire after the site's token lifetime (Moodle's default is 12
   weeks; TalTech's value is unknown). When a connection's `connectedAt` is older than
   `ROSGRADER_MOODLE_RECONNECT_DAYS` (default **70**), email its owner once per connection ("Reconnect Moodle now
   — it takes a minute and avoids a gap for graders"), with dedupe key `moodle_aging:<userId>:<connectedAt ms>`.
   Reconnecting resets `connectedAt`, which resets the reminder.
5. **`connectionHealth(db, now)`**, for the UI: per admin connection `{ userId, name, status, connectedAt, lastOkAt,
   reconnectBy: Date }` and `{ serviceOk: boolean }`. Export it from `lib/moodle/access/watch.ts`.
6. Tests: transition-only alerts, the "stopped" alert only when no usable connection remains, the daily dedupe, the
   aging threshold and its reset on reconnect, a network error doesn't expire, the scheduler env switch. Document it
   in `docs/runbooks/sign-in.md` (or the Moodle section of the runbook): reconnect right after deploying v1.1 for a
   fresh token, and a second connected admin is a live backup (sync falls back to any connected admin).
