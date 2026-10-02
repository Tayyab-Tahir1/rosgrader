# S14 fix round 2 — worker `rosgrader-s14-msauth` — PR #17 (head d9a271c)

## Where things stand
- **Supervisor verification of d9a271c on a fresh clone is green:**
  - lint and typecheck;
  - 1186 unit tests, also under test:clock;
  - build;
  - e2e: 107 passed;
  - test:deploy: 108 passed;
  - relay: 94 passed.
- **Independent re-review (Opus):**
  - 12 of the 14 items are fixed, and mutation checks confirm the new tests catch regressions.
  - Item 11 is verified in the PR body.
  - Item 2 is only partly fixed.
  - There is one regression.
  - Fix everything below as new commits on `s14-msauth` (no force push), then reply to `rosgrader-grading-hub` with
    the head sha, the DoD tails and one line per item.

Start with `git fetch origin && git merge --no-edit origin/main` (main only adds this file). Allowed paths: the same
as fix round 1, plus `apps/web/src/app/(app)/admin/users/**` (item 3) and `docs/runbooks/uniid-live-test.md`.

## MEDIUM
1. **Iframes still drain the Microsoft rate limiter** (`lib/auth/microsoft/handlers.ts:87-90`). An `<iframe>` load
   is sent with `Sec-Fetch-Mode: navigate`, `Sec-Fetch-Dest: iframe`, and XFO does not stop the request.
   - Count a request only when `mode ∈ {absent, "navigate"}` **and** `dest ∈ {absent, "document"}`. Anything else
     gets a 400 without counting.
   - Add a route-level test: 25 iframe / no-cors / image requests, then a real top-level navigation, which must still
     redirect to Microsoft.
   - Also add a test that fails if the gate is moved after `take()`.
2. **Regression: a Microsoft invite whose email claim equals an existing user's email causes a 500**
   (`microsoft/gate.ts:42-47,59-76`). `insertUser` hits `users_email_unique`, and nothing catches it.
   - Before inserting, if the email (or username) is already taken, refuse with `identity_mismatch`, audited with
     reason `email_taken`. The invite must stay unclaimed: the claim and the insert are in the same transaction, so
     check that it rolls back.
   - Add a unit test with the exact reviewer scenario: existing grader `john.doe@…`, unbound invite, UPN `jdoe@…`,
     email claim `john.doe@…` → clean refusal, the invite stays usable, and no 500.
3. **Give the runbook's remedy a real UI.** In Admin → Users, an admin can edit a user's **TalTech username (UPN)**,
   so that user's next Microsoft sign-in links by UPN.
   - Only for users not yet bound to Microsoft (`msOid` null).
   - Normalised (trim + lower-case) and unique.
   - CSRF, as the existing admin actions do it.
   - Audited `user.username_set`.
   - Update the runbook (`microsoft-app-registration.md` linking section) to point to it.
   - Tests cover all of the above.

## LOW
4. **Narrow the Moodle-username rule** (`microsoft/moodle-binding.ts`).
   - By default bind **only when the Moodle username equals the full stored UPN** (case-insensitive). The local-part
     match is allowed only when `ROSGRADER_MOODLE_USERNAME_LOCALPART=1` (off by default) is set. That is for a
     Moodle site whose usernames have no domain; it can be confirmed in the live test.
   - Document the env key in `.env.example`, the env template keys in `deploy/install.sh`, and the runbook.
   - Update the tests.
5. **Make the rule reachable** when the Moodle profile email differs from the stored email.
   - `findByLogin` (`lib/auth/gate.ts`) must also match the Moodle **username** against `users.username`.
   - The same-person (`mine`) check in `saveConnection` must accept a Moodle username equal to the stored username.
   - Add tests for a Microsoft-created user whose Moodle profile email differs from the email claim but whose Moodle
     username equals the UPN: the user is admitted or connected, and the binding happens.
   - Keep `identityConflict` semantics.
6. **Test gaps:**
   - `touch()` storing the UPN as username (`microsoft/gate.ts:54`) has no test.
   - The review action's `expireAccess` call on `moodle_auth` (`review/[task]/[student]/actions.ts:56`) has no test.
   - The logout cookie test should go through `endSession` (or the logout route) rather than `ResponseCookies` directly.
7. **JSDoc again:** in `lib/moodle/access/connections.ts`, `disconnectMoodle`'s comment sits above `dropConnection`'s
   doc block. Give each function its own doc, directly above it.
8. **Small UX fixes:**
   - **HandOff:** reset the `sent` guard when the POST fails, or when the page is restored from the back/forward
     cache (`pageshow` with `persisted`). This keeps Continue usable.
   - **Wrong message on Admin → Moodle connection:** when an admin who is already signed in through Microsoft gets
     `identity_mismatch` there, the "Use Sign in with Microsoft" text is wrong. Show "This Moodle account isn't yours:
     its username must be your TalTech username (`<upn>`)." instead. Escape the UPN; it is the admin's own.
   - **Stale text:** `docs/runbooks/uniid-live-test.md:55` still says "Sign in with Uni-ID". Make it match the current
     login page.
9. **No change needed:** the inline `use_microsoft` error on manual sign-in (reviewer LOW-5) is accepted as is.

## Definition of Done (unchanged)
- From `apps/web`: lint (0 warnings), `npm run typecheck`, `npm test`, `npm run test:clock`, build, test:e2e.
- From the repo root: `npm run test:deploy`.
- `services/relay`: lint, tsc, vitest.
- Refresh the screenshots for any screen that changed (Admin → Users if the edit control is visible).
