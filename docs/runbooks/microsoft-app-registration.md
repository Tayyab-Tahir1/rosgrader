# Register ROSGrader with Microsoft (for "Sign in with TalTech")

You do this once (about 10 minutes). Nothing here is secret except the **client secret** in step 5, which goes only
into newpc's settings file, never into chat or the repository.

## 1. Try inside TalTech's Microsoft tenant first (best)
1. Open **https://entra.microsoft.com** and sign in with your TalTech account.
2. Go to **Identity → Applications → App registrations → + New registration**.
   - If you don't see "New registration", or it says you lack permission, TalTech doesn't let users register apps.
     Go to section 3.
3. Fill in:
   - **Name:** `ROSGrader`
   - **Supported account types:** *Accounts in this organizational directory only (TalTech only — Single tenant)*
   - **Redirect URI:** platform **Web**, value `https://newpc.tail7ead09.ts.net:8443/login/microsoft/callback`
4. Press **Register**.

## 2. After registering
1. On the app's **Overview** page, note the **Application (client) ID** and **Directory (tenant) ID**. These are not
   secret; you can paste them in chat.
2. **Authentication** → under *Web → Redirect URIs* also add
   `https://rosgrader.tail7ead09.ts.net/login/microsoft/callback` (the permanent address from S13). Leave "Implicit
   grant" unticked. Save.
3. **API permissions:** keep only *Microsoft Graph → User.Read (delegated)*; that is the default. Add nothing else.
4. **Token configuration → + Add optional claim → ID token:** tick `email`, `upn` and `preferred_username`. Accept the
   prompt. Optionally also tick `acct` (0 = member of the tenant, 1 = guest): ROSGrader refuses any `acct` other than
   0, a stricter guest check than the `idp` claim and `#EXT#` UPN it already uses.
5. **Certificates & secrets → + New client secret:** description `rosgrader-newpc`, expiry **24 months**. **Copy the
   Value right away** (it is shown only once). Put it on newpc:
   ```
   ssh -t newpc 'nano ~/.config/rosgrader/env'
   ```
   `install.sh` already left three commented lines there (`# MS_TENANT_ID=` …): remove the `# ` in front of each and
   fill them in (or add the lines if they are missing):
   ```
   MS_TENANT_ID=<Directory (tenant) ID>
   MS_CLIENT_ID=<Application (client) ID>
   MS_CLIENT_SECRET=<the Value you copied>
   ```
   Save (Ctrl+O, Enter) and exit (Ctrl+X), then restart: `ssh newpc 'systemctl --user restart rosgrader-web'`.
   Tell the supervisor "registered"; don't paste the secret.
   - The feature stays **off** until all three are set and valid (tenant and client id must be GUIDs). The server log
     then says `Sign in with Microsoft is off: …`, naming the key, never its value.
   - ROSGrader's redirect URI is always `<ROSGRADER_BASE_URL>/login/microsoft/callback`; it must be listed in step 2.2.
   - `MS_AUTHORITY` is not needed: it defaults to `https://login.microsoftonline.com/<tenant>/v2.0`.
6. The first time you sign in through ROSGrader, Microsoft may ask you to **accept the permissions** ("View your basic
   profile"). If it says **"Need admin approval"**, TalTech requires IT to approve apps: see section 3, step 2.

## 3. If TalTech blocks it
1. Ask TalTech IT (helpdesk) to either register the app as above, or approve it. Suggested text:
   > Hello, I built ROSGrader, a grading tool for the course IAS0220 (used by the course's teaching assistants only,
   > invite-only). I would like to use "Sign in with Microsoft" (OpenID Connect, delegated User.Read only, sign-in and
   > basic profile — no mail, files or other data). Could you register a single-tenant app "ROSGrader" with redirect
   > URIs https://newpc.tail7ead09.ts.net:8443/login/microsoft/callback and
   > https://rosgrader.tail7ead09.ts.net/login/microsoft/callback, or grant admin consent to the one I registered?
   > Client ID: … Thank you, Tayyab Tahir.
2. While waiting, admins can still sign in with the paste-a-link fallback; graders wait for the app.

## What people see after this
- **Sign-in page:** Uni-ID email + password first (the relay). Below it, **Sign in with Microsoft instead** opens
  Microsoft's own page in the user's browser (account picker; passkeys, Face ID and Authenticator all work there).
- **Hand-off:** if Microsoft asks the relay for something only the user's browser can do (a passkey or "face,
  fingerprint, PIN or security key", security-info setup, an unknown page), the relay attempt is cancelled at once and
  the page says *"Microsoft needs you to finish one more step yourself. Taking you to Microsoft…"*; after 2 s (or on
  **Continue**) Microsoft opens with the typed email pre-filled, and then sends the user back, signed in.
- **Admin → Settings → Sign-in options:** *Password sign-in* (on by default; off = only the Microsoft button) and the
  *Guided step* (off by default while Microsoft is configured; on = show unknown Microsoft pages to the user instead of
  handing off). Without the three `MS_*` values both stay on, as before.
- **Moodle access is separate** from sign-in: admins connect it in Admin → Moodle connection
  (`docs/runbooks/moodle-connection.md`). Graders never need it.
- The gate is unchanged: invite-only, bootstrap admin, deactivation and admin governance. An existing ROSGrader user is
  found by the account's **UPN** (`preferred_username`) equal to their stored username first, else their stored email
  when that email is vouched (S26b: it came from Microsoft or an invite bound to it; or an admin's email is
  `ROSGRADER_BOOTSTRAP_ADMIN_EMAIL`) — never by the `email` claim; the `email` claim only counts for an invite bound to that address and for the bootstrap admin, where an admin
  chose the address. The first Microsoft sign-in binds the account's Entra object id to the ROSGrader user (audited,
  `auth.ms_bound`); a different Microsoft account for the same email is refused afterwards.
- Someone who joined through Microsoft and later signs in with the password form (or connects Moodle) must use the
  Moodle account whose **username** is their full UPN; a Moodle account that only shares their profile email is
  refused with *"This Moodle account doesn't match your TalTech sign-in. Use Sign in with Microsoft."* (on Admin →
  Moodle connection: *"This Moodle account isn't yours: its username must be your TalTech username (…)"*). If this
  Moodle's usernames have no domain (`first.last`), set `ROSGRADER_MOODLE_USERNAME_LOCALPART=1` so the UPN's part
  before `@` matches; the Uni-ID live test (`uniid-live-test.md`, step 3.5) shows which applies.
- **An existing user whose stored email is not their UPN:** in Admin → Users, set their **TalTech username (UPN)**,
  typed twice (only while they are not yet linked to a Microsoft account). Their next Microsoft sign-in then links by
  that UPN (audited `auth.ms_bound` with `viaAdminSetUpn`). Admins set it for graders and for **themselves only**:
  another admin's row has no control (`admin_upn_self_only`), so no admin can sign in as another. Every other active
  admin gets an email (via the outbox, so Safe mode holds it like any mail): "<admin> set the TalTech username of
  <user> to <upn>". ROSGrader keeps no Microsoft access or refresh token, only the identity.
- **A Moodle-origin user refused on their first Microsoft sign-in.** Their stored email is their Moodle profile email,
  which they could edit, so it does not link them (it could be set to someone else's UPN). The refusal is audited as
  `auth.ms_upn_needed` on that user (Admin → Audit), with the account's name and the name Microsoft reports
  (`microsoftName`). **Check they are the same person first** — the email was set by the account's owner, who could
  have used someone else's UPN. Then set their TalTech username (UPN) in Admin → Users (above); their next Microsoft
  sign-in links by the UPN. Uni-ID sign-in keeps working meanwhile.

## When sign-in with Microsoft fails
| Message on the sign-in page | Meaning / what to do |
| --- | --- |
| "TalTech needs to approve ROSGrader — admins: see the runbook" | `AADSTS65001` / `AADSTS90094`: users may not consent. Section 3, step 2 (admin consent). |
| "That Microsoft account isn't a TalTech account" | Wrong tenant (`tid`/issuer), or a personal or guest account (`AADSTS50020`). Guests invited into the TalTech tenant (an `acct` claim other than 0, an `idp` claim or a `#EXT#` UPN) are refused too: their email is chosen outside TalTech. |
| "That sign-in took too long or was started in another tab" | The 10-minute flow cookie expired or did not match; start again. |
| "Microsoft's answer couldn't be verified" | ID token signature, audience, nonce or expiry failed. Check the server clock and `MS_CLIENT_ID`. |
| "Microsoft didn't complete the sign-in" | Token exchange refused: usually an expired or wrong `MS_CLIENT_SECRET` (see below). |
| "You're signed in, but not invited" | Not an active user, invite or the bootstrap admin. Send an invite (bound to their UPN or email). An existing user whose stored email is not their UPN, or a Moodle-origin user (`auth.ms_upn_needed` in Admin → Audit): set their **TalTech username (UPN)** in Admin → Users. |

Turning password sign-in off (Admin → Settings → Sign-in options) hides the Uni-ID password form and refuses relay
attempts. The manual token sign-in stays as the escape hatch; switch it off separately if it is on.

Every outcome is in Admin → Audit log as `login.microsoft` (`result`: success, refused or failed, with the reason);
hand-offs are `login.handoff`.

## Renewing the secret
Secrets expire (24 months). A month before, create a new one in the same place, replace `MS_CLIENT_SECRET` on the
server, then restart: `systemctl --user restart rosgrader-web`.
