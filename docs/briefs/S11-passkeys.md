# S11 brief — worker `rosgrader-s11-passkeys` (Opus high, local session; auth is core) — fast sign-in with passkeys

**Goal (one line):** after a user's first TalTech Uni-ID sign-in, they can add a **passkey** (Face ID, Touch ID,
Windows Hello, Android fingerprint or screen lock) and later sign in with one touch, without weakening the
invite-only, active-user and governance rules.

**Starts after S10 is merged.** Read first: `docs/PROGRESS.md` → `docs/PLAN.md` §3 rows "Fast sign-in with passkeys",
"Admins & access", "Login", "Admin governance", "Safe mode" → `src/lib/auth/**` (gate, session, cookie, origin,
users, governance, uniid) → `src/app/login/**` → `src/proxy.ts` (CSP nonce, public prefixes) →
`src/app/(app)/profile/**` → `src/app/(app)/admin/users/**` → `src/app/(app)/_lib/sync.ts` (`ownMoodleToken`,
relogin notice) → `node_modules/next/dist/docs/` for route handlers and server actions in Next 16.

## Rules
- Local session, branch **`s11-passkeys`** from `main`, worktree `/Volumes/PortableSSD/Projects/IAS0220_grading-s11`.
  Draft PR `S11: passkeys`. No merge, no push to main. Conventional commits, no AI trailers.
- Allowed paths: `apps/web/src/lib/auth/passkeys/**` (new), `apps/web/src/lib/auth/{session,gate,users,server}.ts`
  (hooks only: revoke on deactivate or demote, a session-creation helper), `apps/web/src/app/login/**`,
  `apps/web/src/app/(app)/profile/**`, `apps/web/src/app/(app)/admin/users/**`, `apps/web/src/proxy.ts` (public
  passkey endpoints only), `apps/web/src/lib/db/**` (additive migration, next number), `apps/web/e2e/**`,
  `docs/runbooks/**`.
- **One new dependency pair allowed:** `@simplewebauthn/server` + `@simplewebauthn/browser` (MIT, maintained; pin
  exact versions). Hand-rolled WebAuthn parsing is not allowed. No other deps.
- TDD; no network in tests; synthetic data; files < 800 lines. Use Playwright's **virtual authenticator** (CDP
  `WebAuthn.addVirtualAuthenticator`) for e2e.

## Design
1. **Model** (additive migration): `passkeys` with id, userId, credentialId (unique, base64url), publicKey, counter,
   transports, deviceName (user-editable, default from the user agent: "Mac · Safari"), aaguid, backedUp,
   createdAt, lastUsedAt and revokedAt (+ revokedBy, reason). At most **5 active passkeys per user**.
   `webauthn_challenges` stores the challenge hash, purpose (register | login), userId (register only), expiresAt
   (5 min) and usedAt; challenges are single-use.
2. **Relying party:**
   - `rpID` is the hostname of `ROSGRADER_BASE_URL`; `origin` is exactly `ROSGRADER_BASE_URL`, port included. A
     mismatch is refused.
   - `rpName` "ROSGrader". User verification **required** (biometric or PIN on the device). Resident or
     discoverable credentials are preferred, so login needs no username.
   - Attestation `none`.
   - On localhost in dev and e2e, rpID is `localhost`.
3. **Registration** (Profile → "Fast sign-in"):
   - Allowed only within **10 minutes of a Uni-ID sign-in**. Store `authMethod` and `authAt` on the session; a
     passkey session can't add passkeys. Otherwise the prompt is "Sign in with Uni-ID again to add a passkey".
   - Lists the user's passkeys (device name, created, last used), with rename and remove.
   - After the first successful Uni-ID sign-in, a one-time dismissible suggestion appears: "Sign in faster next
     time with Face ID / fingerprint".
   - Audit `passkey.add`, `passkey.remove` and `passkey.rename`.
4. **Login** (`/login`):
   - A **"Sign in with passkey"** button above the Uni-ID form. Also conditional UI (autofill) where the browser
     supports it.
   - Server verify: challenge valid and unused, `origin` and `rpID` match, user verification flag set, signature
     valid, counter increased (or both counters 0, for synced passkeys). Then **the passkey is active**, and **the
     user is active and still has their role**; governance state is re-read.
   - On success, create a normal session with `authMethod: passkey`, same cookie, same 7-day cap.
   - Any failure shows one generic message, "Passkey sign-in didn't work — use Uni-ID", with no account
     enumeration. Rate-limit per client with the existing limiter.
   - Audit `login.passkey` (success and failure, without credential ids in plain text; use a hash).
5. **Moodle access:**
   - A passkey session uses the user's stored encrypted Moodle token, as before.
   - When Moodle says the token is invalid or expired, the existing relogin notice appears, worded "Your Moodle
     access expired — sign in once with Uni-ID to refresh it". The user can still use local features until then.
   - Publish and sync need a valid token, as now.
6. **Revocation:**
   - Deactivating a user, removing an admin (governance), a demotion and an admin "Revoke passkeys" on the user page
     revoke all of that user's passkeys **and** sessions.
   - A removed user's passkey can never sign in, even if the DB row survived. The check is at login, not only at
     revoke time.
   - Admins see a passkey count per user, never key material.
7. **Safe mode:** no interaction; passkeys are local auth. Do not add any outbound call.
8. **Runbook** `docs/runbooks/passkeys.md`: what users do, how admins revoke, why a domain change needs re-adding,
   and recovery (Uni-ID always works).

## Tests
- Unit: registration only within 10 minutes of a Uni-ID sign-in and refused for passkey sessions; 5-passkey limit;
  challenge single-use and expiry; origin, rpID and user-verification checks; counter regression refused; login
  refused for revoked passkey, inactive user, removed admin and a user without an invite or user record;
  revocation on deactivate, demote and governance removal; audit entries; a generic error with no enumeration.
- **e2e** with a virtual authenticator:
  - dev Uni-ID sign-in → add passkey → sign out → sign in with passkey → lands on the queue;
  - rename and remove a passkey;
  - an admin deactivates the user → the passkey sign-in fails;
  - a passkey session can't add a passkey before a Uni-ID sign-in;
  - an expired Moodle token shows the refresh notice.

## Definition of Done (reply to `rosgrader-grading-hub`, paste in the PR)
From `apps/web` (`npm ci` in `services/relay` first): `npm run lint` (0 warnings) · `npm run typecheck` · `npm test` ·
`npm run build` · `npm run test:e2e`. Screenshots (1440 and 390 mobile, light and dark): the login page with the
passkey button, Profile → Fast sign-in, and the suggestion after the first sign-in. Run the `security-reviewer` agent
on the diff and fix what it finds.
