# S33b brief — worker `rosgrader-s33b-ui` (Opus, medium) — password sign-in, two-step and invite clean-up: pages, components, e2e

**Goal (one line):** build the user-facing half of S33. That is:
- /login with email + password and an authenticator code step, plus /login/forgot
- /password/<token>, the invite accept form, and /welcome with the two-step offer
- Profile → Sign-in & security
- Admin → Users: sign-in column, actions, "Move to passwords" card, invite delete/clear
- Admin → Settings → Sign-in
- the "create your password" banner
- TalTech person sign-in hidden behind the server flag
- e2e moved to the new flow

All of it is built against the **contract in `docs/briefs/S33a-core.md` ("Step 1 — the contract")**. S33a implements
that contract **at the same time, in the same worktree**.

## Read first (in order)
1. `docs/briefs/S33-password-signin.md`: the approved design. "What people will see" is the spec for every screen.
2. `docs/briefs/S33a-core.md`: only "Step 1 — the contract" (what you may import). The rest is S33a's work.
3. The code you change:
   - `apps/web/src/app/login/**` (page.tsx, actions.ts, RelayLogin.tsx, relay/route.ts `connectFor`,
     microsoft/**, manual/**)
   - `src/app/invite/[token]/page.tsx`
   - `src/app/(app)/{layout.tsx,profile/**,admin/users/**,admin/settings/page.tsx,admin/moodle/**}`
   - `src/app/not-invited/page.tsx`
   - `src/components/{auth,admin,governance}/**`
   - `src/components/ui/**` (reuse Button, Input, Label, Dialog)
   - `e2e/support/{servers,seed,contexts}.ts`
   - `e2e/{auth,mail,governance,history,relay,choose-method,screenshots}.spec.ts`
   - `e2e/demo/*.spec.ts`
   - `playwright.config.ts` and `playwright.microsoft.config.ts`
4. `node_modules/next/dist/docs/` for server actions, `useActionState`, `cookies()`, `redirect` and `PageProps` in
   Next 16. **Read it before writing an action.**

## Rules
- Worktree `/Volumes/PortableSSD/Projects/IAS0220_grading-s33` (branch `s33-password-signin`); run commands from
  `apps/web`. `node_modules` are installed; **no installs**. `uqr` arrives through S33a; you never import it directly.
  Use `TwoStepSetup.qr`.
- **Allowed paths:**
  - `apps/web/src/app/**`
  - `apps/web/src/components/**`
  - `apps/web/e2e/**`
  - `apps/web/playwright.config.ts` and `apps/web/playwright.microsoft.config.ts`
- **Never touch** `apps/web/src/lib/**`, `drizzle/**`, `package*.json`, `proxy.ts`, `next.config.ts` or `docs/**`.
  If you need a lib function that is not in the contract, message the supervisor (`email-password-signin-auth-app`)
  with the exact signature. Do not write it yourself.
- **Wait for the supervisor's "contract ready" message before importing contract modules.** Until then: read the
  code, plan the screens, and write the e2e helpers and component skeletons.
- Tests first where it pays: component tests (Vitest + Testing Library, as in `src/app/login/RelayLogin.test.tsx`) for
  `PasswordLogin` (step 1 → code step → error states), `QrCode` (renders a path for a matrix) and `AcceptInviteForm`
  (confirm mismatch). No network in tests, synthetic data only (`@example.test`). Files must stay under 800 lines.
- **No Prettier, ever** (it reflows ~40 files). Format by hand like the surrounding code. Run only `npx eslint` and
  `npx tsc`.
- Design: reuse the existing look: `AuthFrame`, panel classes (`rounded-[var(--panel-radius)] border border-rule
  bg-surface p-6`), the type scale `text-[0.8125rem]`, the alert styles from `app/login/page.tsx`, the `Section` and
  `PageHeader` components. Keep "Designed & built by" (MakerCredit) where AuthFrame shows it. Accessibility: labelled
  inputs, `autocomplete` (`username`, `current-password`, `new-password`, `one-time-code` with `inputMode="numeric"`),
  `role="alert"` for errors, and focus on the code field on step 2.
- **Do not commit, merge or push.** If you fork subagents, give each a narrow brief (files plus task). They report
  only to you, and you re-verify their work. They never message the supervisor and never edit docs.

## Deliverables
1. **/login** (`app/login/page.tsx`, a new `PasswordLogin.tsx` client component, and actions in `app/login/actions.ts`):
   - Email ("Email or Uni-ID address" hint under it), Password, "Sign in", a "Forgot password?" link to /login/forgot,
     and the hint "Never set a password? Use Forgot password to get a link."
   - `passwordSignIn` action:
     - calls `signInWithPassword(getDb(), { login, password, clientKey: clientKey(await headers()) })`
     - ok and no two-step → `startSession(userId, "password")` → `redirect(safeNext(next) ?? homeFor(user))`
     - ok with two-step → set the `rg_2fa` cookie (`sealStep`) and return `{ step: "code" }`
     - failure → "Email or password is wrong." / rate-limited text with the wait
   - `submitTwoStepCode`: `openStep(cookie)` → `completeTwoStepSignIn` → session → redirect; wrong code → error and
     stay; expired → back to step 1 with "Sign-in timed out — start again". Also "Use a different account" (clears the
     cookie).
   - Server actions only (no route handler); the password never goes into a URL. Keep the `?signedout=1` InstallHint
     and the `?nojs=1` notice. `?reset=1` shows "Password changed — sign in with your new password."
   - **Remove** the "You're joining as…" banner and the TalTech `RelayLogin`/`MicrosoftOnly`/disabled panel from the
     default page. When `taltechSignInEnabled()` is true, render the old relay/Microsoft block **below** the password
     form under the heading "TalTech sign-in (emergency)". Dev login (`devLoginEnabled()`) stays as is.
2. **Turn TalTech person sign-in off** when the flag is off:
   - `app/login/relay/route.ts`: a POST that is not `purpose: "connect"` → `404 { error: "disabled" }`; GET polling of
     a login attempt likewise.
   - In `connectFor` add `unbound: user.moodleUserId === null` (the contract's `StartInput.connect.unbound`).
   - `app/login/microsoft/route.ts` + `callback/route.ts` → 303 to /login. `app/login/manual/page.tsx` + action →
     redirect /login.
   - Admin → Moodle connection keeps working unchanged.
3. **/login/forgot**: email field → `requestPasswordReset` + `kickMailWorker()` → always "If an account with that
   email exists, we've sent a link. It works for 1 hour." Rate-limit text when the lib reports it; the lib applies the
   limits silently, so the answer is always the same.
4. **/password/[token]**: `previewPasswordLink`. ok → "Create your password" (setup) or "Choose a new password"
   (reset), with the email shown read-only, New password + Confirm, and a policy hint ("At least 12 characters").
   - `usePasswordLink` → setup: `startSession(userId,"password")` → /welcome. Reset: `twoStep ?
     redirect("/login?reset=1")` : session → home.
   - used/expired/unknown → the "This link can't be used" panel, linking to /login/forgot.
   - Token format check `^[\w-]{20,100}$` as the invite page does.
5. **/invite/[token]** becomes the accept form (`AcceptInviteForm.tsx` + action): "<inviter> invited you to ROSGrader
   as <Role>", "Your sign-in email: <boundEmail>" (read-only).
   - Fields: Full name (prefilled from `suggestedName`), Password, Confirm.
   - `acceptInvite` → `startSession(userId, "password")` → /welcome.
   - Unusable states keep today's panel. `no_email` → "This invitation has no email address. Ask the admin to send you
     a new one." `already_a_user` → "An account with this email already exists — sign in instead."
   - No "TalTech" anywhere.
6. **/welcome** (`app/(app)/welcome/page.tsx`): only for users with a password and two-step off, otherwise redirect
   home. It shows "Protect your account with an authenticator app (optional)", the `TwoStepCard` in offer mode, and
   "Skip for now" (a link to `homeFor(user)`).
7. **Profile → "Sign-in & security"** (`id="security"`): the sign-in email.
   - `PasswordForm` ("Create password" when `!hasPassword`, else "Change password" with current/new/confirm; the
     change passes `keepSessionToken: await currentSessionToken()`).
   - `TwoStepCard`:
     - off: "Set up" → `beginTwoStepSetup` → the QR (`QrCode` from `TwoStepSetup.qr`, an inline SVG path, no
       innerHTML, with a quiet zone and `role="img"` + `aria-label`), the grouped key with a copy button, and a 6-digit
       code field → `confirmTwoStepSetup`
     - on: "Change authenticator" (password then the same setup) and "Turn off" (password → `disableTwoStep`)
     - without a password: "Create a password first."
     - copy names Google Authenticator and Microsoft Authenticator
   - Reword the page header ("Your account and how you sign in…"): drop "Captured from your Uni-ID sign-in" and the
     "Uni-ID username" label, and show the Moodle user id only when set.
8. **Banner** in `app/(app)/layout.tsx`: when `!hasPassword(getDb(), user.id)`, a `role="status"` notice on every page:
   "Sign-in now uses email and password. Create your password in Profile → Sign-in & security." It links to
   `/profile#security`.
9. **Admin → Users** (`page.tsx`, `actions.ts`, `components/admin/UserTables.tsx`, `InviteFlow.tsx`):
   - A Sign-in column from `signInStatus` ("Password ✓/—", "Two-step on/off").
   - Per user: **Send password link** (`sendPasswordLink` + `kickMailWorker`) and **Reset two-step** (`adminResetTwoStep`;
     shown only when two-step is on and the target is not you). Errors go through the existing `?error=` → `ERRORS`
     map; add codes `not_allowed`, `self`, `email_required`, `invite_active`, `invite_used`.
   - A **"Move to passwords" card** above the tables, while there is work to do:
     - "N people have no password yet. [Email set-up links]" (`sendSetupLinksToAll`)
     - "M pending invites were sent with the old instructions. [Resend them]" (`resendPendingInvites`)
     - "K pending invites have no email — revoke them and invite again."
     - Counts from `usersWithoutPassword` and `pendingInviteSummary`; confirmation banners like `?resent=1`.
   - Invites table: **Delete** on revoked and expired rows (`deleteInvite`) and a **Clear revoked & expired (N)**
     button (`clearFinishedInvites`). Both are plain forms with a server action.
   - Invite dialog: the email is required in both modes. Wording: "Their email (Gmail or TalTech) — they sign in with
     it" and "They get a one-time link to create their password." No "TalTech Uni-ID".
   - Hide the manual-token "Sign-in options" section and "Set UPN" unless `taltechSignInEnabled()`. Reword the "Moodle
     access" section and the "haven't signed in with Uni-ID yet" note so they don't mention Uni-ID sign-in.
10. **Admin → Settings**: replace the "Sign-in options" section when the flag is off, with a short description:
    "People sign in with their email and a password; two-step with an authenticator app is optional. Manage people in
    Admin → Users. Moodle access is connected in Admin → Moodle connection." Keep the old switches only when the flag
    is on.
11. **e2e** (`apps/web/e2e/**`):
    - `e2e/support/accounts.ts`: `acceptInvite(page, link, { name, password })`, `passwordSignIn(page, email,
      password, code?)`, `inviteLinkFromMail(email)` (the specs already read captured mail with `MAIL_DEV_KEEP_TOKENS=1`;
      reuse that), `totpFromKey(key)` using `totpCode` from `@/lib/auth/totp/totp`.
    - Move every spec that redeems an invite to the accept form: `auth`, `mail` (the "wrong email → email_mismatch"
      case is replaced by "accept emailed invite with a password"), `governance`, `history`, `screenshots`, and
      `demo/{admin,grader}`.
    - `relay.spec.ts` and `choose-method.spec.ts` move to the second run: rename `MICROSOFT_SPECS` →
      `LEGACY_SIGNIN_SPECS` in `servers.ts`, add those two specs, and set `ROSGRADER_TALTECH_SIGNIN: "1"` for that
      run only. The main run mirrors production (flag unset).
    - Add the new spec addresses to `ROSGRADER_SAFE_MAIL_TO`.
    - **New `e2e/password.spec.ts`:**
      - admin invites `new.person@gmail.example.test` → mail link → accept form → /welcome → set up two-step (read the
        key from the page, compute the code) → sign out → sign in with password + code → home
      - a wrong code shows an error
      - forgot password via mail → new password → sign in
      - Profile change password signs out the other context
      - the banner for a user without a password (seed one) → Profile → create password
      - an admin sends a set-up link and resets a grader's two-step
      - delete one revoked invite; clear revoked & expired
      - with the flag off, `POST /login/relay` without `purpose: connect` → 404
    - **New `e2e/screenshots-s33.spec.ts`**: /login (both steps), invite accept, /welcome with the QR, and Profile
      security, at 1440 and 390, light and dark, saved where the other `screenshots-*` specs save.

## Definition of Done (run from `apps/web`, paste the output)
- `npm run lint` → 0 problems.
- `npm run typecheck` → clean. Run it once S33a reports done; before that, report only your own errors.
- `npx vitest run src/app src/components` → green.
- `npm run build` → ok.
- **After the supervisor says S33a is done:** check `uptime` (wait for load below 10), keep the worktree still, then
  run `npm run test:e2e` (both runs) → paste the summary lines. Flaky retries: report them, do not edit unrelated
  specs.
- `git status --short` → only your allowed paths (plus S33a's). Report `wc -l` of every new or changed file over 300
  lines.

## Reply
To **`email-password-signin-auth-app`** (the supervisor) via SendMessage, at the end: the DoD outputs, the screenshot
paths, and anything skipped and why. Ask early if a contract function is missing or behaves unexpectedly. Keep
reports compact; no code dumps.

## Design-review findings (binding; these override the deliverables above where they differ)
1. **Origin:** Next 16 refuses any server action whose `Origin` is `null` (`node_modules/next/dist/server/app-render/
   action-handler.js` ~L427-450). /login, /invite and /password send `Referrer-Policy: no-referrer`, so a native
   (pre-hydration) form POST from them arrives as `Origin: null` and fails. JS (`fetch`) submissions carry the real
   origin and work. Therefore, as `LoginPanel` does: **keep every submit button disabled until hydrated** (a `ready`
   flag set in `useEffect`). Keep the `<form>` without a native fallback `action` URL that could put secrets in a
   URL.
2. **Banner:** hide the "create your password" banner when `currentAuthMethod()` is `"dev"`. This contract addition
   comes from S33a, `@/lib/auth/server`.
3. **Password links are never shown in the UI** (no copy-link for another user's set-up or reset link). Admin actions
   only email them.
4. **Invite accept while signed in:** if a user is signed in, show "You're signed in as <email>. Sign out first to
   accept this invitation." with a sign-out button. Do not replace the session silently.
5. The new login must **never** read `signInOptions().password`. Hide the Settings sign-in switches (password,
   guided, manual) and the Users "Set UPN" and manual-login controls unless `taltechSignInEnabled()`. Remove the
   `setManualLoginAction` and Set-UPN actions only from the rendered UI; keep the action functions.
6. When the flag is off, the manual login (`app/login/manual/**`) must refuse **even if** the DB setting
   `login.manual_token` or env `ROSGRADER_MANUAL_LOGIN` is on.
7. Reword the remaining "Uni-ID" copy you own: `components/admin/GraderLinks.tsx:39`, the Profile header and labels,
   the invite page, InviteFlow, the `not-invited` page, and the "Moodle access" section of the users page. Leave the
   mockup pages alone.
8. Invite-only e2e specs that create **link-mode invites without an email** (`auth.spec.ts:20`, `governance.spec.ts:22`,
   `history.spec.ts:123`) must now type an email. `mail.spec.ts` `capturedMail` waits for `status === "sent"`, so every
   new recipient address must be in `ROSGRADER_SAFE_MAIL_TO`.
9. `totpFromKey` must avoid a 30-second step boundary: if fewer than 3 s remain in the current step, wait for the
   next one. The server refuses a reused step.

## User addition (2026-10-05): people choose their own name
The name a person types is the name the app uses everywhere.
- **Invite accept form:** Full name is required (prefilled from `suggestedName`).
- **/password/<token>, set-up purpose:** add a "Your name" field prefilled with `LinkPreview.fullName`. After
  `usePasswordLink` succeeds, call `updateFullName(db, { id: userId, role }, name)` when it changed. For reset, show
  no name field.
- **Profile → a "Name" form** at the top of Sign-in & security (or its own small section): "Your name — shown to other
  graders and admins". It calls `updateFullName` (contract addition from S33a, `@/lib/auth/users`) and revalidates
  the layout so the shell shows the new name.
- **e2e:** accept with a name → the name shows in the shell and in Admin → Users; change it in Profile → updated.

## User addition (2026-10-05): keep the Moodle connection intact (UI side)
S33a builds `lib/moodle/access/watch.ts` (`ensureMoodleWatchScheduler`, `connectionHealth`), the alerts and the
mails. You:
1. Add `ensureMoodleWatchScheduler()` to `ensureBackgroundWork()` in `app/(app)/_lib/background.ts`.
2. Set `ROSGRADER_MOODLE_WATCH_SCHEDULE: "0"` in the e2e web-server env (`e2e/support/servers.ts`), so no Moodle calls
   happen mid-run.
3. **Admin → Moodle connection:** show "Connected <date> · last checked OK <relative> · reconnect recommended by
   <reconnectBy>" for each admin connection (from `connectionHealth`), and a clear red "Moodle sync has stopped"
   panel when `serviceOk` is false. Keep the existing connect flows.
4. **Admins, every page:** when `serviceOk` is false, an alert banner "Moodle sync has stopped — reconnect in Admin →
   Moodle connection" (`role="alert"`).
5. **Graders:** when sync is stopped, the queue notice reads "Moodle sync is paused until an admin reconnects. You
   can keep grading students whose files are already here." Reuse the existing `serviceAccessState` "waiting" notice
   and reword it.
