# S1 fixes — worker `rosgrader-s1-foundation` (same cloud session, branch `s1-foundation`)

Supervisor verification + independent security review of PR #2. Fix in this order, TDD (add a failing test
first for every behavioural item), then re-run the full DoD and update the PR description with the new outputs
and a "Fix round 1" section listing each item → commit hash. Same rules as `docs/briefs/S1-foundation.md`.

## CRITICAL — the branch does not build from a clean checkout
1. **`src/components/data/DataTable.tsx` (and anything else under a `data/` directory) was never committed**:
   the root `.gitignore` rule `data/` matched `apps/web/src/components/data/`. Supervisor's clean clone:
   `npm run build` → "Module not found: Can't resolve '@/components/data/DataTable'" (imported by
   `src/components/admin/UserTables.tsx`, `src/components/mockup/QueueTable.tsx`, `src/app/mockup/overview/page.tsx`).
   Fix: in root `.gitignore` anchor the runtime-data rules to the repo root (`/data/`, `/DATA_DIR/`; keep `.data/`
   anywhere), then `git status --ignored` to find every ignored source file and commit them. If the files are
   gone from your container, recreate them. **Prove it**: fresh `git clone` of the branch into a temp dir →
   `npm ci && npm run build && npm test` must pass; paste that output.
2. `npx tsc --noEmit` on a clean checkout fails with `Cannot find name 'PageProps'` until Next generates its
   types. Add `"typecheck": "next typegen && tsc --noEmit"` to `package.json`, use it in CI, and document it as
   the DoD typecheck command.

## MEDIUM (security review)
3. **Invites outlive their creator's admin rights** (`users.ts` `setActive`/`changeRole`, `gate.ts` redeem).
   A deactivated or demoted admin's unused invites still mint users (incl. admins). Fix both:
   (a) in the same transaction as deactivate / admin→grader demotion, revoke that user's unused invites (audit);
   (b) at redemption refuse (`invite_revoked`) unless the creator is still an **active admin**. Tests for both.
4. **Grader code can be taken or changed freely** (`setGraderCode`, schema `grader_code` not unique). The code
   is how grades are attributed in the responses sheet. Add a unique index (additive migration), set-once for
   graders (subsequent changes only by an admin, audited), friendly error on collision. Tests.

## LOW (fix now — cheap, and #5 must precede the real login in S6)
5. **Bind accounts to the Moodle identity**: on first successful login store `moodleUserId`; afterwards, an
   identity whose email matches but whose `moodleUserId` differs is **refused** (`identity_mismatch`, audited);
   never overwrite `moodleUserId`/`username` from a later login. Bootstrap admin binds on first login too. Tests.
6. **Dev login needs a second, independent kill switch**: in addition to `NODE_ENV !== 'production'` and
   `ROSGRADER_DEV_LOGIN=1`, require `ROSGRADER_BASE_URL` to be `http://localhost…`/`http://127.0.0.1…`
   (refuse otherwise). Test.
7. **Absolute session lifetime + headers**: cap sessions at `createdAt + 7 days` regardless of sliding; name the
   cookie `__Host-rg_session` in production. Add security headers (`next.config.ts` `headers()` or `proxy.ts`):
   CSP (script-src 'self' + nonce if Next 16 supports it cleanly — read `node_modules/next/dist/docs/` for the
   CSP guide; otherwise a strict policy without inline scripts and explain), `X-Content-Type-Options: nosniff`,
   `Referrer-Policy: strict-origin-when-cross-origin`, `X-Frame-Options: DENY`, `Permissions-Policy` (camera,
   mic, geolocation off). E2E must still pass with zero console CSP errors.

## Supervisor product notes (mockup)
8. The queue mock shows auto-check results for students no one has opened yet. Per PLAN §3 "Autonomy trigger",
   analysis runs only when a grader opens a student: in `src/mock/` make every "To do" student that was never
   opened show the "Runs when you open" state; only In progress / Graded rows carry auto-check results.
   Regenerate the affected screenshots.

## Definition of Done (paste in the PR)
Fresh-clone proof from item 1, then from `apps/web`: `npm run lint` · `npm run typecheck` · `npm test` ·
`npm run build` · `npm run test:e2e`; `git diff --stat main...s1-foundation` (allowed paths only).
