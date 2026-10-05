# S33 — Email + password sign-in, authenticator app, invite clean-up → v1.1.0

## Context
TalTech users are refused when they accept an invite. Sign-in today is the Uni-ID relay, and two checks must pass:
the invite's bound email must equal the typed Uni-ID email (`apps/web/src/lib/auth/uniid/precheck.ts:35`), and it
must also be one of the Moodle profile email or username (`lib/auth/gate.ts:132`). TalTech has short and long address
forms (`abcdef@` vs `first.last@`), so the right person is refused whenever the admin typed the other form.

The user decided (2026-10-05):
1. **People sign in with email + password.** TalTech sign-in is removed for people. The Uni-ID relay stays only in
   Admin → Moodle connection, which is one app-wide connection.
2. Admins invite **any email** (Gmail or TalTech). The invitee opens the link, creates a password, and is signed in.
3. **Pending invites get the new invite email. Joined users get a "create your password" link.**
4. **Two-step = authenticator app only.** This is TOTP, so Google and Microsoft Authenticator both work. It is
   optional: offered right after the password is created (with **Skip**) and in Profile (set up later, change, turn
   off). **No backup codes.** If a phone is lost, an admin resets the user's two-step.
5. Forgot password: a self-service email link, plus a link an admin can send.
6. Revoked and expired invites can be deleted, one at a time or all at once.
7. Ship as **v1.1.0**. The user runs the update on the lab host.

## What people will see
- **/login**: Email, Password, Sign in, and "Forgot password?". If two-step is on, a second step asks for the
  "6-digit code from your authenticator app". There is one hint line: "Never set a password? Use Forgot password to get
  a link." The email field accepts the stored email **or** the stored username, so both TalTech forms work. No Uni-ID
  form appears (dev login stays, for dev and e2e only).
- **Invite link** `/invite/<token>`: "X invited you as Grader. Your sign-in email: name@gmail.com". The form asks for
  Full name (prefilled from a linked Excel grader), Password and Confirm. Submitting creates the account and signs the
  person in, then goes to **/welcome**.
- **/welcome**: "Protect your account with an authenticator app (optional)", with **Set up** (QR, manual key, confirm
  code) and **Skip for now**. Either way it ends on the person's home.
- **Password link** `/password/<token>`: "Create your password" (setup, 7 days) or "Choose a new password" (reset, 1 h).
  Both sign the person out everywhere. Setup then signs them in and goes to /welcome. Reset then goes to /login
  ("Password changed — sign in") if two-step is on, or signs them in if it is off.
- **/login/forgot**: email field. The answer is always the same ("If that account exists, we've emailed a link").
  It also works for joined users who have no password yet, as their setup.
- **Profile → "Sign-in & security"**: sign-in email; **Create password** (users without one; no current password
  needed) or **Change password** (current password needed; signs out other sessions); **Two-step**: Set up / Change
  authenticator / Turn off (changing and turning off need the password). Security emails are sent for these changes.
- **Banner** (every page) for signed-in users without a password: "Sign-in now uses email and password — create
  yours in Profile → Sign-in & security."
- **Admin → Users**: a "Sign-in" column (Password ✓/—, Two-step on/off), and per-user **Send password link** and
  **Reset two-step**. Any admin may reset a grader's two-step. Only the senior admin may reset another admin's,
  matching the S14 Set-UPN rule. Nobody resets their own two-step this way; they use Profile. The link always goes to
  the account's own email, and the person is sent a security notice. A **"Move to passwords" card** has two buttons: "Email set-up links to N people without a
  password" and "Resend M pending invites with the new instructions". It lists unbound pending invites as "no email —
  revoke and invite again". The **invites table** has **Delete** on revoked and expired rows, plus **Clear revoked &
  expired (N)**.
- **Invite dialog**: the email is **required** in both modes (email it / copy the link). "TalTech" is gone from all
  wording.
- **Admin → Settings → Sign-in**: the Uni-ID switches are replaced by a short description of the new sign-in, with a
  link to Users.

## Design

### Data — migration `0026_s33_password_signin` (level 26 → 27), new `src/lib/db/schema-auth.ts` (re-exported from `schema.ts`)
- `user_passwords` (user_id PK → users cascade, hash, set_at)
- `user_totp` (user_id PK → users cascade, enc_secret null, enabled_at null, pending_enc_secret null, last_used_step null)
- `password_tokens` (id, user_id → users cascade, token_hash unique, purpose `setup|reset` CHECK, created_by → users
  null, created_at, expires_at, used_at null; index user_id)
- `AUTH_METHODS` gets `"password"` (`sessions.auth_method` is plain text, so this needs no SQL change).
- Append the tag in `src/lib/db/migrations.test.ts` and add an "0026 on an existing 0025 database" upgrade test.

### New modules (each < 300 lines, unit-tested)
- `lib/auth/password/hash.ts`: `hashPassword` / `verifyPassword` using async `crypto.scrypt` (N=2^17, r=8, p=1,
  maxmem 256 MiB, 16-byte salt). Stored as `scrypt$17$8$1$<salt>$<hash>`. Comparison uses `timingSafeEqual`. A
  lazily computed dummy hash keeps unknown-user timing the same.
- `lib/auth/password/policy.ts`: 12–128 characters; must not equal or contain the email's local part; must not be the
  same as the full name. Each failure has its own message.
- `lib/auth/password/accounts.ts`:
  - `findSignInUser(db, login)` (email first, then a unique username)
  - `hasPassword`
  - `setPassword(tx, userId, pw)`
  - `checkPassword(db, login, pw)`, returning `{ok, user, needsTotp}` or a generic failure
  - `changePassword` (checks the current password, then destroys the other sessions)
  - `createPasswordForSignedIn`
- `lib/auth/password/links.ts`:
  - `issuePasswordLink(tx, {userId, purpose, createdBy})`: revokes the user's older unused tokens and queues a
    `password_link` mail.
  - `previewPasswordLink`
  - `usePasswordLink(db, token, pw)`: an IMMEDIATE transaction that claims the token atomically, sets the password
    and destroys all sessions.
  - `requestPasswordReset(db, login)`: self-service; mails only when an active user is found.
  - `sendSetupLinksToAll(db, actor)` (bulk) and `sendPasswordLink(db, actor, userId)` (admin).
- `lib/auth/totp/totp.ts`, a small RFC 6238 implementation on Node `createHmac`: SHA-1, 6 digits, 30 s, a 20-byte
  secret, base32, `otpauthUri(issuer "ROSGrader", account email)`, and `verify(secret, code, now, lastUsedStep)` with
  a ±1-step window. Tested against the RFC 6238 Appendix B vectors.
- `lib/auth/totp/store.ts`:
  - `beginSetup` keeps a pending secret, encrypted with `lib/crypto.ts`.
  - `confirmSetup(code)`: the pending secret becomes active.
  - `disableTotp`, `adminResetTotp`, `totpEnabled`.
  - `verifyLoginCode`: an atomic `last_used_step` update stops replay.
- `lib/auth/password/step-cookie.ts`: an encrypted cookie `rg_2fa` with {userId, fingerprint of the password hash,
  exp 5 min}. It is httpOnly, SameSite=Strict, and `__Host-` in production, following `uniid/attempt-cookie.ts`.
- `lib/auth/password/limits.ts`: `ClientLimiter` singletons (`uniid/client-limit.ts`):
  - login: 20 per client and 10 per account, per 15 min
  - code: 5 per pending sign-in
  - forgot: 5 per client and 3 per account, per hour
  - setup confirm: 10 per user
- `lib/auth/invites-accept.ts`: `acceptInvite(db, token, {fullName, password})`. One IMMEDIATE transaction runs
  `checkInvite` (with logins `[boundEmail]`), inserts the user (email = username = boundEmail, emailVouched, invitedBy,
  adminSince for admins), `setPassword`, and the exported `claimInvite` (pending-grader history, S26b email note,
  `invite_accepted` notification). A concurrent redeem rolls back to `invite_used`. Unbound legacy invites are refused
  with "ask the admin for a new invite".
- `lib/auth/taltech.ts`: `taltechSignInEnabled()`, which is env `ROSGRADER_TALTECH_SIGNIN=1`, **off by default**. It
  is an operator-only emergency and bootstrap switch, documented in the runbook.

### Changes to existing code
- **Login**: rewrite `app/login/page.tsx`. Add `PasswordLogin.tsx` (client; `useActionState` server actions
  `passwordSignIn` / `submitTwoStepCode` in `app/login/actions.ts`; `isSameOrigin`-style origin guard as Next's
  built-in check). Add `app/login/forgot/page.tsx`. When the TalTech flag is off: the login purpose of
  `app/login/relay/route.ts` answers `not_available`, `app/login/microsoft/**` and `app/login/manual/**` redirect to
  /login, and `RelayLogin` is no longer rendered on /login. **The `connect` purpose and Admin → Moodle connection are
  unchanged.**
- **Invites** (`lib/auth/invites.ts`, `components/admin/InviteFlow.tsx`, `UserTables.tsx`,
  `app/(app)/admin/users/{page,actions}.tsx`):
  - email required and `assertNoAccountFor` for every invite
  - `deleteInvite` and `clearFinishedInvites` (non-pending only, revoked/expired; audit `invite.delete`)
  - `resendPendingInvites` (bulk)
  - "TalTech" wording removed
  - `app/invite/[token]/page.tsx` becomes the accept form (`AcceptInviteForm.tsx` + action)
- **Moodle connection**: an admin with **no Moodle account bound yet** may connect any Moodle account not held by
  another user. That account is then bound, and later reconnects must match it. The rule applies in two places: the
  relay pre-check (`connectFor` in `app/login/relay/route.ts:56` plus `lib/auth/uniid/start.ts:46`, which today
  require the typed email to be one of the admin's own logins) and `saveConnection`
  (`lib/moodle/access/connections.ts:46`). Without it, a Gmail-invited admin could never connect or publish. Admins
  who are already bound (Tayyab) behave as today.
- **Mail** (`lib/mail/templates.ts`):
  - `invite` is reworded ("create your password"; optional `email` field, so queued mails stay valid).
  - New `password_link` (setup|reset) and `security_notice` (password created/changed, two-step on/off, reset by an
    admin).
  - `redactTokens` in `lib/mail/outbox.ts:102` also hides `/password/<token>`.
- **Proxy / headers**: `src/proxy.ts` adds `/password/` to `PUBLIC_PREFIXES`; `next.config.ts` adds `no-referrer` for
  `/password/:path*`.
- **Profile**: `app/(app)/profile/page.tsx` gets a `SecuritySection` with `PasswordForm.tsx` and `TwoStepCard.tsx`,
  and `QrCode.tsx` renders an inline SVG path from the `uqr` matrix (no innerHTML). New actions in `profile/actions.ts`.
  `app/(app)/welcome/page.tsx` reuses `TwoStepCard` in "offer" mode.
- **Layout banner** in `app/(app)/layout.tsx` for users without a password.
- **Admin → Settings** (`app/(app)/admin/settings/page.tsx`): the sign-in section is replaced. Admin → Users hides the
  manual-token and Set-UPN controls unless the TalTech flag is on.
- **Dependency**: `uqr` (MIT, zero deps), pinned exactly. TOTP is in-repo (HMAC only), so there is no other new
  package. No new system packages and no required env var.

### Audit events
`login.password` (ok / failed / two_step_failed; failures carry no password and no typed login, only a hashed
target), `password.create`, `password.change`, `password.reset`, `password.link_sent`, `password.links_bulk`,
`twostep.enable`, `twostep.change`, `twostep.disable`, `twostep.admin_reset`, `invite.delete`, `invite.clear`,
`invite.resend_bulk`, and `invite.redeem` (unchanged, via `claimInvite`).

## Tests
- **Unit (Vitest)**, beside each module:
  - hash round-trip, wrong password, malformed hash, dummy path
  - policy
  - TOTP RFC vectors, ±1 window, replay refused, base32
  - login: email and username, ambiguous username refused, inactive / no password / wrong → same generic result,
    limiter, two-step cookie expiry and changed password
  - links: single use, expiry, older tokens revoked, sessions destroyed, self-service enumeration-safe, rate-limited
  - accept invite: creates user + password, pending-grader claim, race → `invite_used`, unbound refused,
    revoked-creator refused
  - delete and clear only non-pending
  - bulk resend and set-up links
  - admin two-step reset
  - `saveConnection` binding for an unbound admin and refusal of a held account
  - mail templates and redaction
  - migration 0026
- **e2e (Playwright)**:
  - a new `e2e/password.spec.ts`: admin invites a Gmail-style address → open the captured mail link → create the
    password → /welcome → set up two-step with a code computed in the test from the shown key → sign out → sign in with
    password + code; forgot password via the captured mail; Profile change password; admin deletes a revoked invite and
    clears expired ones
  - Move every spec that redeems an invite to the accept form through one shared helper, `e2e/support/accounts.ts`
    (`acceptInvite(page, link, {name, password})`, `passwordSignIn`). The affected specs are `auth`, `mail`,
    `governance`, `history`, `screenshots`, and `demo/{admin,grader}`. The relay and microsoft specs stay on the
    legacy run.
  - Relay-login specs (`relay.spec.ts`, `choose-method.spec.ts`) move to the second e2e run, which sets
    `ROSGRADER_TALTECH_SIGNIN=1` (`playwright.microsoft.config.ts` + `e2e/support/servers.ts`). The main run mirrors
    production (flag off).
  - Add the new test addresses to `ROSGRADER_SAFE_MAIL_TO` in `servers.ts`.

## Orchestration (big-project scheme; the user asked for it on 2026-10-05)
I am the supervisor. I write the briefs, verify, review, log and release, and I write no product code. Two **Opus**
workers at **medium effort** run **in parallel in one worktree**, each editing its own directories, launched by the
user in tmux. Medium effort is fine: both sessions get an Opus `code-reviewer` + `security-reviewer` pass and a
supervisor-run DoD before anything merges.

- **Worktree**: `/Volumes/PortableSSD/Projects/IAS0220_grading-s33`, branch `s33-password-signin` from `main`. I
  create it and run `npm ci` in `apps/web` and `services/relay` from the existing lockfiles before the launch.
- **S33a `rosgrader-s33a-core`** owns the logic, data and mail:
  - paths: `apps/web/src/lib/**`, `apps/web/drizzle/**`, `apps/web/src/proxy.ts`, `apps/web/next.config.ts`,
    `apps/web/package.json` + lock (the one allowed install: `uqr`, exact pin), `apps/web/.env.example`,
    `apps/web/src/test/**`, `docs/runbooks/sign-in.md`
  - every unit test for these
  - **Contract first**: within its first step, it creates every exported function and type listed in the brief's
    contract table, with real signatures, so S33b can type-check against them. It then implements them in the order
    S33b needs: accounts and login → invite accept → links → two-step → admin operations.
- **S33b `rosgrader-s33b-ui`** owns pages, components and e2e:
  - paths: `apps/web/src/app/**`, `apps/web/src/components/**`, `apps/web/e2e/**`, `apps/web/playwright*.config.ts`
  - uses only the contract's exports and asks the supervisor if it needs another one (it never edits `src/lib`)
  - runs e2e last, after S33a reports done, with the worktree kept still
- Neither worker commits, merges or pushes. Subagents they fork report only to them. Each replies to the supervisor
  with its DoD output.
- The briefs `docs/briefs/S33a-core.md` and `docs/briefs/S33b-ui.md` (in the worktree) hold the full contract
  (signatures above), the rules, and the design-review findings.

## Delivery
1. After approval, I create the worktree and write `docs/briefs/S33a-core.md` + `S33b-ui.md` (+ PLAN.md §3 row and
   §9 "v1.1" table). Then I hand the user the two tmux launch commands and stop until the workers are up.
2. Dispatch through `SendMessage`. While the workers build, I prepare the review prompts and the PROGRESS entry.
3. Integration: I run the full DoD myself. I run the `code-reviewer` and `security-reviewer` agents (Opus) on the
   diff, and send findings back as `docs/briefs/S33-fixes.md` (at most two rounds).
4. Update the docs:
   - `docs/PLAN.md` §3: a new row "Email + password sign-in (2026-10-05)", noting that it supersedes person sign-in in
     "Login" and "Sign in with Microsoft"
   - `docs/runbooks/sign-in.md`: user steps, admin steps, recovery, and the emergency flag
   - `apps/web/.env.example`: the flag
   - `docs/PROGRESS.md`: the S33 entry
5. PR → merge → `npm run release -- minor` (1.0.6 → **1.1.0**) → `git push origin main v1.1.0` → tell the user.
   (The user asked for the push.)
6. **The user runs this on lab** (I only give the commands): `ssh lab`, then
   `PATH=/usr/local/bin:/usr/bin:/bin ~/.local/bin/rosgrader --update v1.1.0`.
   After the update:
   - Profile → Sign-in & security → Create password (+ optional authenticator). If signed out, use "Forgot password?"
     with the account's email or Uni-ID address.
   - Admin → Users → "Email set-up links" and "Resend pending invites".
   - Clear the revoked invites.

## Verification (pasted in the final reply)
From `apps/web`:
- `npm run lint` (0 warnings), `npm run typecheck`, `npm test` (+ `npm run test:clock` when load is below 10), and
  `npm run build`.
- `npm run test:e2e` (both runs; wait for load below 10; worktree kept still).

From the repo root: `npm run test:deploy` (migration level) and `npm run test:release`.

Also: `git diff --stat` against the brief's scope, and screenshots of /login, the invite accept page, /welcome
two-step and Profile security (1440 + 390, light and dark).
