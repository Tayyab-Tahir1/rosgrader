# S6 fixes — worker `rosgrader-s6-relay` (same cloud session, branch `s6-relay`)

Supervisor fresh-clone verification of `d178c50`: relay lint/tsc ✓ · 47 tests ✓; web lint ✓ · typecheck ✓ ·
162 tests ✓ · build ✓ · **28 e2e** ✓. Independent security review (Opus): 0 CRITICAL, 3 HIGH, 3 MEDIUM, 4 LOW.
TDD (failing test with the exact scenario first), re-run the full DoD, add a "Fix round 1" section to the PR
description (item → commit → test). Same rules as `docs/briefs/S6-relay.md`.

## 0. Rebase first — S2 is merged
`git fetch origin && git rebase origin/main`. `main` now has migrations **0000–0004** (S2 added
`0003_multi_course`, `0004_task_removed_stale`). Renumber/regenerate your governance migration as **0005** with
drizzle-kit (journal + snapshot consistent), resolve conflicts, and prove a fresh DB migrates 0000→0005 in a test.

## HIGH
1. **Password can leak into the URL before hydration** (`components/auth/LoginPanel.tsx:66`): the `<form>` has no
   `method`; a submit before hydration (slow phone, JS error, CSP nonce issue) does a native GET
   `/login?email=…&password=…`. Fix: `method="post"` + an `action` that is harmless without JS (e.g. posts to a
   route that answers 400 without reading the body), and render the submit button **disabled until mounted**.
   E2E: submit with JS disabled → URL never contains `password`.
2. **Open login oracle** (`app/login/relay/route.ts:32-45`): anyone can make newpc try any TalTech email/password
   (password spraying from our IP, Entra lockouts, IP reputation). Fix: **before contacting the relay**, admit the
   attempt only if the typed email (normalised) is an **active user**, the **bootstrap admin email** (while no
   admin exists), or matches a **valid invite token** carried in the flow (and its `boundEmail`, if set). Otherwise
   respond with the same generic "not invited — ask an admin" copy **without** calling the relay and without
   revealing whether the email exists (constant-ish timing). Only pre-checked attempts count toward relay budgets.
3. **Governance bypass via promotion / reactivation** (`lib/auth/users.ts` `changeRole` / `setActive`), per the
   user's decision (PLAN §3 "Admin governance", updated below):
   - **Any single admin may add admins** (promote a grader or send an admin invite) — allowed, audited, and shown
     in the admin banner ("Grader Beta was made admin by Grader Alpha").
   - **Only admins whose `adminSince` is earlier than a proposal's `createdAt` may vote on it and count as
     eligible** (apply the cutoff in `tally` and in `proposeAdminRemoval`'s eligible count).
   - A passed **remove** proposal sets `active=false` **and** clears `role`→grader and `adminSince`; reactivating
     a deactivated former admin brings them back as **grader** (a fresh admin needs a new promotion, new
     `adminSince`). Direct removal by the senior of two does the same.
   - Seniority (`adminSince`) never survives demotion/deactivation.
   Tests: the three bypass scenarios from the review — (a) junior of two promotes a colluder during an open
   proposal → colluder cannot vote on it; (b) removed admin reactivated by a dissenter → comes back as grader;
   (c) target promotes allies after a proposal opens → allies don't count.

## MEDIUM
4. **Login lockout DoS** (`client-limit.ts:34-37`, relay `attempts.ts:38-44`): key clients on the hop set by the
   **trusted proxy** (config `ROSGRADER_TRUSTED_PROXY_HOPS`, default 1 = rightmost `X-Forwarded-For` hop added by
   Tailscale Funnel; direct connections use the socket address, never a client-supplied header); count toward the
   global budget only after the item-2 pre-check; add a ~60 s stuck timeout on the TOTP page (and any page) so two
   parked attempts can't hold both slots.
5. **Targeted lockout of a known grader** (per-email limiter): with item 2 it's limited to known users; also count
   per-email only pre-checked attempts and make the per-email window shorter (e.g. 5 / 5 min). Document the trade-off.
6. **Unbounded body** (`route.ts:35`): reject `content-length` > 8 KB (and bodies that exceed it while reading)
   **before** parsing; run the limiter first.

## LOW
7. New `POST /login/relay` cancels the attempt referenced by an existing `rg_uniid` cookie before starting another.
8. Log redactor: scrub the JSON-escaped form too, reference-count concurrent identical secrets, never register
   secrets < 8 chars (they'd redact ordinary words); keep it a second line of defence.
9. Manual token login: per-client rate limit; if the WS API lets you check the token's service
   (`core_webservice_get_site_info` → function list typical of `moodle_mobile_app`), require it; document that
   possession of a valid WS token = identity.
10. **Relay path: the typed email must equal the Moodle profile email** (lower-cased) — refuse
    `email_mismatch` otherwise (prevents claiming the bootstrap/invited email via an edited Moodle profile).
    Manual path: the Moodle profile email is the identity (unchanged), still subject to S1's `moodleUserId` binding.

## Definition of Done (paste in the PR)
`services/relay`: lint · `npx tsc --noEmit` · `npm test`. `apps/web`: lint · `npm run typecheck` · `npm test` ·
`npm run build` · `npm run test:e2e`. Plus: fresh-DB migration 0000→0005 test output.
