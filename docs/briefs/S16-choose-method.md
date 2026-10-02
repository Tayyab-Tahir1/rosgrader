# S16 brief — worker `rosgrader-s14-msauth` (now; S15 cancelled) — pick a relayable method instead of the passkey

**User decision and evidence (2026-10-02).** The user's TalTech Security info (mysignins.microsoft.com) lists:
- Password;
- **Microsoft Authenticator (passwordless sign-in, iPhone)**;
- **Passkey (device-bound, in Microsoft Authenticator)**;
- "You're using the most advisable sign-in method where it applies. Sign-in method when most advisable is
  unavailable: **Microsoft Authenticator - notification**".

So Microsoft picks the passkey first (system-preferred MFA). TalTech still allows Authenticator approval, reachable
through Microsoft's "Other ways to sign in" link. The relay currently gives up on the passkey page with
`needs_browser`. Make it take the other way, and let the user choose among the methods that can be relayed. A passkey
can never be relayed (a QR code or hybrid passkey needs Bluetooth near newpc).

**Update 2026-10-02 (user):** the user does **not** want the manual token sign-in; S15 is **cancelled** (do not open or continue it). Start S16 now from `origin/main`. You may bring over S15's e2e split (option A′: `playwright.microsoft.config.ts`, `e2e/support/servers.ts`, the `test:e2e` line in `apps/web/package.json`) because it makes the main e2e server match production (Microsoft off); nothing else from S15.

Branch **`s16-choose-method`** from `origin/main`. Draft PR
"S16: choose a sign-in method". The rules are the same as in S14 and S15.

**Allowed paths:**
- `services/relay/**`;
- `apps/web/src/lib/auth/uniid/**`;
- `apps/web/src/app/login/**`;
- `apps/web/src/components/auth/**`;
- `apps/web/e2e/**`;
- `docs/runbooks/{relay-ops,uniid-live-test}.md`.

## Relay
1. **On the passkey page, take the other way.**
   - Look for the link to another method, in this order:
     - `#signInAnotherWay`;
     - links or buttons whose text matches, case-insensitively, "other ways to sign in", "sign in another way",
       "i can't use my passkey", "use another method", or "use your password" (Microsoft sometimes offers the password
       again for passwordless accounts).
   - Click it at most **once per attempt**. If no such link exists, or the click leads back to a passkey page →
     `needs_browser`, as today.
2. **Passwordless Authenticator after the email.** Microsoft may skip the password and show "Approve sign in request"
   with a number, or "Use your password instead". Number match and push are already handled. Make sure that this
   path completes, and that "use your password instead" is not needed when the number match succeeds.
3. **Method chooser instead of the automatic pick.**
   - On `proof_choice`, read the visible options as `{ id, type, label }`:
     - `type` is one of `push` (PhoneAppNotification), `app_code` (PhoneAppOTP / third-party TOTP), `sms`
       (OneWaySMS), `call` (TwoWayVoiceMobile / TwoWayVoiceOffice), or `other`.
     - `id` is the option's `data-value`, or an index for unknown options.
     - `label` is Microsoft's own visible text, which is already masked (for example "Text +XXX XXXXXXX12"). Pass it
       through `maskPageText` and cap it at 80 characters. Never read or return any attribute value other than
       `data-value`.
   - Drop `other`, passkey, FIDO, Windows Hello and security-key options from what the user sees.
   - Then:
     - **0 relayable options** → `needs_browser`;
     - **exactly 1** → pick it automatically;
     - **2 or more** → emit a new state `choose_method { options }` and wait for a command `choose { id }`.
   - Waiting is idle-limited, like the other waits (reuse the push/TOTP idle limit).
   - Validate the `id` against the options that were offered. Anything else is ignored and traced.
4. **SMS** leads to the code-entry page. Reuse `totp_required` with a `via: "sms" | "app"` hint, so the UI shows the
   right words.
   **Call** leads to a waiting page: a new state `call_wait`, with copy along the lines of "Answer the call and press
   #". Add rules for detecting the call page and its timeout or denied pages. Mark selectors that were not checked
   live with `// ?`, as the existing ones are.
5. **Remember the choice, with the user in control.**
   - The web stores the last chosen **type** (never the label or the number) in an httpOnly, SameSite=Lax cookie
     with a 180-day life, on that browser only.
   - It sends the type with the next attempt as `preferredMethod`. The relay auto-picks that type if it is offered,
     and otherwise shows the chooser.
   - Nothing is stored on the server.
   - The chooser shows a **"Use a different method next time"** link that clears the cookie.
6. **Live-check aid.** When `RELAY_TRACE_PROOFS=1`, trace only the **structure** of the proof list and of the
   other-way link: their ids, `data-value`s, tag names and roles. Never their text. Off by default. Document it in
   `relay-ops.md`.

## Web
7. Add a **Choose how to verify** step to the login and Admin → Moodle connection flows:
   - buttons with an icon per type and Microsoft's label;
   - keyboard accessible;
   - the existing number-match, approve-wait, code and call-wait views follow it.
   - The code view says "Enter the code from your authenticator app" or "Enter the code we texted to you", depending
     on `via`.
8. **When nothing relayable is left** (the `needs_browser` that still happens after the other way was tried):
   - Microsoft configured → the S14 hand-off, unchanged.
   - Otherwise → **no manual page**. Show a clear, final message that tells the user how to fix it themselves:
     "Your account only offers a passkey here, which can't be used through ROSGrader. Open
     mysignins.microsoft.com/security-info, add or keep **Microsoft Authenticator** (notification), then try again."
     Link the address (top-level, `rel="noreferrer noopener"`). Remove "Use the manual sign-in" from every message.
   - The manual sign-in code stays (admin switch, default off); just never point users to it from the login flow.

## Tests
- **Relay** (pages served by the fake SSO, synthetic):
  - passkey page with "Other ways to sign in" → proof list → `choose_method`;
  - a list with a single push option → automatic number match;
  - `preferredMethod` auto-pick, and the chooser shown when that method is not offered;
  - SMS code;
  - call wait;
  - passkey with no other way → `needs_browser` → the self-help message (no manual link) when Microsoft is unconfigured;
  - the other-way link loops back to the passkey page → `needs_browser`;
  - only passkey/FIDO options → `needs_browser`;
  - a forged `choose` id → ignored;
  - labels capped and masked;
  - trace mode emits no text.
- **Web unit:** the cookie holds the type only, it is cleared, and it is never sent to the server's own logs.
- **e2e:**
  - password → passkey → other ways → chooser → Authenticator → number shown → approve → signed in;
  - SMS code path;
  - the remembered choice skips the chooser on the next sign-in.
- **Screens** at 1440 and 390, light and dark: the chooser, the SMS code view and the call wait view.

## Definition of Done
- From `apps/web`: lint (0 warnings), `npm run typecheck`, `npm test`, `npm run test:clock`, build and test:e2e.
- From the repo root: `npm run test:deploy`.
- In `services/relay`: lint, tsc and vitest.
- Run a security-reviewer pass and fix what it finds.
- Reply to `rosgrader-grading-hub` with the PR number, head sha, the command tails, the review findings and the
  screenshot paths.
- **Live check** (the supervisor arranges it with the user after the merge): with `RELAY_TRACE_PROOFS=1` on newpc,
  sign in once with the user's account. Confirm the other-way link and the `data-value`s, and turn the `// ?` marks
  into `// ✔` in a follow-up commit.
