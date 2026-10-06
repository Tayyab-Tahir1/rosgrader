# Sign-in: email + password, authenticator app (S33, v1.1.0)

People sign in to ROSGrader with **their email (or their stored username) and a password**. A second step with an
authenticator app (Google or Microsoft Authenticator, any TOTP app) is optional. TalTech Uni-ID sign-in for people is
off; the Uni-ID relay is still used by **Admin → Moodle connection**, which never needs the flag below.

## What people do
- **Accept an invite.** Open the link in the invite mail. It shows who invited you and the email you'll sign in with.
  Enter your name and a password (12–128 characters; not your email name, not your full name). You're signed in and
  offered two-step on /welcome (**Set up** or **Skip for now**).
- **Forgot password / never set one.** On /login choose **Forgot password?** and enter your email (or your TalTech
  address if that is your stored username). If the account exists, a link arrives within a minute; it works once and
  for 1 hour. Choosing a password signs you out everywhere.
- **Two-step.** Profile → Sign-in & security → Two-step: **Set up** (scan the QR or type the key, then enter a code),
  **Change authenticator** or **Turn off** (both need your password). There are no backup codes: if you lose your
  phone, ask an admin to reset your two-step.
- **Change password.** Profile → Sign-in & security → Change password (current password needed). Your other sessions
  are signed out. A security email is sent for every password or two-step change.

## What admins do
- **Invite.** Admin → Users → Invite: the email is required. Gmail or TalTech, any address that isn't already an
  account's email or username.
- **Move existing people to passwords** (once, after the v1.1.0 update), on the "Move to passwords" card:
  1. **Email set-up links** to everyone active without a password (links last 7 days).
  2. **Resend pending invites** so they carry the new instructions. Invites made without an email are listed as
     "no email": revoke them and invite again.
- **Send password link** (per user): a set-up link for someone without a password, else a reset link. It always goes
  to the account's own email and lasts 7 days.
- **Reset two-step** (per user, lost phone): any admin for a grader; only the **senior admin** for another admin (the
  other admins get an email). Nobody resets their own here; use Profile.
- **Invites table:** **Delete** a revoked or expired invite, or **Clear revoked & expired**. The audit log keeps them.

## Recovery
- **Lost phone:** an admin resets the person's two-step; they sign in with the password and set it up again.
- **The only admin is locked out** (lost password and mail, or lost phone):
  1. On the server, add `ROSGRADER_TALTECH_SIGNIN=1` to `~/.config/rosgrader/env` and restart the web service.
  2. Sign in with TalTech Uni-ID on /login.
  3. Profile → Sign-in & security: set a new password / reset two-step, or reset the other admin's.
  4. Remove the line again and restart.
- **First admin on a fresh install:** the bootstrap admin (`ROSGRADER_BOOTSTRAP_ADMIN_EMAIL`) still signs in through
  Uni-ID, so set `ROSGRADER_TALTECH_SIGNIN=1` for that first sign-in, create the password in Profile, then turn the
  flag off.
- **`ROSGRADER_SECRET_KEY`** now also encrypts the authenticator secrets. Losing or rotating it means everyone has to
  set up two-step again (an admin resets each person's two-step; passwords keep working).

## Safe mode
In safe mode, account mail (invites, password links, security notices) is only delivered to addresses in
`ROSGRADER_SAFE_MAIL_TO`; other mails are kept as suppressed with the token hidden. To get a set-up link to someone
while safe mode is on, add their address to the allowlist or switch to Live.

## Limits (per web process)
Sign-in: 20 tries per client and 10 per account per 15 min. Two-step codes: 5 per person per 5 min. Forgot password:
5 per client and 3 per account per hour (silent). Authenticator setup: 10 codes per person per 15 min.

## Keeping the Moodle connection alive
Before S33 every admin Uni-ID sign-in quietly renewed that admin's Moodle token. Password sign-in does not, and
nothing can renew a token without a person (no Uni-ID passwords are stored; MFA is needed). So the app watches it:
- Every 6 hours (and 2 minutes after a start) each admin's connection is checked with Moodle. A refused token is
  marked expired: its owner gets a notification and an email ("Your Moodle connection expired — reconnect"). A
  network problem changes nothing.
- When **no** admin has a working connection left, sync stops for every grader: every active admin is told at once,
  and reminded once a day until someone reconnects. These mails can't be switched off.
- **A second connected admin is a live backup:** sync uses any working admin connection, so one expiry doesn't stop
  graders. Publishing still uses each admin's own connection.
- `ROSGRADER_MOODLE_WATCH_SCHEDULE=0` turns the watch off (e2e only).

### How Moodle keys expire, and how to renew one
Moodle's mobile launch **reuses the most recent still-valid key** for the "Moodle mobile web service". A new key is
made only when none is valid, and it lasts a fixed `$CFG->tokenduration` from its creation (default 12 weeks; using it
does not extend it). So **connecting again before the key expires brings back the same key with the same expiry.**
- ROSGrader notices this ("same key") and keeps the key's first-seen date. It estimates the expiry as first seen +
  `ROSGRADER_MOODLE_TOKEN_DAYS` (default 84), or uses the date the admin entered from Moodle (Preferences → Security
  keys shows "Valid until"). The admin is reminded 14 days before.
- **Renewal:** when the key expires, ROSGrader notifies and emails the admin; connecting again in Admin → Moodle
  connection then gives a fresh key. Many accounts (TalTech teachers included) have **no Security keys page**
  (`user/managetoken.php` shows only with RSS enabled or the `moodle/webservice:createtoken` capability), so they
  can't renew early and can't read "Valid until" — the estimate stands.
- **To renew early (only if your Moodle has Preferences → Security keys):** reset or remove the key next to "Moodle
  mobile web service", then connect again. This also signs your Moodle phone app out (sign in there again).
- **After deploying v1.1.0:** if your Moodle shows Security keys, enter the key's "Valid until" in Admin → Moodle
  connection (or renew it as above); otherwise nothing to do.
