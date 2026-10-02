# S14 fix round 1 — worker `rosgrader-s14-msauth` — PR #17 (head 908e2ce)

Supervisor verification of 908e2ce on a fresh clone is green: lint, typecheck, 1169 unit tests, test:clock, build,
e2e (106 passed), test:deploy (108 passed) and relay (94). Two independent Opus reviews (security and code) found
0 CRITICAL / 0 HIGH. Fix everything below on the same branch (`s14-msauth`), as new commits (no force push). Then
reply to `rosgrader-grading-hub` with the new head sha, the command tails and one line per item.

Before starting, run `git fetch origin && git merge --no-edit origin/main`. Main only adds this docs file, so the
merge has no conflicts.

**Allowed paths for this round:** the S14 list, plus:
- `apps/web/src/lib/grades/analysis.ts`;
- `apps/web/src/app/(app)/review/[task]/[student]/actions.ts`;
- `apps/web/src/components/shell/nav.ts`;
- `apps/web/src/components/auth/LoginPanel*`;
- `apps/web/playwright.config.ts`.

## Answer to your question: email matching
For **linking an existing user**, match the UPN / `preferred_username` (case-insensitive) against the stored email or
username. **Do not link on the `email` claim.** Keep the `email` claim only for invite-bound email and bootstrap
matching, where an admin chose the address. If the ID token carries an `acct` claim and it is not `0`, refuse with
`wrong_tenant`. Note in the runbook that the `acct` optional claim may be added to the app registration. Update tests
and the runbook table.

## Security
1. **No Moodle binding by profile email for Microsoft-created users.**
   - **The gap:** a user with `msOid` set and `moodleUserId` NULL is currently bound to whatever Moodle account a
     Uni-ID-relay or manual sign-in presents, on profile email alone. The admin bonus connection follows the same
     path. This happens in `lib/auth/gate.ts`, `findByLogin`, `admitExisting` and `relay-provider.ts`
     `admitResolved` → `saveConnection`.
   - **The fix:** for such users, bind only if the Moodle **username** equals the stored UPN or its local part
     (case-insensitive; `auth_oidc` sets the Moodle username from the token, and users cannot edit it).
   - **Otherwise:** refuse with `identity_mismatch` and the message "This Moodle account doesn't match your TalTech
     sign-in. Use Sign in with Microsoft." Audit the refusal.
   - **Scope:** the same rule applies to the bonus connection and to Admin → Moodle connection.
   - **Tests:** the attack scenario (a Moodle account with a colliding profile email and a different username) is
     refused, and the legitimate case binds.
2. **Microsoft endpoints' rate limit can be drained by cross-site requests.**
   - **Endpoints:** GET `/login/microsoft` and `/login/microsoft/callback`.
   - **Fix:** take a rate-limit token only for top-level navigations (`Sec-Fetch-Mode: navigate`, or the header is
     absent). Answer other modes with 400 cheaply, without counting them.
   - **Test:** add one.
3. **Removed, demoted or deactivated admins keep their Moodle connection.**
   - **Where:** `applyAdminRemoval` (`admin-rules.ts`) and deactivation in `users.ts` `setActive`.
   - **Fix:** delete the user's `moodle_connections` row in the same transaction, and audit `moodle.disconnect` with a
     reason.
   - **Tests:** re-promotion does not revive the old token.
4. **Settings help text overclaims.** The help for the password switch says "only the Microsoft button shows". It
   must also say that manual token sign-in is controlled separately, and show that switch's current state next to
   it.

## Correctness
5. **Analyse with no access, or with expired service access.**
   - **Message:** in `analysis.ts`, replace "sign in again with Uni-ID" on `MoodleAuthError` with "Moodle access is
     missing or expired — an admin must reconnect it (Admin → Moodle connection)."
   - **Early return:** in the review `actions.ts`, resolve the `MoodleAccess` first. If it is null and the files are
     not cached, return the "Waiting for an admin to connect Moodle" message without calling Moodle.
   - **Expiry:** on an auth failure, call `expireAccess(access)`. Expose the failure kind from `ensureAnalysis` as
     needed.
   - **Tests:** cover both cases.
6. **Logout doesn't clear `__Host-` session cookies in production** (pre-existing, confirmed against Next 16.3.7
   `ResponseCookies.delete`).
   - **Fix:** in `lib/auth/server.ts`, delete with `{ name, path: "/", secure: secureCookies(), httpOnly: true,
     sameSite: "lax" }`, the same pattern as `flowCookieDeletion`. Check every other `store.delete(` of a `__Host-`
     cookie too.
   - **Tests:** the Set-Cookie header on logout includes `Secure` when secure cookies are on.
7. **The hand-off countdown can fire again after a manual Continue.** In `HandOff.tsx`, stop the timer once the form
   is submitted, whether by click or by timer, so it submits at most once.

## Tests / hygiene
8. **`gate.test.ts` "…never once an admin exists":** seed a *different* admin, then admit an identity with the
   bootstrap email and assert `not_invited`. The test must actually reach `isBootstrapCandidate`'s admin-exists
   branch.
9. **`e2e/relay.spec.ts`:** restore `setGuidedStep` in `try/finally`, as in `microsoft.spec.ts`.
10. **`oidc.ts`:** move the `completeSignIn` JSDoc above `completeSignIn`; it currently sits on `isGuest`.
11. **Mention `playwright.config.ts`** in the PR's deviations list.

## Leftovers you declared
12. **`LoginPanel`:** the primary button reads **"Sign in"**. The panel heading/description should no longer imply
    Uni-ID-only.
13. **`nav.ts`:** add an admin-only "Moodle connection" entry. Place it under the admin area, next to Settings.
14. **Runbook** (`docs/runbooks/moodle-connection.md` and the deploy runbook): migration 0017 is one-way.
    - Take a `rosgrader backup` before updating.
    - A rollback to v0.9.3 means admins must reconnect Moodle.

## Definition of Done (unchanged)
- In `apps/web`, all pass: lint (0 warnings), `npm run typecheck`, `npm test`, `npm run test:clock`, build and
  test:e2e.
- From the repo root: `npm run test:deploy`.
- In `services/relay`: lint, tsc and vitest.
- Refresh any S14 screenshot whose screen changed: the login page and the settings help.
- Reply with the tails and the new head sha.
