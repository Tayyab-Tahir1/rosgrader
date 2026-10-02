# Go live checklist

Going live means ROSGrader may write to Moodle, to Google response sheets and email real people. **You** decide
when; nothing here is automatic. Until then safe mode is forced ([safe-mode.md](safe-mode.md)): the app reads
Moodle and never writes to anyone.

## Before you start (all must be true)

- [ ] **Live login test passed** on the real deployment: [uniid-live-test.md](uniid-live-test.md), signed in at
      `https://newpc.tail7ead09.ts.net:8443` as yourself and as an invited grader.
- [ ] **Reviewer chosen** for each course (Admin → Settings → Reviewer; the first admin by default). Only the reviewer can
      approve and publish ([moodle-publish.md](moodle-publish.md)).
- [ ] **Gmail configured** and a test invite delivered to your own address: [gmail-noreply.md](gmail-noreply.md).
- [ ] **Google service account** configured and your response-sheet **copy** receives a test row:
      [google-service-account.md](google-service-account.md).
- [ ] Rehearsal done in safe mode: a test grade went through review, **Dry run** of the Moodle publish looked right,
      and (with `ROSGRADER_SAFE_SHEET_IDS` / `ROSGRADER_SAFE_MOODLE_COURSES` pointed at copies) a real write landed
      only where you expected.
- [ ] `rosgrader status` is green, a fresh `rosgrader backup` exists, and you hold your own copy of
      `~/.config/rosgrader/env` (the secret key cannot be regenerated).

## Switch

1. On newpc edit `~/.config/rosgrader/env`: set **`ROSGRADER_SAFE_MODE=0`** (this only *allows* going live; the
   admin setting still starts as safe). `systemctl --user restart rosgrader-web`.
2. Sign in as an admin → **Admin → Settings → Go live…**. Read the counts of test grades and suppressed emails;
   leave **Discard all test grades** ticked; type `LIVE`; confirm. The amber banner disappears and admins see the
   red **Live** chip. The switch is in the audit log.
3. Take a backup: `rosgrader backup`.
4. Cut the release from the Mac:
   ```bash
   npm run release -- major          # v0.x.y -> v1.0.0
   git push origin main v1.0.0
   ```
   then on newpc `rosgrader --check && rosgrader --update v1.0.0`.

## Back out

Admin → Settings → **Back to safe mode** is one click and audited. Setting `ROSGRADER_SAFE_MODE=1` (or removing
the line) and restarting the web unit forces safe mode again whatever the setting says.
