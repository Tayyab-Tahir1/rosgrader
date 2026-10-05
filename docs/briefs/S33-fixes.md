# S33 fixes — round 1 (from the Opus security review of the S33a lib; PoCs confirmed)

Order: HIGH → MEDIUM → LOW → tests. **S33a** owns every lib item. **S33b** owns the items marked "UI". Each item gets a
test that fails before the fix. Same rules as the briefs: no Prettier, no commits, allowed paths unchanged.
Contract changes are marked **[contract]**. S33b wires them only after S33a confirms.

## HIGH
1. **An old set-up link skips the two-step code** (`lib/auth/password/links.ts:91-96`, `:43`; `accounts.ts:99-138`).
   - (a) Whenever a password is set (`createPassword`, `changePassword`, `usePasswordLink`, `acceptInvite`) **and**
     whenever two-step is turned on, mark every unused `password_tokens` row of that user as used.
   - (b) `usePasswordLink` reports `purpose: "reset"` whenever the user already had a password at use time, whatever
     the token was issued as.
   - (c) **UI** (`app/password/[token]/actions.ts:40-50`): when `result.twoStep` is true, always send the person to
     `/login?reset=1`, never start a session, whatever the purpose.
   - Tests: the PoC flow (set-up link issued → password created in Profile → two-step on → old link refused); a
     pending reset link is dead after `changePassword`.

## MEDIUM
2. **Hashing DoS through used or expired invite links** (`invites-accept.ts:51-57`; `hash.ts:47-49`).
   - Run `checkInvite` and the account-holding check **before** hashing (keep the re-check inside the transaction).
     Do the same for `usePasswordLink`: check the token status before hashing.
   - Cap the hash queue: when more than 20 are waiting, refuse with `DomainError("busy", "The server is busy — try
     again in a moment.")`. `signInWithPassword` maps busy to `{ ok: false, reason: "rate_limited", retryAfterSec: 5 }`.
   - **[contract]** `acceptInvite(db, token, input: { fullName; password; clientKey?: string }, now?)` and
     `usePasswordLink(db, token, password, now?, clientKey?: string)` apply a per-client limiter (10 per 15 min)
     when `clientKey` is given. Their failure unions gain `{ reason: "rate_limited"; retryAfterSec: number }`.
   - **UI:** pass `clientKey(await headers())` to both, and show the wait message.
3. **Code guessing too cheap** (`totp/store.ts:158-171`, `limits.ts:10`).
   - Add a daily cap of 20 failed codes per user per 24 h, then refuse (`rate_limited` with the wait).
   - On the first failed code in a 24 h window, send the user a `security_notice` (a new event `twostep_failed`):
     "Someone entered your password correctly but the authenticator code was wrong. If this wasn't you, change your
     password." At most one per 24 h.
4. **Limiter cost and memory** (`accounts.ts:72`; `uniid/client-limit.ts:22-30`).
   - Check the client limit first and return early (as `requestPasswordReset` does).
   - Key per-login limiters by `sha256(login)`.
   - Make `ClientLimiter` bounded: when it exceeds its cap, drop the oldest keys (Map insertion order), and prune
     expired keys at most once a minute, never on every call. It is shared with the relay, whose tests must stay
     green.

## LOW
5. **A user can be locked out by others' failures:** the per-login limiter counts **failures only**. Give
   `ClientLimiter` `blocked(key, now)` (peek) and `record(key, now)`, checked before hashing and recorded on failure.
   The per-client limiter still counts every attempt.
6. **Limiter key clash** (`accounts.ts:121`, `store.ts:48`): Profile re-auth (change password, two-step
   change/off) uses its own limiter or a namespace that a typed login can't produce.
7. **Forgot password reveals existence on error** (`links.ts:113-124`): wrap the issue/enqueue in try/catch (log
   the error class only) and always run the ≥400 ms wait.
8. **The /welcome window for other sessions:**
   - **[contract]** `createPassword(db, actor, password, now?, keepSessionToken?: string | null)` signs out the user's
     other sessions (keeping `keepSessionToken`'s).
   - **UI:** pass `await currentSessionToken()`.
9. **Moodle connect rule consistency:**
   - **[contract]** export `connectUnbound(user: Pick<User, "moodleUserId" | "msOid">): boolean` from
     `lib/moodle/access/connections.ts`, used by `saveConnection`.
   - **UI:** `app/login/relay/route.ts:68` uses `connectUnbound(user)`.
   - Audit the first binding as `moodle.bind` with `{ moodleUserId }`.
10. **Audit hash of a failed login** (`accounts.ts:53`): use an HMAC with a key derived from
    `ROSGRADER_SECRET_KEY` (pattern: `uniid/launch-token.ts:47-63`) instead of plain sha256.

## Done when
- **S33a:** `npx vitest run src/lib src/test src/proxy.test.ts` green, lint 0, typecheck 0; list the new tests per
  item. Then message the supervisor "fixes done" with the final signatures for items 2, 8 and 9.
- **S33b:** items 1c, 2-UI, 8-UI and 9-UI are wired, lint and typecheck are clean, then the full e2e as before.

# Round 2 (security re-review of round 1; probes in the reviewer's scratchpad reproduce R1 and R2)
- **R1 MEDIUM (S33a):** a cached rejected dummy hash creates an account-existence oracle (`hash.ts:95-101` + the queue cap
  at `:52`). If the first `dummy ??= hashPassword(...)` is refused as `busy`, the rejected promise stays cached. Every
  unknown, inactive or no-password login then answers `rate_limited` while a real account answers `invalid`, until
  restart. Fix: build the dummy outside the queue cap (a hard-coded valid `scrypt$15$8$3$…` string, or computed at
  module load bypassing the cap), and never cache a rejection. Test: saturate the queue on a cold module, then an
  unknown login and a known wrong password give the same result.
- **R2 LOW (S33a):** concurrent guesses get past the per-login limit (`accounts.ts:95` checks `blocked()`, and
  `failed()` records only after the hash). Fix: record a provisional hit at check time and remove it on success, or
  reserve and settle, so concurrent attempts count. Test: 22 concurrent wrong attempts → at most 10 reach scrypt.
- **Info (S33a):** `twostep_failed` also fires when the correct code is replayed or submitted twice (`store.ts:194`).
  Do not count it as a failure, and send no notice, when the typed code equals the code of `last_used_step` (an
  honest double submit).
- **R3 LOW (S33b UI):** `app/password/[token]/actions.ts:41-48` runs `updateFullName` before the two-step redirect, so
  a link holder can rename the account without the code. Move the name update after the `if (result.twoStep)
  redirect(...)` line.

# Round 3 — Opus code review of the UI half (no CRITICAL/HIGH) + R3 from the security re-review
Owner tags: **[A]** = S33a (lib), **[B]** = S33b (UI/e2e). [A] items first; [B] wires them once S33a confirms.

## MEDIUM
- **M1 [A][B] The "Move to passwords" card counts every pending invite as "old instructions".** As it stands,
  "Resend them" would revoke a link an admin just pasted.
  - [A] Add `invites.instructions` (integer, null = sent with the old Uni-ID wording) to migration 0026, which is
    still uncommitted: regenerate the snapshot and add a migration test. `createInvite`, `createEmailedInvite` and
    `resendInvite` set it to `2`. `pendingInviteSummary` returns `{ old: number; unbound: number }`, where `old` =
    pending, bound and `instructions IS NULL`. `resendPendingInvites` resends only those. **[contract]**: the field
    `bound` is renamed `old`.
  - [B] The card uses `old`. It disappears once `old`, `unbound` and the users without a password are all 0.
- **M2 [A][B] The Moodle key date uses the server's time zone, while the page uses Tallinn time.**
  - [A] In `lib/format` (next to `formatDateTime`) add `formatTallinnDate(d: Date): string`,
    `tallinnDateInputValue(d: Date): string` (yyyy-mm-dd in Europe/Tallinn) and
    `parseTallinnDateEnd(ymd: string): Date | null`. The last one returns the end of that day in Tallinn (DST-safe)
    and null for impossible dates (round-trip check, so 2026-02-31 → null).
  - [B] Use them in `admin/moodle/page.tsx:27,29` and `actions.ts:72`.
- **M3 [B]** In `app/login/actions.ts:93-94`, call `kickMailWorker()` on `wrong_code` and `rate_limited`, so the
  `twostep_failed` notice goes out promptly.
- **M4 [B]** `e2e/support/accounts.ts` `totpFromKey`: when the current step is already used, return the code for
  now + 30 s (the server accepts ±1). Sleep only within 3 s of a boundary, or when step+1 is also used. Add
  `test.setTimeout(120_000)` to the two-step tests as a safety margin.
- **M5 [B] Missing tests:**
  - add to `password.spec.ts`:
    - invite accept while signed in shows "You're signed in as…"; sign out, then the form appears
    - a **Gmail-invited admin connects Moodle through the relay connect flow** in the main run (flag off). This is
      the unbound binding that motivated S33; the relay e2e stack already runs in the main run.
    - a grader posting `purpose: "connect"` gets 403
    - the bulk "Email set-up links" click
    - the "Resend them" click (with an old-style invite seeded with `instructions = null`)
    - the sync-stopped banner and panel (seed an expired connection)
    - the `same=1` notice
    - `ValidUntilForm` set and clear
  - Rate limits in e2e: give each test context its own client key with
    `extraHTTPHeaders: { "x-forwarded-for": "10.33.<n>.<m>" }` in the accounts helpers. With trusted hops = 1 and
    no proxy in e2e, the app keys on that entry; in production Funnel appends the real one. That way the
    10-per-15-min accept and link limits and the 20-per-15-min sign-in limit aren't hit by the suite as a whole.
    Never add a test-mode bypass.

## LOW
- **R3 [B]** In `app/password/[token]/actions.ts:41-48`, move `updateFullName` **after** the `if (result.twoStep)
  redirect(...)`.
- **L1 [B]** Keep the typed Full name after a server refusal (echo it in the state and use it as `defaultValue`) in
  `AcceptInviteForm` and `PasswordLinkForm`.
- **L2 [B]** `admin/users/page.tsx:302,305`: accept the `resentall` / `setup` query values only when they match
  `/^\d{1,5}$/`.
- **L3 [B]** Hide "Reset two-step" on admin rows unless the viewer is the senior admin.
- **L4 [B]** `ERRORS` map: add `not_enabled` and `not_active`.
- **L5 [B]** The password link page says "This link was already used or was replaced by a newer one."
- **L6 [B]** Delete the `rg_2fa` cookie in `finishSignIn` and in the invite and password-link sign-ins.
- **L7 [B]** Copy and accessibility:
  - /welcome shows "Continue" once two-step is on
  - MoodleHealth reads "Expired — connected <date>"
  - on /admin/moodle, show only the panel (no banner)
  - the Users "Moodle access" note doesn't count password-only graders as unknown
  - move focus back to the code field after a wrong code and after "Set up"
- **L8 [A][B]**
  - [A] `usersWithoutPassword(db, excludeUserId?)`
  - [B] Pass the viewer's id, so the card matches what `sendSetupLinksToAll` sends.
- **L9 [B]** Deduplicate:
  - the mismatch string goes into `form-state.ts`
  - `DEMO_PASSWORD` is replaced by `E2E_PASSWORD`
  - `devAdmin` moves into `accounts.ts`
  - `S33_SCREENS_DIR` becomes `SCREENSHOTS_DIR`
- **L10 [B]** `e2e/screenshots-s5.spec.ts:46` uses `/Their email/`.

## Done when
- **[A]** vitest src/lib src/test src/proxy.test.ts + lint + typecheck are green → "round 3 lib done" with the
  signatures.
- **[B]** every [B] item is done, lint + typecheck + vitest src/app src/components + build are green, then the
  **full** `npm run test:e2e` (all three runs; load below 10; worktree still) and the screenshots re-captured.
