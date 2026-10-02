# S14 brief — worker `rosgrader-s14-msauth` (Opus high, local session; auth is core) — Sign in with Microsoft

**Goal (one line):** users sign in with the standard Microsoft redirect in their own browser (passkeys and
Authenticator work, the app never sees passwords) and return to ROSGrader signed in. Moodle access becomes an
admin-connected resource, separate from sign-in.

**User decision 2026-10-02** (PLAN §3 "Sign in with Microsoft"). The live test showed that TalTech accounts can use
passkey-only MFA, which no server-side relay can perform. Read first: `docs/PROGRESS.md` → `docs/PLAN.md` §3 ("Sign in
with Microsoft", "Admins & access", "Admin governance", "Safe mode", "Admin review before publish") →
`docs/runbooks/microsoft-app-registration.md` → `src/lib/auth/**` (gate, session, cookie, origin, users,
governance, `uniid/*`: precheck, finish, relay-provider, manual, moodle-identity) → `src/app/login/**` →
`src/proxy.ts` → `src/app/(app)/_lib/sync.ts` and every use of `encMoodleToken` / `ownMoodleToken` (sync, admin
tasks, publish, review actions) → `node_modules/next/dist/docs/` (route handlers, cookies in Next 16).

## Rules
- Local session, branch **`s14-msauth`** from `main`, worktree `/Volumes/PortableSSD/Projects/IAS0220_grading-s14`.
  Draft PR `S14: Sign in with Microsoft`. No merge, no push to main. Conventional commits, no AI trailers.
- Allowed paths:
  - `apps/web/src/lib/auth/**` and `apps/web/src/lib/moodle/access/**` (new);
  - `apps/web/src/app/login/**` and `apps/web/src/app/(app)/admin/{users,settings,moodle}/**`;
  - every caller of `encMoodleToken`/`ownMoodleToken` (switch to the new access API only);
  - `apps/web/src/proxy.ts` (public callback route);
  - `apps/web/src/lib/db/**` (additive migration);
  - `apps/web/e2e/**`, `docs/runbooks/**`, `deploy/install.sh` (env template keys only), `apps/web/.env.example`.
- **One new dependency allowed:** `openid-client` v6 (panva; it depends on `oauth4webapi` and `jose`). Pin the exact
  version. Nothing else. No hand-rolled JWT verification.
- TDD. **No network in tests**: a fake OIDC provider (discovery, JWKS, token endpoint) on loopback for unit and e2e,
  signing with a test key. Synthetic data. Files < 800 lines.

## Design
1. **Config** (env, validated at boot; the feature is off if any is missing): `MS_TENANT_ID`, `MS_CLIENT_ID`,
   `MS_CLIENT_SECRET`, optional `MS_AUTHORITY` (default `https://login.microsoftonline.com/<tenant>/v2.0`; tests
   point it at the fake provider). The redirect URI is `${ROSGRADER_BASE_URL}/login/microsoft/callback`.
2. **Flow** (authorization code + PKCE + `state` + `nonce`, confidential client):
   - `/login/microsoft` (POST from the login button; also GET with an invite token carried over) creates a
     short-lived encrypted, httpOnly, SameSite=Lax cookie with state, nonce, code_verifier, the invite token and
     `next` (validated by the existing redirect guard). It then redirects to Microsoft with `scope=openid profile
     email`, `response_mode=query` and `prompt=select_account`.
   - `/login/microsoft/callback` validates `state`, exchanges the code, and verifies the ID token with openid-client:
     issuer equals the tenant issuer exactly, `aud`, `nonce`, `exp` and `tid` equal `MS_TENANT_ID`.
     Identity = { oid, tid, upn/preferred_username, email, name }.
3. **Gate** (reuse S1/S6 rules; nothing else may relax):
   - an existing user is matched by **bound `msOid`** first;
   - otherwise by UPN or email equal to the stored email or username, and then `msOid` is bound (audited);
   - otherwise a valid invite (bound email equal to the UPN or email);
   - otherwise the bootstrap admin email equal to the UPN or email;
   - otherwise **refused** with the generic "not invited" message, and nothing stored except an audit entry.
   - A user already bound to another `msOid` is refused with `identity_mismatch`.
   - Deactivated users and governance state are re-read.
   - Create the normal session (the existing cookie and 7-day cap) with `authMethod: microsoft`.
4. **Moodle access, decoupled** (`lib/moodle/access`):
   - `moodle_connections`: userId, encToken, moodleUserId, username, capabilities, connectedAt, lastOkAt, status.
     Migrate existing `users.encMoodleToken` into it.
   - **Admin → Moodle connection** page: "Connect my Moodle access" through (a) the relay, if enabled and it
     works for that admin, or (b) the paste-a-link flow, with the clearest possible instructions and a "copy this
     link" helper. It shows status, capabilities and last success, plus a disconnect button. The Moodle user must be
     the same person (`moodleUserId` binding, and the username or email equal to the signed-in identity).
   - `serviceAccess(db, courseId)`: the access used for **sync and file downloads**. Prefer the reviewer's
     connection, then any connected admin. When none exists, show "Connect Moodle access" to admins and "Waiting
     for an admin to connect Moodle" to graders.
   - `publish` uses **the reviewer's own** connection (S9 rule unchanged); without it, publishing is refused with a
     link to connect.
   - Graders never need a Moodle token. Remove the relogin notice for them, and turn it into an admin notification
     (S12 later) when the service access expires.
5. **Login page:**
   - A big "Sign in with TalTech (Microsoft)" button.
   - The relay form appears **only if an admin enabled it** (Admin → Settings → Sign-in options; default off), as
     "Other sign-in options".
   - The manual token sign-in stays as the existing escape hatch.
   - Invite links go to `/login?invite=…`, which carries the invite through the Microsoft round trip.
   - Errors: cancelled, not invited, a wrong tenant, admin approval needed (`AADSTS90094/65001` mapped to "TalTech
     needs to approve ROSGrader — admins: see the runbook"), and an expired state.
6. **Security:**
   - The callback route is public, rate-limited, and accepts only GET with code/state/error.
   - Cookies are `__Host-` in production. There is no token storage from Microsoft: we don't keep access or refresh
     tokens, only the identity.
   - CSP is unchanged: no external scripts; the redirect is a top-level navigation.
   - Audit `login.microsoft` (success or refusal reason).
7. **Safe mode:** no interaction (sign-in is local plus Microsoft; Moodle reads only).
8. **Runbook:** keep `microsoft-app-registration.md` in sync. Write `moodle-connection.md` (how admins connect or
   reconnect, and what graders see).

## Tests
- Unit, against the fake provider:
  - happy path for each gate branch;
  - every refusal: not invited, deactivated, a wrong `tid` or `iss`, a bad nonce or state, an expired ID token, an
    `aud` mismatch, an `msOid` conflict;
  - the invite carried through the round trip;
  - bootstrap by UPN;
  - `next` redirect validation;
  - the callback rate limit;
  - no access or refresh token stored;
  - `serviceAccess` choice order and the grader view without access;
  - publish refused without the reviewer's connection;
  - migration of existing tokens.
- **e2e** with the fake provider:
  - an admin signs in with Microsoft → connects Moodle (paste flow against the fake Moodle) → sync works;
  - a grader invited by email signs in with Microsoft and sees the queue **without** Moodle access;
  - an uninvited user is refused;
  - the relay button is hidden unless enabled.

## Definition of Done (reply to `rosgrader-grading-hub`)
From `apps/web` (`npm ci` in `services/relay` first): lint (0 warnings), typecheck, `npm test`, `npm run test:clock`,
build, test:e2e; `npm run test:deploy`. Run a `security-reviewer` agent on the diff and fix what it finds. Screens
(1440 and 390, light and dark): the login page, Admin → Moodle connection, and the grader waiting state.
