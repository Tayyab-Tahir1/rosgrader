# S14 fix round 3 — worker `rosgrader-s14-msauth` — PR #17 (head 7383b82)

## Where things stand
- **Supervisor verification of 7383b82 on a fresh clone:** relay lint, tsc and 94 tests; test:deploy 108; web lint,
  typecheck, 1200 unit tests, test:clock and build are all green.
- **Re-review (Opus, with mutation checks):** all 9 round-2 items are fixed and caught by tests. It found **one new
  HIGH, which comes from the round-2 brief's own design**. That is our gap, not yours.
- **Scope of this round:** small. Make new commits on `s14-msauth` (no force push), then reply to
  `rosgrader-grading-hub` with the head sha, the DoD tails and one line per item.

Start with `git fetch origin && git merge --no-edit origin/main`. Main only adds this file. The allowed paths are the
same as in round 2.

## HIGH
1. **Set UPN lets one admin take over another admin's account and bypass governance.**
   - **Code:** `lib/auth/users.ts` `setUserUpn`, and `admin/users/page.tsx`.
   - **Reproduction (from the reviewer):**
     1. A junior admin can't demote the senior (`senior_only`).
     2. The junior sets the senior's UPN to the junior's own UPN.
     3. The junior signs in with Microsoft and lands in the senior's account.
     4. From there the junior steps the senior down.
   - **The typo variant:** a mistyped UPN hands an account to whichever tenant member owns it, with no invite.
   - **Fix all of the following:**
     - **Who may set a UPN:**
       - **Graders' rows:** any admin.
       - **Your own row:** any admin.
       - **Another admin's row:** **refused** with `admin_upn_self_only` and the message "An admin sets their own
         TalTech username." The UI shows no control there.
       - This holds whatever the admin count or seniority. It is the simplest rule and needs no proposal flow.
     - **Confirmation:** the form asks for the UPN **twice**. They must match, and the server checks this as well.
     - **Notify:**
       - After a successful set, call the existing governance notification path (`lib/mail/notify.ts`
         `notifyGovernance` or the matching outbox entry) so that all **other active admins** get a message.
       - The message reads: "<actor> set the TalTech username of <target> to <upn>". Use the existing outbox and
         Safe mode mail gating. Add no new mail sender.
       - Under Safe mode it lands in the outbox as usual.
     - **Audit:** the first `auth.ms_bound` for a user whose username was set by an admin carries
       `viaAdminSetUpn: true`. Store the fact on the audit entry or a small flag column — whichever is simpler and
       additive.
     - **Tests:**
       - The reviewer's exact scenario is refused.
       - An admin can set their own UPN and a grader's.
       - The UPN-twice mismatch is refused.
       - Other admins are notified and the actor is not.
       - The `viaAdminSetUpn` audit is present.
       - e2e: no Set UPN control on another admin's row.

## LOW
2. **The HandOff guard is released too early.**
   - Remove the 10 s re-arm timer. A top-level form POST either navigates or shows the browser's own error page, so
     there is no state that "failed but stayed on the page".
   - Release the guard only on `pageshow` with `persisted`, and clear every timer on unmount and on `pageshow`.
   - Update the unit test.
3. **Remove dead code:** delete the `username = upn` half of `takenBy` (`microsoft/gate.ts:42`). It cannot match,
   because `findUser` already searched `username = upn`. Keep the email half and its tests.

## Definition of Done (unchanged)
- `apps/web`: lint (0 warnings), `npm run typecheck`, `npm test`, `npm run test:clock`, build, test:e2e.
- Repo root: `npm run test:deploy`.
- `services/relay`: lint, tsc, vitest.
- Refresh the `s14-users-upn` screenshots.
