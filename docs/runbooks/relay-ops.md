# Uni-ID relay — operations

`services/relay` signs a person in to TalTech Moodle on their behalf: it takes their Uni-ID email + password
from the web app, drives the Microsoft sign-in in a fresh headless **Google Chrome**, relays the MFA step back to
the web page, and returns the Moodle mobile web-service token. The web app turns that token into an identity
(`core_webservice_get_site_info` + `core_user_get_users_by_field`) and runs the invite-only gate.

```
browser ──/login/relay──▶ web app (Next.js) ──HTTP + x-relay-secret──▶ relay 127.0.0.1:7790 ──Chrome──▶ Moodle / Microsoft
                              │                                                         (one incognito browser per attempt)
                              └── Moodle REST (identity, capabilities) ◀── token ◀──────┘
```

## Environment

Relay (`~/.config/rosgrader/relay.env`, mode 0600; template `services/relay/.env.example`):

| Variable | Default | Meaning |
|---|---|---|
| `RELAY_SHARED_SECRET` | — (required, ≥ 32 chars) | Must equal the web app's `RELAY_SHARED_SECRET`. Every call except `/healthz` needs it in `x-relay-secret`. |
| `RELAY_PORT` | `7790` | Loopback port. The relay **always** binds `127.0.0.1`. |
| `RELAY_MOODLE_URL` | `https://moodle.taltech.ee` | Moodle `wwwroot`, no trailing slash (the token's md5 is checked against it). |
| `RELAY_IDP_ORIGINS` | `https://login.microsoftonline.com,https://login.microsoft.com` | Comma-separated origins where the email/password may be typed. Anything else → `interaction_required / untrusted_origin`. |
| `RELAY_BROWSER_CHANNEL` | `chrome` | Playwright channel. `chrome` = system Google Chrome (production). Empty = Playwright's Chromium (tests). |
| `RELAY_HEADLESS` | `1` | `0` opens a visible window (local debugging only). |
| `RELAY_ATTEMPT_TIMEOUT_MS` | `180000` | Hard limit per attempt (browser closed afterwards). |
| `RELAY_MAX_CONCURRENT` | `2` | Running attempts at once (more → HTTP 429 `busy`). |
| `RELAY_RATE_PER_EMAIL` / `RELAY_RATE_EMAIL_WINDOW_MS` | `5` / `300000` | Per-email sliding window (→ HTTP 429 `rate_limited` with `Retry-After`). |
| `RELAY_RATE_GLOBAL` / `RELAY_RATE_WINDOW_MS` | `20` / `900000` | Global sliding window. |
| `RELAY_WAIT_TIMEOUT_MS` | `60000` | Longest wait on one MFA page (number match, push, code entry, phone call, the method chooser) → `mfa_timeout (idle:<page>)`. Other pages: 20 s. |
| `RELAY_TRACE_PROOFS` | `0` | `1` adds two log lines for live checks (S16): `driver.other_way_shape` (the links and buttons on a passkey page) and `driver.proofs_shape` (Microsoft's method list and its options). They hold only tag names, ids, roles and `data-value`s, **never text**. Turn it off again after the check. |
| `RELAY_HUMAN_DELAY_MS` | `350-1100` | Random pause before each type/click. |
| `DEBUG` | — | Must **not** contain `pw:` (Playwright API logs would print typed text); the relay refuses to start. |

Web app (`apps/web/.env.local` / `~/.config/rosgrader/env`):

| Variable | Default | Meaning |
|---|---|---|
| `ROSGRADER_LOGIN_MODE` | `dev` | `relay` enables the real Uni-ID form on `/login`. |
| `ROSGRADER_RELAY_URL` | `http://127.0.0.1:7790` | Where the relay listens. |
| `RELAY_SHARED_SECRET` | — | Same value as the relay's. |
| `MOODLE_URL` | `https://moodle.taltech.ee` | Moodle REST endpoint for identity resolution. |
| `ROSGRADER_MANUAL_LOGIN` | `0` | `1` forces the manual token sign-in on (escape hatch when no admin can sign in to toggle it). |
| `ROSGRADER_TRUSTED_PROXY_HOPS` | `1` | Reverse proxies appending to `X-Forwarded-For` (Tailscale Funnel = 1). Web-side limits key on that hop from the right; entries further left are client-supplied and ignored. Serve the app on `127.0.0.1` so it's only reachable through the proxy. |

## systemd user unit (sketch for S7; the real one is `deploy/systemd/rosgrader-relay.service` — **no `PrivateTmp=` or other `Private*=`/`Protect*=` option: in a user manager they put the service in its own user namespace and headless Chrome loses its network**)

`~/.config/systemd/user/rosgrader-relay.service`:

```ini
[Unit]
Description=ROSGrader Uni-ID relay (127.0.0.1:7790)
After=network-online.target

[Service]
WorkingDirectory=%h/Projects/rosgrader/services/relay
EnvironmentFile=%h/.config/rosgrader/relay.env
Environment=NODE_ENV=production
ExecStart=/usr/bin/node node_modules/.bin/tsx src/main.ts
Restart=on-failure
RestartSec=5
NoNewPrivileges=yes
MemoryMax=1500M
TasksMax=512

[Install]
WantedBy=default.target
```

```bash
cd ~/Projects/rosgrader/services/relay && npm ci --omit=dev   # tsx and playwright-core are runtime deps; no browser download
systemctl --user daemon-reload && systemctl --user enable --now rosgrader-relay
curl -s 127.0.0.1:7790/healthz          # {"ok":true}
journalctl --user -u rosgrader-relay -f
```

Google Chrome must be installed system-wide (`google-chrome --version`; newpc has 143). Never run
`playwright install` on the server.

## Abuse controls (who can make the relay try a password)

1. **Pre-check (web).** `/login/relay` contacts the relay only when the typed email could be admitted: an active
   user, the bootstrap email while no admin exists, or a valid invite in the flow (and its bound email, if set).
   Anyone else gets the generic "isn't set up for ROSGrader" copy; the relay is not called and no relay budget is
   spent. Starts are padded to ~350–500 ms either way. So newpc can't be used to spray passwords at arbitrary
   TalTech accounts.
2. **Per-client limit (web):** 10 starts / 15 min per client (trusted proxy hop), checked before the body is read;
   bodies over 8 KB are refused. Manual token sign-ins have their own 10 / 15 min.
3. **Relay limits:** 2 concurrent attempts, 5 per email / 5 min, 20 overall / 15 min; MFA pages time out after 60 s,
   other pages after 20 s, the whole attempt after 3 min.

**Trade-off of the per-email limit.** Only pre-checked emails (known users, invitees, the bootstrap admin) reach
it, so it protects exactly those accounts from password guessing through us — and, symmetrically, someone who
knows a grader's email can burn that grader's budget and block their Uni-ID sign-in for up to 5 minutes at a time
(they still need a valid invite or a real user's email, and the per-client limit slows them). The short 5-minute
window keeps that lockout brief; Microsoft's own smart lockout still applies to real guesses. If it's abused,
admins can turn on the manual token sign-in, which doesn't use the relay.

**Manual token sign-in trust.** Whoever holds a valid Moodle mobile-app token for an account *is* that account (the
same trust the Moodle app gives it). The page issues a signed 15-minute passport, the pasted link's md5 must match
it and the site, the token must belong to the `moodle_mobile_app` service (its site info lists
`tool_mobile_get_config`), and S1's Moodle-user-id binding still applies.

## Logs

JSON lines on stdout. Events: `attempt.start` (attempt id + 12-hex **hash** of the email), `attempt.state`,
`driver.page` (`kind` + `origin` of every page seen), `driver.launch`, `attempt.done`, `attempt.error` (`code`,
`detail`), `attempt.rate_limited`, `attempt.busy`, `http.unauthorized`. S16 adds `driver.other_way` (the passkey
page's other way was clicked), `driver.method` (`type` picked, by the relay or the user), `attempt.choose` (`type`)
and `attempt.choose_refused` (an id that was not offered; nothing of it is logged). Passwords, tokens, email addresses and
page URLs with query strings are never logged; a redactor also scrubs each attempt's password (plain and
JSON-escaped, reference-counted, only secrets of ≥ 8 characters) from every line while it runs (tested:
`test/driver.test.ts` › "the password never appears in logs or attempt state", `test/logger.test.ts`).
No tracing, video, HAR or screenshots are ever recorded.

## Patching selectors after Microsoft changes a page

1. Find the attempt in the log. `attempt.error` gives `code`/`detail`; the `driver.page` lines before it show the
   last recognised page. Typical details: `stuck:<kind>` (we acted, the page stayed), `unexpected_page` (nothing in
   the table matched for 20 s), `untrusted_origin`, `input_missing`.
2. Reproduce locally with a visible browser: `RELAY_HEADLESS=0 npm start` (see the live-test runbook) and inspect
   the page's ids / texts with DevTools.
3. Edit **only** `src/selectors.ts`: `MS` (controls we type into/click) and `PAGE_RULES` (ordered page
   recognition; the first rule with a visible selector or matching text wins). Rules marked `?` are best guesses.
4. Mirror the change in the synthetic replica under `test/pages/` (same ids/texts) and run
   `npm run lint && npm run typecheck && npm test`.
5. Restart the unit. While it is broken, people can use Sign in with Microsoft where it is configured. (The manual
   token sign-in still exists behind its admin switch, default off; the sign-in flow never points users to it.)

## Passkeys and the method chooser (S16)

Microsoft offers a passkey first when the account has one (system-preferred MFA). A passkey can't be relayed, so:

1. On a passkey page the relay clicks the other way **once per attempt**: `#signInAnotherWay` first, otherwise a link
   or button whose text is "Other ways to sign in", "Sign in another way", "I can't use my passkey", "Use another
   method" or "Use your password". No such control → `needs_browser` / `passkey`; it leads back to a passkey page
   → `needs_browser` / `passkey_loop`.
2. On "Verify your identity" it reads the options as `{id, type, label}`: `id` = the option's `data-value`, `type` =
   `push` (PhoneAppNotification), `app_code` (PhoneAppOTP, SoftwareTokenBasedTOTP), `sms` (OneWaySMS), `call`
   (TwoWayVoice*). The label is Microsoft's own text, masked (digit runs, phone numbers, emails → •••) and cut to 80
   characters. Passkey, FIDO, Windows Hello, security-key and unknown options are dropped.
3. None left → `needs_browser` / `no_relayable_method`. One → picked automatically. Several → the state
   `choose_method` until the user picks (`POST /attempts/:id/choose {id}`; ids that were not offered get 400 and an
   `attempt.choose_refused` line), at most `RELAY_WAIT_TIMEOUT_MS`.
4. The web app remembers the **type** last picked in the user's own browser (`rg_method`, httpOnly, SameSite=Lax, 180
   days; nothing on the server) and sends it as `preferredMethod`: the relay picks that type when it is offered and
   shows the chooser otherwise. "Use a different method next time" deletes the cookie.
5. SMS ends on the code page (`totp_required` with `via: "sms"`), a call on `call_wait` until it is answered.

When `needs_browser` remains and Sign in with Microsoft is configured, the web app hands over to Microsoft (S14).
Otherwise it shows a self-help message: add or keep Microsoft Authenticator (notification) at
mysignins.microsoft.com/security-info. The selectors and texts for all of this are marked `?` in `src/selectors.ts`
until the live check (`RELAY_TRACE_PROOFS=1`, see the live-test runbook) confirms them.

## Known failure modes

| Symptom (web copy / relay code) | Likely cause | Action |
|---|---|---|
| `bad_credentials` | Wrong password or unknown account (`#passwordError` / `#usernameError`). | User retries (5 per 15 min). |
| `bad_credentials` right at the first Microsoft page, `driver.page` shows `kind=email` with `inputs` `i0116`, `i0118` | Microsoft's combined page (email and password boxes together). The driver fills both and clicks Next; if it ever logs `kind=password` for that page it typed only the password and Microsoft answered `#usernameError`. | Compare `inputs` in the `driver.page` log with the selectors in `src/selectors.ts`. |
| `mfa_denied` / `mfa_timeout` | Denied in Authenticator, not answered (Microsoft's timeout, or ours after 60 s on one MFA page: detail `idle:<page>`), or 3 wrong codes. | User retries and approves. |
| `needs_browser` + `passkey` / `passkey_loop` / `no_relayable_method` | A passkey page with no other way, an other way that leads back to a passkey, or a method list with only passkey / FIDO / Windows Hello / unknown options (S16). | Microsoft configured: the web app hands over to Microsoft. Otherwise the user adds or keeps Microsoft Authenticator at mysignins.microsoft.com/security-info. If the user has Authenticator and still sees this, run the live check with `RELAY_TRACE_PROOFS=1` and compare the shapes with `src/selectors.ts`. |
| `mfa_timeout` + `idle:proof_choice` / `idle:call` | The method chooser was not answered, or a call was not answered, within `RELAY_WAIT_TIMEOUT_MS`. | User retries. |
| `interaction_required` + `proof_up` | "More information required" (security-info registration). | User finishes it at moodle.taltech.ee in their browser. |
| `interaction_required` + `blocked` / `ms_error` | Conditional access, locked account, AADSTS error. | User signs in normally once / contacts TalTech IT. |
| `interaction_required` + `unexpected_page` or `stuck:*` | Only on a page whose origin is not in `RELAY_IDP_ORIGINS`. On allow-listed origins an unknown page (or a known page that does not go away) is shown to the user as a **guided step** instead: a viewport screenshot (password boxes painted over), masked texts and numbered controls; the user clicks a button/link or types into a text field, one action a second, and the attempt is extended when an action changes the page (4 min at most in total); a step nobody acts on for 60 s ends as `mfa_timeout` / `idle:guided`; a page whose frames hold inputs is not shown (`frame_input`). Main-frame navigations to origins outside the allow-list are blocked before any request (`untrusted_origin`). The log shows `driver.guided_step` (masked headings), `attempt.guided_action` (step, control kind) and, on every page change, `driver.page` with the masked title, headings, labels and input ids. The web app audits `login.guided_step` (masked headings only). | Read the masked headings in the log, then add the page to the selector table so it is handled without the user. |
| `interaction_required` + `untrusted_origin` | Login redirected to a host not in `RELAY_IDP_ORIGINS` (e.g. a federated IdP). The log line `driver.navigation_blocked` names the refused host (host and port only). | Verify the host is legitimate, then add its origin. |
| `moodle_error` + `moodle_unreachable (net::ERR_…)` | The relay's first navigation to Moodle failed; the log detail carries Chromium's error code (`net::ERR_INTERNET_DISCONNECTED`, `ERR_NAME_NOT_RESOLVED`, `ERR_CONNECTION_REFUSED`, or `timeout`). `ERR_INTERNET_DISCONNECTED` right after a deploy means the unit runs in a private namespace (see the unit note below). | Check network/DNS from newpc; make sure the relay unit has no `PrivateTmp=`/`Private*=` option. |
| `moodle_error` + `login_page` / `error_page` | Moodle rejected the OIDC callback (account not linked, auth_oidc error). | Check the account in Moodle. |
| `moodle_error` + `launch_no_token` / `token_*` | Mobile service disabled, `typeoflogin` changed, token md5 mismatch. | `tool_mobile_get_public_config`; check `RELAY_MOODLE_URL` exactly equals wwwroot. |
| `timeout` | 3 minutes passed (slow MFA, hung page). | User retries. |
| `busy` / `rate_limited` | Limits hit. | Wait; adjust limits only if real traffic needs it. |
| `identity_failed` (web) | Token OK but `core_user_get_users_by_field` gave no email, or Moodle down. | Check the capability report / Moodle status. |
| `not_invited` (web, relay never called) | Typed email is not an active user / bootstrap / invite email. | Invite them, or check the address they type. |
| `typed_email_mismatch` (web) | Signed in fine, but the Moodle profile email differs from the typed one. | They must type the address Moodle has (the invite must be for it). |
| `relay_unavailable` (web) | Relay down or secret mismatch (401 in relay log). | `systemctl --user status rosgrader-relay`; compare secrets. |
| Every attempt `internal` right after `starting` | Browser launch or in-page script failure (e.g. a loader injecting helpers into serialized functions). | Run `npm test` (includes a full login under tsx); check `google-chrome --version`. |
