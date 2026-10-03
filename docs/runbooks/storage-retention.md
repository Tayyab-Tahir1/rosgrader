# Storage and automatic cleanup

ROSGrader keeps student files **only on the server**, and it deletes local copies once they are no longer needed. The
cleanup runs inside the web app every day at **04:00** (server local time). An hourly check starts it once per day,
so a restart or downtime at 04:00 only delays it. Admins can also start it from **Admin → Storage → Run cleanup now**.

## What it deletes

| What | When | Can it come back? |
|---|---|---|
| A student's downloaded submission files for a task (`DATA_DIR/submissions/<task>/<moodle id>/`, including the `.rosgrader/` view zips) and their peer links (`DATA_DIR/peers/<task>/student-<id>.*`) | **30 days** after that student's grade for that task was **really published** to Moodle. | Yes: opening the student downloads the files from Moodle again with the current access. |
| The same, in an **archived** course | **30 days** after **archiving** (the archive date alone decides, however long ago the grade was published), and only for students whose grade was really published. | **No**: an archived course never downloads again. Admin → Storage says so next to the setting. |
| Temp folders `DATA_DIR/tmp/archive-*` and `checker-*` | Older than 1 hour (left by a crash). | Not needed. |
| Analysis reports (rows in `analysis_runs`) | Every run, except the ones a grade references and the newest per submission version. Queued and running analyses are never touched. | They are re-created by **Re-analyse**. |
| Sent, suppressed and failed mail (`mail_outbox`) | **90 days** after it was queued. Queued and sending mail is never touched. | No (it was delivered or given up). |

Grades, grading sheets, rubrics, the audit log and the course itself are **never** deleted by the cleanup.

Some files are never purged automatically:
- a student without a published grade;
- a test grade (safe mode);
- a discarded grade;
- a grade that is no longer current;
- a submission that changed after its grade was saved or published (a resubmission not graded yet), or whose grade's
  analysis ran on another version.

Every run is recorded:
- in Admin → Storage, with counts and bytes freed;
- in the audit log as `retention.run`;
- in `DATA_DIR/retention-last.json`, which `rosgrader status` prints.

The checker cleans up its own build and temp folders right after each analysis, even after a crash or a timeout. On
startup it also removes leftovers older than an hour from its private temp root (`CHECKER_WORK_ROOT`, default
`<system tmp>/rosgrader-checker`). That root is never `DATA_DIR/tmp`, which belongs to the web app.

## Safe mode

Safe mode **restricts** the cleanup of submission files: while it is on, only students of an **allowlisted sandbox
course** (`ROSGRADER_SAFE_MOODLE_COURSES`) can lose their downloaded files. No real course is touched until you go
live. "Published" always means **really published**: a dry run never sets `published_at`, and test grades never count.
Temp folders, superseded reports and old sent mail are cleaned the same way in both modes (they are not student files).

## Updates and backups

- The cleanup never runs during an update. Both sides use a lock directory: the web app creates
  `shared/cleanup.lock`, and the `rosgrader` CLI creates `shared/update.lock`.
  - Each side creates its own lock before it checks for the other's. If both start at once, one of them backs off.
  - While a cleanup is running, `rosgrader --update`, `--rollback`, `backup` and `export` refuse with "try again in a
    minute".
  - A run that is skipped because of an update is recorded as skipped. The next hourly check tries again.
- Database backups are pruned by the CLI, not by the web app:
  - it keeps the newest **14** `daily-*` backups;
  - it keeps the newest **5** `pre-update-*`, `pre-rollback-*` and `failed-update-*` copies;
  - it keeps every `manual-*` backup;
  - it **never** removes the backup named in `shared/restore-point`.

## Admin → Storage

- **Disk use per category:** submission files, media, analysis reports, database, backups and temp files, plus the
  free disk.
- **The 80 % warning:** from 80 % disk use, every admin page shows a warning banner.
- **Cleanup periods:**
  - all are adjustable, from 1 to 3650 days;
  - the daily run can be switched off;
  - changes are audited as `retention.settings`.
- **Courses to review:**
  - **When a course is listed:** one year after it ended (Moodle's end date, or without one the last task deadline).
    The admin nav entry **Storage** shows the count as a badge.
  - **Keep for another period:** hides the course again for one period (audited as `retention.course_keep`).
  - **Delete files:** asks you to type the course name. It removes every downloaded file of that course, published or
    not, and is audited as `retention.course_purge`. Grades stay. For an archived course this is permanent.
    - It warns how many submissions are not covered by a real publish of their version (the same rule the daily
      cleanup uses), since those lose their files too.
    - While safe mode is on, it is disabled (with the reason shown) for every course that is not an allowlisted
      sandbox course (`ROSGRADER_SAFE_MOODLE_COURSES`).
  - The reminder is in-app only, with no email.

## Commands (on newpc)

```bash
rosgrader status                                    # includes "cleanup: last run …, freed …"
cat ~/Projects/rosgrader/shared/data/retention-last.json
ls ~/Projects/rosgrader/shared/*.lock 2>/dev/null   # update.lock / cleanup.lock while one is running
```

A `cleanup.lock` whose process has died is ignored by the CLI and taken over by the next run. You never need to delete
it by hand. If the lock cannot be created at all (for example a full disk), the run is recorded with "the cleanup lock
could not be created", not as "another cleanup is running", and the next hourly check tries again.
