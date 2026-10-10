# Grading history: the workbook, student codes and Moodle grades

How to bring the course's earlier grading into the app once: the grading workbook (`Grading_*.xlsx`), the grades
already in Moodle, and the student codes. Everything here is an admin action, audited, and safe to repeat.

## 1. Import the workbook (dry run first)

1. **Admin → Import/Export → Import workbook**. Choose the `.xlsx` and press **Dry run**. Nothing is written.
2. Read the summary:
   - **Graders.** A Grader name that matches an active user is mapped to them. A name with **no account yet** is
     kept as a *pending grader*: "Kept for Dimitris until they join (N students across M tasks)". A name matching
     several users is reported and skipped (fix the users, then import again).
   - **Done / comments / HW submitted.** Done, the comment, the HW submitted column and the Overview Yes/No are
     stored per student and task. A blank cell never overwrites a stored value; manual marks are never touched.
   - **Overview sheet disagrees with task sheets** lists the cells to check by hand.
   - **Student codes.** The *Package number* (6 digits) becomes the student's code when Moodle has none.
3. Press **Apply**. Re-importing the same file changes nothing; a pending grader is never duplicated.

## 2. Student codes

**Admin → Students** shows each code and where it came from (Moodle, Excel, package, manual).

- **Missing code** and **Conflict** filter the list. A conflict note says which sources disagree.
- The pencil next to a code sets it by hand: exactly six digits, not already used by another student. A manual code
  wins over every automatic source and clears the conflict note (audited `student.code_set`).
- A grade sent to the Google responses sheet without a code still goes out; it is flagged "Student code missing —
  fill it in Admin → Students" (audit `grade.sheet_appended`, `warning`).
- **Moodle ID numbers** give the code when they are six digits, or six digits followed by letters (a matriculation
  number such as `900001IASB` → `900001`).
- **On the grading sheet** the Student item is filled from the student's record, even when the form's own list of
  codes lacks it (a late enrolment after the form was frozen). The grader may correct it there: one of the form's
  options, or six digits that no other student holds and that isn't on another student's grade for the same task.
  The grade keeps the corrected code (audited in `grade.save` / `grade.resubmit` as `studentCode {record, filed,
  previous}`; a reviewer's change is listed in the note the grader gets). The student's record is not changed, so fix
  it here if the record was wrong. With no code on record the grader types it, or presses **Get from Moodle**: it reads
  the student's Moodle ID number and their `ias0220_<code>` file names and saves what it finds on the record (source
  Moodle or package, audited `student.code_found` with the grader as actor).

## 3. Invite the workbook's graders

**Admin → Users & invites → Invite**, then **5. This person is…**: pick their Excel name. Only names that are not
claimed and have no open invite are listed; revoking an unused invite frees the name again.

When they first sign in (Uni-ID or Microsoft), in the same transaction as the invite:

- their rows become their allocations wherever nobody holds that student for that task;
- rows someone else holds now stay as history (audit `history.clash`);
- the name is marked claimed (audit `history.claimed` with the counts) and shows next to them in Admin → Users.

Until then, rotation ("graded before") and the student timeline show the Excel name, e.g. "Marked done by Dimitris
(imported workbook)".

## 4. Moodle grades given so far

**Admin → Import/Export → Import Moodle grades as history** reads `mod_assign_get_grades` (read-only, allowed in
safe mode) with the course's Moodle connection. The latest real grade per student and task is kept as history; the
grader is stored as Moodle reports it ("Moodle user #…"), never linked to an app user. The timeline and overview
show these as **Imported (Moodle)**. They are never published or sent back. Re-running updates only changed rows
(audit `history.moodle_import`).

## 5. Past grading from the responses sheets

Each task's Google Forms responses sheet ("Form responses 1" and "Numeric" tabs) holds the gradings given so far.
ROSGrader keeps them as history, labelled **Imported (responses sheet)** — never editable, published or appended.

**Linked sheet (main path).** A task whose responses sheet ID is set under Task → Settings → Links is synced every
night (01:00–06:00 Tallinn, once per night) and on demand with **Sync now** under Task → Settings → Past grading.
It needs the service account (`GOOGLE_SA_JSON`, see [google-service-account.md](google-service-account.md)) with the
sheet shared to it as Viewer; without one the panel says "Connect Google to read past grading". A failed sync (not
shared, not found, network) shows on the panel with the reason, keeps what was imported and is retried the next
night. `ROSGRADER_RESPONSES_SYNC_SCHEDULE=0` turns the nightly run off (Sync now still works). Audit:
`history.sync_responses` with the counts, or `history.sync_failed`.

**Upload (fallback).** Download the sheet as .xlsx and use **Admin → Import/Export → Import a responses sheet
(.xlsx)**: pick the task, dry run (counts and samples), then Apply. Apply refuses with "changed since the dry run"
when anything moved in between (audit `history.import_responses`). Max 10 MB, 5000 rows; files that unpack too large
or carry oversized merged ranges are refused before they are opened (the grading workbook import uses the same reader).

**Matching — never guessed.** Students by their stored 6-digit code only; a row whose code matches nobody is not
imported and is listed on the task (and counted on the Import/Export badge). Graders by email; then by an exact
6-digit grader code, but only on a row without an email (attributed, and listed as "matched by code (no email)" so
you can check it; a code that belongs to someone whose email is not the row's is listed as "matched by code only —
confirm" and never attributed); then by a pending grader's name (their
rows move to them when they claim the invite); otherwise the row is kept under the sheet's grader email and listed as
an unmatched grader. Graders see such a grader as "Another grader (not in the app)", never the email. Running again
changes nothing; a row edited in the sheet updates its entry.

**The sheet is authoritative for its own rows.** A sync takes over every row it finds — rows an upload brought
first, or rows from an earlier linked sheet (relinking to a copy) — and removes the task's sheet rows whose key the
sheet no longer has (deleted, or corrected so they became a different submission). An upload does the same for the
task's upload rows and takes over the rows it contains. Neither removes rows of the other kind that it does not
contain, and a row still in the sheet stays even if its student no longer matches; the dry run lists removals under
"to remove". So the usual rollout — upload first, link the sheet later — ends with the sheet in charge. Safety: a sheet that comes back with no responses changes
nothing, and a sync that would remove most of the sheet's rows (3 or more), or where most rows could not be read,
is refused and shown on the task — tick **Allow removing many** and Sync now if the sheet is right. **Clear imported gradings for this task** (Task →
Settings → Past grading, type the task's title) removes all of them, audited as `history.clear_responses`. When a student was graded more than once on a task, the latest is the result and the
earlier ones show as "earlier grading". Imported gradings by users and pending graders count as "graded this student
before" for rotation.

**Sheet emails that match nobody (aliases, graders who have not joined).** TalTech sheet emails are often aliases
that differ from the app email and the Uni-ID username. In the dry run, each unmatched sheet email has a **This is…**
picker: choose the app user, or the workbook name of someone who has not joined yet, and Link — the dry run runs
again with it. Links apply to every upload and sync; they are listed under **Grader email links** (Admin →
Import/Export) with Remove (audited: `history.grader_link_added` / `history.grader_link_removed`). A link to a
workbook name moves to the person when they accept the invite, with their imported rows; it applies only to that
course. A vouched account email (below) cannot be linked (it matches by itself), nor can a deactivated user be a
target.

**Account emails: vouched or not.** A sheet row matches an account by its email only when that email is *vouched
for*: the account signed up with Microsoft (the tenant-pinned directory's email), or its email is the one the admin
typed on the invite. A Moodle profile email (Uni-ID relay and Moodle sign-ins on an invite without an email) is
editable by its owner, who could set it to another grader's sheet alias — so it never matches by itself. The
bootstrap admin's email is vouched when it is exactly `ROSGRADER_BOOTSTRAP_ADMIN_EMAIL` (the operator typed it). On
upgrade (migration 0025), only accounts with a Microsoft sign-in, or whose used invite was bound to their email, are
vouched; link any other account's sheet email with **This is…**. Unvouched changes nothing else: the account signs in
and works as before, its email just does not match sheet rows by itself. When someone signs in for the first time:
- vouched: rows kept under exactly their email become theirs (`history.sheet_rows_attached`);
- not vouched, and rows match: nothing moves; **Grader email links** shows "<name> signed in with an email matching
  N imported rows — link?" with **Link** (links the email to them and attaches the rows:
  `history.link_suggestion_confirmed`) and **Dismiss** (the rows stay under the sheet's email:
  `history.link_suggestion_dismissed`). The suggestion itself is audited as `history.link_suggested`.
The dry run's **This is…** picker also offers an unvouched account's email, so an admin can link it to whoever it
really is. The suggestion shows the account's Moodle username next to the email to check. **Link** is refused when
the email is already linked (an admin already said who it is): remove that link first, or Dismiss. A Microsoft
sign-in links to an existing account by its stored email only when that email is vouched (else by username only).

**Grade column.** The Numeric tab's grade is the column named Total, Grade, Points, Score, Note or Hinne (any case,
spaces trimmed), else its last non-empty header — never "Bonus": a numeric Bonus is shown with the answers
("Bonus: 2") and not added to the grade. If that column has no numbers at all, the dry run says "No grade column
found in the Numeric tab" once. Rows after the data with no timestamp, codes or email are ignored. Headers may be
English, French or Estonian (Horodateur / Ajatempel, Adresse e-mail / E-posti aadress). Some exports leave the
Numeric timestamp empty: those rows pair with a response by grader email + student code when that pair is unique,
else by position (Numeric data row n ↔ response n) when both codes agree; any left over are reported once.
Codes that arrive as numbers keep their leading zeros.

**Who sees what.** Admins see everything, including "Comments to the teachers". A grader sees the past gradings of the
students allocated to them now (any task) in the review workspace, and their own under My queue → History — grade,
answers, the comment to the student and who graded; never the comment to the teachers.

**Good to know.** Timestamps are read as Tallinn wall clock to the nearest second; a row with an impossible date
(31/02, before 2000) is skipped with a reason, as is a grade outside 0–1000. `sheet_gradings` holds comments and
grader emails; any future purge or student-erasure path must include it and `sheet_syncs`.
