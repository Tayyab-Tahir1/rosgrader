# Moodle connection (admins)

Since S14, signing in to ROSGrader and Moodle access are separate. ROSGrader reads and writes Moodle with an **admin's
own Moodle access** (the Moodle app's token of that admin's account), stored AES-GCM encrypted in `moodle_connections`.

| Who | Uses | For |
| --- | --- | --- |
| Sync, file downloads, the publish preview | the course's **service access**: the reviewing admin's connection, else any connected admin's (most recently working first) | reads only |
| Publish to Moodle | the **reviewer's own** connection (S9 rule) | grade writes; refused without it, with a link here |
| Adding a course | your own connection (Moodle lists your courses) | reads |
| Graders | nothing — they never need Moodle access | — |

## Connect (or reconnect)
Admin → **Moodle connection** (`/admin/moodle`). The Moodle account must be **yours**: its Moodle username or profile
email must equal your ROSGrader email or username, and once bound, the same Moodle user id every time. Anything else is
refused and audited (`moodle.connect_refused`).

1. **With your Uni-ID password** (shown when the relay is enabled). ROSGrader signs in to Moodle for you once; number
   match, push or a code appear on the page. If Microsoft asks for a passkey or anything the relay can't do, use 2.
2. **Paste a Moodle link** (works with any sign-in method, including passkeys):
   1. *Open this Moodle link* (or *Copy this link* to open it in the browser profile where you use Moodle) and sign in
      to Moodle if asked.
   2. The browser tries to open the Moodle app: cancel that prompt.
   3. Copy the `moodlemobile://token=…` link: Chrome/Edge F12 → *Console* ("Failed to launch 'moodlemobile://…'"), or
      any browser F12 → *Network* → `launch.php` → response header *Location*.
   4. Paste it within 15 minutes and press **Connect Moodle**. It works like a password: paste it only there.

An admin who signs in with the Uni-ID password form is connected automatically (same-person rule). Graders' Moodle
tokens are never kept.

The page shows the status (*Connected* / *Expired*), the Moodle account, when it was connected, the last successful
use, which of the needed Moodle functions it may call, and which admin's access each course uses. **Disconnect**
deletes the token (`moodle.disconnect`).

## When access expires
Moodle tokens can be revoked or expire. When Moodle answers "invalid token", that connection is marked **expired**
(audited once, `moodle.access_expired`) and is no longer used; another connected admin's access takes over for sync.
- Admins see "Your Moodle access expired" (or "Nobody has connected Moodle access yet") with a **Connect Moodle access**
  link on queues, Tasks and Publish. Reconnect with either method above.
- Graders only see **"Waiting for an admin to connect Moodle"** on their queue; they can keep grading what is there.
  (Admin notifications for this arrive with S12.)

## Moving from before S14
Migration 0017 moved each active admin's stored Moodle token into `moodle_connections` and removed all tokens from
`users` (graders' were dropped: they are not needed any more). Admins whose Moodle id was unknown connect again here.

**Migration 0017 is one-way.** Before updating to the S14 release, take a backup on newpc (`rosgrader backup`; the
update also takes its own `pre-update-*` backup). The migrated database cannot run on v0.9.3: a rollback restores the
pre-update backup, every Moodle connection made since is lost, and the old tokens come back only as they were before
the update (often expired). Plan on admins reconnecting Moodle after a rollback (on v0.9.3: sign in with Uni-ID
again).

Removing, demoting or deactivating an admin deletes their Moodle connection in the same step (audited as
`moodle.disconnect` with the reason); promoting them again does not bring the old token back.
