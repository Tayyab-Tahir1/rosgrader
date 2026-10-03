# Uni-ID live test (supervisor, on the Mac, with the user)

Goal: prove the relay signs a **real** TalTech account in to Moodle, capture what Microsoft actually shows, and
answer the open Moodle questions (web-service functions for a TA, `idnumber` availability). Everything stays on
the Mac; the database used is throwaway. The worker never saw real credentials — only the user types them.

## Safety — nothing changes for real students

This test only **reads**: login, `core_webservice_get_site_info`, and the probe's read calls
(`core_enrol_get_enrolled_users`, `mod_assign_get_assignments`). The probe checks whether `mod_assign_save_grade`
*exists* in the function list; it never calls it. No Google service account is configured, so nothing can be written
to a sheet, and no mail transport is set. On `main` nothing in the app calls a Moodle write function. From S5 onward,
safe mode (PLAN §3) enforces this in code; keep `ROSGRADER_SAFE_MODE` unset (= safe) for every test run.

## 0. Prerequisites

- Google Chrome installed (`/Applications/Google Chrome.app`), Node ≥ 20.9, a clone of branch `s6-relay`.
- The user present to type their Uni-ID password and approve MFA on their phone.

## 1. Start the relay (terminal A)

```bash
cd services/relay
npm ci
export RELAY_SHARED_SECRET=$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")
echo "$RELAY_SHARED_SECRET" > /tmp/rosgrader-relay-secret && chmod 600 /tmp/rosgrader-relay-secret
RELAY_BROWSER_CHANNEL=chrome RELAY_HEADLESS=1 npm start
# → {"event":"relay.listening","host":"127.0.0.1","port":7790,...}
```

Use `RELAY_HEADLESS=0` for a second run if something gets stuck, to watch the pages (the password field is masked).
Never set `DEBUG=pw:*` (the relay refuses to start with it).

## 2. Start the web app (terminal B)

```bash
cd apps/web
npm ci
cat > .env.local <<ENV
DATA_DIR=./.data-live
ROSGRADER_SECRET_KEY=$(node -e "console.log(require('crypto').randomBytes(32).toString('base64'))")
ROSGRADER_BOOTSTRAP_ADMIN_EMAIL=<the user's Moodle profile email, lower-case>
ROSGRADER_BASE_URL=http://localhost:3000
ROSGRADER_DEV_LOGIN=0
ROSGRADER_LOGIN_MODE=relay
ROSGRADER_RELAY_URL=http://127.0.0.1:7790
RELAY_SHARED_SECRET=$(cat /tmp/rosgrader-relay-secret)
MOODLE_URL=https://moodle.taltech.ee
ENV
npm run dev
```

## 3. Sign in

1. Open <http://localhost:3000/login>. The user types their Uni-ID email + password in the **Sign in** panel (labelled *TalTech account*) and presses **Sign in**.
   The email must be the bootstrap email (first run) — anyone else needs an invite first (the relay is only
   contacted for admissible emails) — and it must equal the Moodle **profile** email.
2. Expected: "Signing in…" → one of **number match** (big number), **Check your phone** (push) or **Enter the code**
   → approve on the phone → redirect to `/admin/overview` (bootstrap admin).
3. Record, from terminal A, the sequence of `driver.page` kinds (e.g. `email → password → number_match → kmsi`)
   and any `attempt.error` `code`/`detail`. Nothing sensitive is in these lines.
4. Also try once: **Use a verification code instead** on the number/push screen (switch to TOTP), and **Cancel**.
5. Note the Moodle **username** of the account (Admin → Users after sign-in, or the profile page in Moodle): is it the
   full UPN (`first.last@taltech.ee`) or only `first.last`? Only in the second case set
   `ROSGRADER_MOODLE_USERNAME_LOCALPART=1` on the server ([microsoft-app-registration.md](microsoft-app-registration.md)).

### 3a. Passkey → other ways → method chooser (S16)

Start the relay with `RELAY_TRACE_PROOFS=1` in terminal A for this step (structure only, never text). With an account
whose Security info lists a passkey and Microsoft Authenticator (the user's own):

1. Sign in. Expected: "Signing in…" → **Choose how to verify** with Microsoft's own labels (Authenticator approval,
   code, text, call as the account has them; never the passkey) → pick **Authenticator** → number → approve → signed in.
2. From terminal A, record the `driver.other_way_shape` and `driver.proofs_shape` lines (tags, ids, roles,
   `data-value`s) and the `driver.page` sequence (expected `email → password → passkey → proof_choice → number_match
   → kmsi`). Confirm that the other-way control is `#signInAnotherWay` (or note what it is) and that the
   `data-value`s match `MS.proofTypes` in `services/relay/src/selectors.ts`.
3. Sign out and sign in again: the chooser is skipped (Authenticator remembered). Click **Use a different method next
   time** on the number screen; the next sign-in shows the chooser again.
4. If the account offers SMS or a call, try one: the code view says "Enter the code we texted to you"; a call shows
   **Answer the call** (record the call page's `driver.page` text, its timeout and denied texts are marked `?`).
5. Afterwards: restart the relay without `RELAY_TRACE_PROOFS`, and in a follow-up commit turn the confirmed `// ?`
   marks in `selectors.ts` into `// ✔`.

**Seen in the first live check (2026-10-02, v0.11.0, the user's account; structure only).**
- Email page: the combined page (`#i0116`, `#i0118`, `#idSIButton9`). ✔
- Attempt 1:
  - After the credentials, `login.microsoft.com` showed a passkey page (heading "Face, fingerprint, PIN or security key").
  - Its controls were `button#idBtn_Back` and the footer's `a#ftrTerms`, `a#ftrPrivacy` and `a#moreOptions[role=button]` ("…").
  - There was **no other-way link**, so the attempt ended with `needs_browser`.
  - Since then: the relay clicks **Back** once in that case (`#idBtn_Back`, or a button reading "Back"). This shares the once-per-attempt other-way budget. The log gets `driver.other_way {via: "back"}` and then `driver.after_other_way {via, kind}` with the page kind Back led to. A passkey page again still ends with `needs_browser` / `passkey_loop`.
- Attempts 2 and 3:
  - `login.microsoftonline.com` showed the **new-UI "Approve sign in"** page, with the action "Sign in another way" and the same footer.
  - The relay did not know that page and showed it as a guided step. The user approved on the phone, then came `kmsi` (`#KmsiCheckboxField`, `#idBtn_Back`, `#idSIButton9` ✔), then `moodle_home` ✔.
  - Since then:
    - A heading of exactly "Approve sign in" is recognised as `push`. It becomes `number_match` when a 1–3 digit number is visible: `#idRichContext_DisplaySign` / `#idRemoteNGC_DisplaySign` (new UI, seen live 2026-10-03) / `.displaySign` first, otherwise exactly one element inside the heading's card (`main` / `form` / `[role=main]`) whose own text is only 1–3 digits and stands alone. Elements that are hidden, screen-reader only, or inside links, buttons, labels, timers, live regions or alerts are skipped. With none or several candidates, or when the card does not ask for a number ("enter the number", "number shown", "type the number", "matching number"; `MS.numberShape.cues`), the page stays `push`, never a guess. Switching between `push` and `number_match` on one page keeps the 60 s idle limit running.
    - "Sign in another way" is found by its text (no known id), also for **Use a verification code instead**.
    - With `RELAY_TRACE_PROOFS=1` the page adds one `driver.approve_shape` line. It holds the tag, id, classes and role of the card, of the number candidates and the one picked, and of the "Sign in another way" control, plus `cue` (whether the card asks for a number: a boolean). It never holds the digits or texts. If the live page shows a number but `cue` is false, add its wording to `MS.numberShape.cues`.

For the next live check: confirm `driver.after_other_way` after Back, and the `driver.approve_shape` line. Then set the
number's real selector in `MS.numberDisplay` and turn the `// ? (live 2026-10-02: seen)` marks into `// ✔`.

If it fails: note `code`/`detail`, rerun with `RELAY_HEADLESS=0`, open DevTools on the stuck page, and compare the
ids/texts with `services/relay/src/selectors.ts` (entries marked `?` are unverified). Patch the table there.

## 4. Probe what the token can do

The token is stored AES-GCM encrypted in the throwaway DB. Load it into the environment **without printing it**:

```bash
cd apps/web
export MOODLE_TOKEN=$(node -e '
const Database = require("better-sqlite3"); const crypto = require("crypto"); const fs = require("fs");
const env = Object.fromEntries(fs.readFileSync(".env.local","utf8").split("\n").filter(Boolean).map(l => [l.slice(0,l.indexOf("=")), l.slice(l.indexOf("=")+1)]));
const row = new Database(env.DATA_DIR + "/rosgrader.sqlite", { readonly: true }).prepare("select enc_moodle_token t from users where role = ? and enc_moodle_token is not null").get("admin");
const [, iv, tag, ct] = row.t.split(".").map(p => Buffer.from(p, "base64url"));
const d = crypto.createDecipheriv("aes-256-gcm", Buffer.from(env.ROSGRADER_SECRET_KEY, "base64"), iv); d.setAuthTag(tag);
process.stdout.write(Buffer.concat([d.update(ct), d.final()]).toString("utf8"));')
cd ../../services/relay && COURSE_ID=37892 npm run probe
```

The probe prints only: which needed WS functions exist, course 37892 participant count, how many students have a
non-empty `idnumber` (a count), and assignment names + due dates. Paste that output into the PR / PROGRESS.
Also open **Admin → Users & invites → Moodle access**: it shows the same capability report as stored at login.

## 5. Manual fallback (admin switch, default off)

Not part of the sign-in flow: no message points to it. Only if the supervisor wants to check it still works: Admin →
Users & invites → Sign-in options → **Turn on**. Sign out, open `/login` → "Sign in with a Moodle token link
instead", follow the page (open link → cancel the app prompt → DevTools Console / Network `Location` → paste).
Expected: signed in as the same account. Turn it off again.

## 6. Clean up

```bash
unset MOODLE_TOKEN; rm -rf apps/web/.data-live apps/web/.env.local /tmp/rosgrader-relay-secret
```

The Moodle token stays valid for weeks. To revoke it: Moodle → user menu → Preferences → **Security keys** →
reset the "Moodle mobile web service" key.

## What to report back

- Page sequence per MFA method tried, and any selector that had to change (with the new id/text).
- The `driver.other_way_shape` / `driver.proofs_shape` lines from step 3a (structure only).
- Probe output (counts only).
- Whether `mod_assign_save_grade` / `mod_assign_get_submissions` are available to a TA token (PLAN §11, risk 2).
- Whether any redirect left `login.microsoftonline.com` (federation) — if so, its origin for `RELAY_IDP_ORIGINS`.
