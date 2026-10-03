# S25 brief — worker `rosgrader-s21-comfort` — demo videos: admin and grader (v0.13)

**User request (2026-10-03):** "save a video like a demo how to use this app as admin and as a grader". The user wants
to watch these before testing and before inviting others.

## Setup
- **Branch:** `s25-demo-videos` from origin/main. Start only when the supervisor says go, after S22, S23 and S24 are
  merged, so the videos show the finished app.
- **Draft PR:** "S25: demo videos".
- **Data:** synthetic only. Use the e2e fixtures and fake Moodle/forms/AI: no real names, codes or emails. Use
  invented, clearly fake names (e.g. "Student A01"). Mail goes through the dev transport.
- **Rules:**
  - TDD where it applies;
  - no merge, no force push, no AI trailers;
  - no newpc access;
  - run under the e2e lock;
  - no clones.

## Build
1. **Recording spec.** Add `e2e/demo/*.spec.ts`, opt-in with `DEMO=1` so it is never part of a normal run. Record
   with Playwright video at 1440×900, slowMo about 400 ms, light theme.
   - Show a caption bar for each step: a small fixed overlay injected by the test, e.g. "1. Load the grading sheet
     from the form link".
   - Pause long enough to read each screen.
2. **Admin video, 4–6 min:**
   1. Sign in, then the Overview.
   2. Connect Moodle (fake), then courses and tasks.
   3. Load the grading sheet from the form link and set points with quick fill.
   4. Import the Excel workbook: dry run, then apply.
   5. Admin → Students (codes, Missing filter).
   6. Invite a grader and pick their Excel name.
   7. Distribute students; show the outbox and notifications.
   8. Review queue: approve one grade, return one.
   9. Publish as a dry run (explain safe mode).
   10. Storage page.
   11. Text size and code zoom.
3. **Grader video, 3–4 min:**
   1. Open the invite link and sign in.
   2. My queue.
   3. Open a student: files appear (a .zip and a .rar view), the code from the package, and automatic checks.
   4. Copy/similarity evidence.
   5. Fill the grading sheet.
   6. AI suggestions: get a free Gemini key, paste it (fake), see suggestions.
   7. Save and submit for review.
   8. A returned grade: fix it and resubmit.
   9. The notifications page.
   10. Profile: email switches and text size.
4. **Output.**
   - Convert the WebM to MP4 (H.264) with ffmpeg if it is installed. If ffmpeg is missing, keep WebM and say so; do
     not install it without asking.
   - Write `docs/demo/admin.mp4` and `docs/demo/grader.mp4`. Keep each under 25 MB; if larger, lower the bitrate.
   - Add `docs/demo/README.md`: what each video covers, with timestamps for each step.
   - Also produce a short chapter list as WebVTT captions (`*.vtt`).
5. Add **"How to use ROSGrader"** to the About page, linking to the videos. Serve them as static files under
   `public/demo/` only if size allows; otherwise link to the GitHub release asset. Check the files are under the size
   budget first.

## Definition of Done
- The normal DoD stays green. The demo specs are skipped without `DEMO=1`.
- Videos are produced, watched end to end (check duration, captions and that nothing is cut off), and their sizes
  reported.
- Reply to `rosgrader-v0-12-improvements` with the PR, the sha, the video paths and durations, and the tails.
