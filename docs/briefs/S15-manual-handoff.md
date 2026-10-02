# S15 brief — worker `rosgrader-s14-msauth` (continuing) — manual sign-in as the automatic hand-off

**User decision (2026-10-02):** TalTech blocks app registration (Entra: "You don't have access", 401 on the admin
center and on App registrations), and the user will not ask IT. So **Microsoft sign-in stays unconfigured**. The
**manual token sign-in** (`/login/manual`) becomes the normal hand-off target, and it must be as easy as possible.
On newpc, `ROSGRADER_MANUAL_LOGIN=1` is now set.

Branch **`s15-manual-handoff`** from `origin/main` (v0.10.0, `dc89cb0`). Use a new worktree or reuse the S14
worktree on a new branch. Draft PR "S15: manual sign-in hand-off". Same rules as S14: TDD, synthetic data, no network
in tests, no merge, no force push, no AI trailers, no newpc, no `.env` reads.

**Allowed paths:**
- `apps/web/src/app/login/**`
- `apps/web/src/lib/auth/uniid/**`
- `apps/web/src/lib/auth/microsoft/handoff*` (if the hand-off helper lives there)
- `apps/web/src/components/auth/**`
- `apps/web/src/app/(app)/admin/{settings,moodle}/**` (only if the shared copy-helper component is reused there)
- `apps/web/e2e/**`
- `docs/runbooks/{relay-ops,moodle-connection,microsoft-app-registration}.md`

## What to build
1. **Hand-off target when Microsoft is not configured.**
   - **Today:** a relay outcome that needs the user's browser (`needs_browser`, `unsupported_mfa`,
     `interaction_required`, or a guided step while the guided step is off) shows a dead-end message: "Microsoft asked
     for a step this page can't do for you…".
   - **New rule:**
     - **Microsoft is configured:** the S14 hand-off stays as it is.
     - **Microsoft is not configured and manual sign-in is enabled:** hand off to **`/login/manual`**. Cancel the relay
       attempt the same way. Carry `invite` and `next`, plus `email` as a display-only hint; the email must never be
       trusted for the gate.
     - **Microsoft is not configured and manual sign-in is disabled:** keep today's behaviour, the guided step and
       then the message.
   - **The hand-off notice:** "Microsoft needs you to finish one more step in your own browser. Taking you to the
     Moodle sign-in…". Use the same 2 s countdown plus Continue, and the same single-submit guard. This is a
     same-origin GET navigation, so no POST is needed.
2. **A much easier `/login/manual`, with the same security.**
   - **Step 1 button:** a big **"Open Moodle sign-in"** button opens the launch URL in a new tab
     (`window.open(url, "_blank", "noopener")`). It is still a real link without JS.
   - **Browser-specific step 3:** show only the steps for the detected browser (UA sniffing is fine, because it only
     picks the text). Keep a "Other browser?" disclosure with all variants.
     - **Chrome or Edge on macOS:** ⌥⌘J. **On Windows or Linux:** Ctrl+Shift+J. Then copy the red "Failed to launch
       'moodlemobile://token=…'" line.
     - **Firefox:** describe the actual behaviour, verified in the e2e browser where possible or in Firefox docs.
       Otherwise use Ctrl+Shift+E (Network) → `launch.php` → *Location*.
     - **Safari:** Develop menu → Show Web Inspector → Network → `launch.php` → *Location*. Mention that the Develop
       menu must be enabled first (Settings → Advanced).
   - **Lenient parsing:**
     - The textarea accepts the whole pasted console line, or the line with extra text and quotes around it.
     - The server extracts the first `moodlemobile://token=<base64>` match, or a bare `token=<base64>`.
     - Validate it exactly as today: the passport md5, the TTL and the signature.
     - Show a clear inline error when nothing matches: "That doesn't contain a moodlemobile://token=… link".
   - **"Paste from clipboard" button:** `navigator.clipboard.readText()`, only after a click. Hide it when the
     clipboard API is unavailable, and fall back to manual paste on permission denial.
   - **Auto-submit:** submit automatically as soon as a valid-looking link is pasted (client-side shape check only).
     The server still validates everything.
   - **Timer:** show a live "valid for mm:ss" countdown for the 15-minute form. When it expires, show "Start again",
     which reloads the page with a fresh passport.
   - **Prefilled email:** shown as "Signing in as <email>?" when present. It is display only.
3. **Return:** after a successful paste, go to `next` (validated by `safeNext`) or home, exactly as the existing
   finish does.
4. **Copy:**
   - Remove "Use the manual sign-in or ask an admin" from the dead-end message wherever manual sign-in is enabled.
   - Make sure the login page shows a visible "Signing in with a passkey? Use the Moodle link sign-in" link to
     `/login/manual` whenever manual sign-in is enabled. That gives users a direct route without trying the password
     first.
5. **Admin → Moodle connection paste flow:** reuse the same improved helper component (open button, browser steps,
   clipboard, lenient parse), if the shared component makes that cheap.

## Tests
- **Unit:**
  - hand-off target selection for all 3 configurations;
  - lenient parser cases: the full console line, extra quotes, whitespace and newlines, a bare `token=`, two tokens
    (take the first), junk, an over-long input (cap it, e.g. 4 KB);
  - the passport/md5 validation is unchanged;
  - the email hint is never used by the gate.
- **e2e** (fake SSO/Moodle stack):
  - password sign-in hits the passkey page with Microsoft unconfigured and manual enabled → the hand-off notice →
    `/login/manual` with `next` and the hint;
  - pasting the full console line from the fake Moodle signs in and lands on `next`;
  - with manual sign-in disabled → today's message;
  - the "Paste from clipboard" button, granting the clipboard permission in Playwright for Chromium.
- **Screens** at 1440 and 390, light and dark: the manual page (Chrome variant) and the hand-off notice.

## Definition of Done
- `apps/web`: lint (0 warnings), `npm run typecheck`, `npm test`, `npm run test:clock`, build, test:e2e.
- Repo root: `npm run test:deploy`.
- `services/relay`: lint, tsc and vitest (unchanged, but run them).
- Run a `security-reviewer` agent on the diff and fix what it finds.
- Reply to `rosgrader-grading-hub` with the PR number, head sha, the DoD tails, the review findings and how each was
  handled, and the screenshot paths.
