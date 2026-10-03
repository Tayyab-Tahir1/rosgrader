# ROSGrader demo videos

Two short screen recordings of the app on a **synthetic** course: every student, grader, code, email and key in them
is invented (Student 01…24, Grader Alpha…Echo, `*.example.test`). The app runs in **safe mode**, so nothing is sent
to Moodle, Google Sheets or students.

The videos are served by the app itself: open **About → How to use ROSGrader**, or the files directly:
[`apps/web/public/demo/admin.mp4`](../../apps/web/public/demo/admin.mp4) and
[`apps/web/public/demo/grader.mp4`](../../apps/web/public/demo/grader.mp4). Each has a chapter track
(`admin.vtt`, `grader.vtt`) with the steps below.

## Admin

From signing in to publishing a dry run: Moodle, the grading sheet, the Excel import, students, invites,
distribution, review, publishing, storage, and text size.

<!-- admin:start -->
_Length 4:19 · 5.4 MB_

| Time | Step |
| ---: | --- |
| 0:00 | 1. Sign in — invited people only; here the development sign-in with a synthetic admin |
| 0:04 | 1. The Overview: every student × task at a glance (all names here are invented) |
| 0:20 | 2. Connect Moodle: open the launch link, then paste the token link it gives you |
| 0:33 | 2. Tasks & courses: the course's tasks, synced from Moodle |
| 0:44 | 3. Load the grading sheet: paste the Google Form link of the task |
| 0:52 | 3. Set the points: quick fill gives every row of a section the same points |
| 1:09 | 4. Import the Excel workbook you kept so far: a dry run first — nothing is written |
| 1:20 | 4. Apply: rows by “Grader Echo”, who has no account yet, are kept for them until they join |
| 1:31 | 5. Students: codes from Moodle, the workbook or entered by hand; “Missing code” lists the gaps |
| 1:49 | 6. Invite a grader — and say they are “Grader Echo” from the workbook |
| 2:05 | 7. Distribute students fairly among the graders: preview first, then apply |
| 2:21 | 7. The outbox: every email the app sends (in safe mode most are held back) |
| 2:31 | 7. Notifications: the bell shows what happened while you were away |
| 2:40 | 8. Review: grades wait for the reviewing admin — return one with a note… |
| 3:00 | 8. …and approve one: only approved grades can be published |
| 3:12 | 9. Publish to Moodle — in safe mode only as a dry run: nothing is sent to Moodle or students |
| 3:30 | 10. Storage: what the submissions, media and backups take, and a cleanup button |
| 3:40 | 11. Text size: Small, Medium or Large — saved to your account |
| 3:52 | 11. Code zoom: separate from the text size — A− / A+ in any code viewer (or Ctrl/Cmd + and −) |
| 4:07 | That's the admin side. Sign out from the account menu. |
<!-- admin:end -->

## Grader

Joining by invite, then one student from opening the files to resubmitting a returned grade, with AI suggestions,
notifications and the profile.

<!-- grader:start -->
_Length 4:06 · 5.7 MB_

| Time | Step |
| ---: | --- |
| 0:01 | 1. Open the invite link from the admin's email |
| 0:10 | 1. Sign in with your TalTech account (here: the development sign-in, synthetic email) |
| 0:20 | You're in. A new grader has no students yet — we continue as Grader Alpha, who has some |
| 0:26 | 2. My queue: your students for the task, what is left and what is done |
| 0:40 | 3. Open a student: the files appear at once and the automatic checks run |
| 0:48 | 3. The code from the package, with the check results next to it |
| 1:00 | 3. Archives can be .zip or .rar — a .rar opens the same way |
| 1:10 | 4. Possible copying: copied lines are highlighted — the checker only points, you decide |
| 1:25 | 4. Compare side by side: the matching lines are highlighted per student |
| 1:37 | 5. The grading sheet: the checks pre-fill what they can; “Needs you” lists the rest |
| 1:46 | 6. Optional AI suggestions: get a free Google Gemini key in one click… |
| 1:55 | 6. …paste it: it is tested and saved for you (this demo uses a fake key and a fake AI) |
| 2:02 | 6. Ask for suggestions — names and codes are removed first; nothing is applied until you accept |
| 2:19 | 6. Then answer what is left yourself, and write the comment to the student |
| 2:28 | 7. Submit for review: check the summary, then confirm — the reviewing admin approves it |
| 2:48 | 8. The admin returned it with a note: it is marked in your queue |
| 2:59 | 8. Fix it and resubmit |
| 3:18 | 9. Notifications: new students, returned grades and reminders, in one place |
| 3:29 | 10. Profile: choose which emails you get… |
| 3:41 | 10. …and the text size: Small, Medium or Large, saved to your account |
| 3:53 | That's it. Sign out from the account menu. |
<!-- grader:end -->

## Recording them again

From `apps/web`, with ffmpeg installed: `./e2e/demo/record.sh` (or `./e2e/demo/record.sh admin`). It takes the shared
e2e lock, records with Playwright (`DEMO=1`, 1440×900, light theme), then writes the MP4s and chapter tracks to
`apps/web/public/demo/` and the step tables above.
