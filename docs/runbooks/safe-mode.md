# Safe mode — testing without touching real students

While ROSGrader is being tried out, **nothing may change for real students**: no Moodle grade or feedback, no
row in a real Google responses sheet, no email to anyone but the tester. Safe mode enforces that. It is **on
by default** and you switch to live yourself, once, when you are ready.

## What safe mode does

| Channel | In safe mode |
|---|---|
| **Moodle** | Reads work (roster, submissions, files, grades). Every web-service function outside a short read-only list (`core_webservice_get_site_info`, `core_enrol_get_enrolled_users`, `core_enrol_get_users_courses`, `core_user_get_users_by_field`, `mod_assign_get_*`, `tool_mobile_get_*`) is refused **before any HTTP request** — not only `mod_assign_save_grade`. Exception: courses listed in `ROSGRADER_SAFE_MOODLE_COURSES`. |
| **Google Sheets** | Reads work (weights, form import, images). Appending a row is refused unless the spreadsheet id is in `ROSGRADER_SAFE_SHEET_IDS`. A grade whose row is blocked shows **"Not sent — safe mode"** (state `skipped_safe_mode`; not an error, nothing is retried). |
| **Email** | Only addresses in `ROSGRADER_SAFE_MAIL_TO` receive mail. Everything else is kept in `/admin/outbox` as **Suppressed — safe mode**, with the full rendered message (one-time invite links are replaced by `[token hidden]`) so you can see what would have gone out. Suppressed mail is **never** sent later, not even after going live. |
| **Grades** | A grade saved while safe mode is on is a **test grade** (chip "Test grade" in the queue, review screen and admin grades table). Test grades are never published to Moodle in live mode and never appended to a real sheet. |
| **Publish to Moodle** | The preview is complete, but **Apply** becomes **Dry run**: it logs "would send grade X, feedback Y" per student and makes no Moodle request. |

A banner on every page says so: amber **"Safe mode — nothing is sent to Moodle, Google Sheets or students"**
(with "forced by server config" when the environment forces it). In live mode admins see a small red **Live** chip.

> Test grades and sandbox targets: a test grade *may* be appended to a sheet that is in
> `ROSGRADER_SAFE_SHEET_IDS` (that is the point of a sandbox copy) — but only while safe mode is on.

## Environment

| Variable | Meaning |
|---|---|
| `ROSGRADER_SAFE_MODE` | **Unset or `1`: safe mode is forced** and nothing in the app can change it. `0`: the mode comes from the admin setting (Admin → Settings), whose default is *safe*. |
| `ROSGRADER_SAFE_MOODLE_COURSES` | Comma list of Moodle course ids (a sandbox course you own) that may receive grade/feedback writes. |
| `ROSGRADER_SAFE_SHEET_IDS` | Comma list of Google spreadsheet ids (a **copy** you make of a responses sheet) that may receive rows. |
| `ROSGRADER_SAFE_MAIL_TO` | Comma list of addresses (yours) that safe mode delivers to. |

## Going live (you, when the testing is done)

1. Make sure the server env has `ROSGRADER_SAFE_MODE=0` (restart the web service). With it unset/1 the app
   refuses to go live — by design.
2. Admin → **Settings** → **Go live…**. The dialog shows how many test grades and suppressed emails exist.
   **Discard all test grades** is ticked by default: they are soft-deleted (kept in the audit log) and drop out of
   the queues, so those students are graded again for real. Type `LIVE` and confirm.
3. The banner disappears; admins see the red **Live** chip. The switch is in the audit log (who, when, counts).
4. **Back to safe mode** is one click on the same page, also audited.

If you keep the test grades (untick the box) they stay test grades forever: they are never published or appended.

## Quick checks

* Fresh install, nothing configured → amber banner, "forced by server config", `/admin/settings` shows
  *Mode: Safe — forced*, all three allowlists empty. Saving a grade marks it *Test grade*; an invite email to an
  unlisted address shows up as *Suppressed* in the outbox.
* To rehearse the whole pipeline safely, set `ROSGRADER_SAFE_SHEET_IDS` to a copy of a responses sheet and
  `ROSGRADER_SAFE_MOODLE_COURSES` to a throw-away course, then publish/append: only those receive anything.
