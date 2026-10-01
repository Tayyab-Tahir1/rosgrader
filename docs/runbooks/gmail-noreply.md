# Outgoing email — the dedicated no-reply Gmail

ROSGrader sends invitations, admin-vote notices and grading reminders through **one dedicated Gmail account**
(for example `rosgrader.noreply@gmail.com`) over SMTP (`smtp.gmail.com:465`, implicit TLS). The account is not
anybody's personal mailbox: it only sends. Mails carry `From: ROSGrader <that address>`, **no Reply-To**, the
footer "This is an automated message — do not reply." and the maker credit.

## 1. Create the account (once, by the owner)

1. Create a new Google account just for this (not your personal one). Pick a name such as
   `rosgrader.noreply`. Use a recovery phone/email you control.
2. Turn on **2-Step Verification**: <https://myaccount.google.com/security> → "2-Step Verification". Google only
   offers app passwords once it is on.
3. Create an **app password**: <https://myaccount.google.com/apppasswords> → app name "ROSGrader" → *Create*.
   Google shows 16 letters (as `abcd efgh ijkl mnop`). Copy it now; it is shown once. Spaces don't matter —
   ROSGrader strips them.
4. (Optional) Give the account a profile name "ROSGrader" so inboxes show it nicely; ROSGrader also sets the
   display name per message.

> Never use the account's real password in ROSGrader, and never commit the app password.

## 2. Configure the server

Put the values in the server's env file (on newpc: `~/.config/rosgrader/env`, mode `0600`), next to the other
web-app variables:

| Variable | Example | Meaning |
|---|---|---|
| `SMTP_USER` | `rosgrader.noreply@gmail.com` | The Gmail address; also the `From` address. |
| `SMTP_APP_PASSWORD` | `abcd efgh ijkl mnop` | The app password from step 3. |
| `MAIL_FROM_NAME` | `ROSGrader` | Display name in `From`. Default `ROSGrader`. |
| `MAIL_DAILY_CAP` | `100` | Maximum mails sent per rolling 24 h. Default 100 (Gmail's own limit is ~500/day). |
| `MAIL_TRANSPORT` | *(unset)* | `dev` forces capture-only mode (nothing is delivered; the outbox keeps the rendered message). |
| `ROSGRADER_BASE_URL` | `https://newpc.tail7ead09.ts.net:8443` | Used for the links inside mails. |

Restart the web service (`systemctl --user restart rosgrader-web`). The sender is an in-process timer: it starts
with the first signed-in page view after a restart and then runs every 30 seconds; new mails are also sent
right away.

Behaviour without credentials:

* **development / test** (`NODE_ENV` ≠ `production`): mails are "sent" into the database only (status *sent*,
  transport *dev*). Nothing leaves the machine.
* **production**: mails stay *queued* and `/admin/outbox` says "Mail is not configured". Configure the
  variables above and restart; the queue then drains.

## 3. Check it works

1. Sign in as an admin → **Outbox** (`/admin/outbox`): the *Delivery* box must say "Mail is delivered through
   smtp.gmail.com".
2. **Users & invites → Invite**: pick a role, enter your own TalTech address, send. The Outbox row goes
   *Queued → Sent* within a few seconds and the mail arrives.
3. If a row says **Failed**, read *Last error*:
   * `Invalid login` / `535` → wrong app password, or 2-Step Verification is off. Create a new app password.
   * `ECONNREFUSED` / timeouts → the machine can't reach `smtp.gmail.com:465` (firewall).
   * Mails land in spam → mark one as "not spam"; the mails are plain, personal-looking text + simple HTML.
   Fix the cause and press **Retry** (resets the attempt counter).

## Delivery rules

* Retries with exponential backoff (1, 2, 4, 8 minutes), **5 attempts**, then *Failed* — an admin can retry.
* At most `MAIL_DAILY_CAP` sent mails per rolling 24 hours; extra mails wait in the queue.
* The outbox stores each message's data **encrypted** and wipes it once the mail is sent, so one-time invite
  links don't linger in the database. The admin page never shows message contents, and mail bodies/links are
  never written to the logs.
* Governance mails (admin vote opened / decided) are mandatory for admins; grading reminders can be switched
  off per user under **Profile → Notifications**.

## Rotating or revoking

Delete the app password in the Google account (same page as step 3) and create a new one; update
`SMTP_APP_PASSWORD`, restart. Queued mails are kept and sent with the new credentials.
