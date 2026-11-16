# Changelog

## v1.13.0 — 2026-11-16

### Features

- cap shown totals at 100, split bonus, highlight bonus and comments

## v1.12.0 — 2026-11-12

### Features

- cap bonus at the task maximum; hand out only submitted work

## v1.11.0 — 2026-11-03

### Features

- **review:** settle grades made with an older sheet; fix wording in place

## v1.10.2 — 2026-10-23

### Fixes

- let the CLI's ops check through next start's x-forwarded-for

## v1.10.1 — 2026-10-22

### Fixes

- point Funnel at the web port, not at local port 443

## v1.10.0 — 2026-10-22

### Features

- move the server with rosgrader --server-transfer / --server-host

## v1.9.0 — 2026-10-20

### Features

- **review:** play submitted videos in a Media tab

### Refactoring

- share the bwrap wrapper and the ranged file response

## v1.8.0 — 2026-10-16

### Features

- **history:** list app grades and workbook marks; redesign past grading
- **review:** publish approved grades from a Review tab, with TA rules
- **meetings:** show each student's TA meeting on Overview and Review

### Fixes

- **history:** keep a task's own scale when an older imported row exists
- **review:** try the next Moodle account when one is refused mid-publish
- **review:** check the reviewer before Publish touches a Moodle token
- **allocation:** say "assigned", not "graded", for ungraded earlier work
- **allocation:** count ungraded earlier allocations in the rotation

## v1.7.0 — 2026-10-13

### Features

- log weekly TA meetings per student from each TA's Moodle group

## v1.6.3 — 2026-10-10

### Fixes

- take the student's code from the system on the grading sheet

## v1.6.2 — 2026-10-09

### Features

- show the AI's answers under Auto — verify with their reasons

## v1.6.1 — 2026-10-08

### Features

- accept file names a grader would accept
- read a private reference repository with a GitHub access token

## v1.6.0 — 2026-10-08

### Features

- let the AI check read reference solutions and the form's instructions

## v1.5.0 — 2026-10-08

### Features

- run the AI check on a grader's first open and fill the sheet

### Fixes

- show workbook-graded students as graded, points from Moodle

## v1.4.0 — 2026-10-08

### Features

- hold automatic distribution to expected shares, even out after the deadline

## v1.3.0 — 2026-10-08

### Features

- automatic distribution with busy graders and deadline reminders

## v1.2.0 — 2026-10-08

### Features

- resizable review panes and a full-screen screenshot viewer

### Performance

- let the browser keep submission files and serve screenshot previews

## v1.1.3 — 2026-10-06

### Fixes

- fill a Grader dropdown of names with the grader's own name

## v1.1.2 — 2026-10-06

### Features

- mark a notification read on click and group them by date
- collapse past gradings on the student page

### Fixes

- say how to renew a Moodle key without the Security keys page
- keep the AI key under the provider it was tested with

## v1.1.1 — 2026-10-06

No user-facing changes.

## v1.1.0 — 2026-10-05

### Features

- switch people to email and password sign-in in the app
- add password sign-in, authenticator two-step and invite clean-up core

## v1.0.6 — 2026-10-05

### Features

- let each admin dismiss the admin-additions notice

## v1.0.5 — 2026-10-05

### Fixes

- never save one provider's model with another provider's key

## v1.0.4 — 2026-10-05

### Features

- install ROSGrader into a folder of your choice (ROSGRADER_ROOT)

### Fixes

- keep a root-aware CLI and check units before stopping anything

## v1.0.3 — 2026-10-05

### Fixes

- send OpenAI's newer models the settings they accept

## v1.0.2 — 2026-10-05

### Fixes

- let another AI model answer when the chosen one is overloaded

## v1.0.1 — 2026-10-05

### Fixes

- count a 400 as a missing model only when it says so about the model
- switch AI models only when the provider no longer offers them
- pick an AI model the key can use instead of a retired default

## v1.0.0 — 2026-10-04

No user-facing changes.

## v0.14.3 — 2026-10-04

### Features

- a Submissions tab per task, first in the task tabs

### Fixes

- keep long task titles inside their history card

## v0.14.2 — 2026-10-04

### Features

- show past grading as a summary with charts and a full table
- grade rotation warnings by how recent the repeat is
- count an imported sheet grading as graded (imported)
- add pastGradingSummary read helper for the history views
- add pastGradingSummary read helper for the history views
- match workbook students by name tolerantly when exact fails

### Fixes

- let graders read their own past feedback on /queue/history
- refuse allocation changes on a removed task
- harden imported status and tolerant matching (security review)

## v0.14.1 — 2026-10-04

### Features

- grader email links for responses sheets

### Fixes

- vouch only proven emails on upgrade; recoverable Microsoft refusal
- attach sheet rows only to vouched account emails
- keep the 'Link removed.' notice after the last link goes
- read the three real responses-sheet layouts; tighten links
- read the Numeric tab's “Total ” column; ignore empty formula rows

## v0.14.0 — 2026-10-04

### Features

- past grading UI — upload, task sync panel, review and queue history
- responses sheet upload route with dry run and fingerprinted apply
- past grading from responses sheets — parser, plan, sync, storage

### Fixes

- a sync takes over rows an upload or an earlier sheet imported
- tag-level merge scan, removal safety, pairing by grader
- grader codes never override an email; the sheet reconciles its rows
- hardened xlsx reader for both uploads; sturdier sheet timestamps
- bound responses upload body and unpacked size; record busy sync

## v0.13.0 — 2026-10-03

### Features

- add demo videos for admins and graders
- read the new UI's #idRemoteNGC_DisplaySign as the number
- **import:** Apply must match the dry run's fingerprint, or 409

### Fixes

- **shell:** the account button names the user's role
- **import:** fingerprint only plain data; test the IMMEDIATE apply lock
- **import:** always show an Apply's result, even if the file changed mid-apply
- take a known number element only when it holds just the number
- check the system build tools before building
- keep foreign temp files and name a missing archive tool
- **import:** do not echo SQLite errors; reject a non-finite busy timeout
- keep files cached under the pre-S23 names reachable
- **e2e:** test-side database writes wait for the server instead of failing
- harden the S23 changes after the security review
- **shell:** the top bar fits 320 px at Large text
- make safeSegment idempotent and strip C1 and bidi characters
- download to a dot-leading random temp name
- never store an analysis while an archive is not opened
- run node and npm in the update CLI from the system PATH

### Performance

- **db:** index audit_log on (target, action) for the Link broken query

### Refactoring

- **env:** the Publish, sheet and disk e2e seams use isE2eSeamEnabled
- **rubrics:** the points input clamps to the schema's own POINTS_LIMIT
- **env:** one isE2eSeamEnabled helper for every e2e seam

## v0.12.1 — 2026-10-03

### Fixes

- the sign-out page's button waits for hydration
- keep the sign-out cover up until the page is left
- sign-out always leaves the app

## v0.12.0 — 2026-10-03

### Features

- load a task's grading sheet from its form link in one step
- **deploy:** one-file move, own tailscale node, backup pruning, link page
- **pwa:** installable app, static-only service worker, tighter proxy gate
- **retention:** daily cleanup of local caches and Admin → Storage
- **db:** record course archive and end dates for retention
- per-user text size and a separate code-viewer zoom
- one-step AI key setup with Gemini first
- **ui:** notifications page, top-bar count, email switches, grade-by
- **notify:** one notify() entry point with emit-only hooks and a tick
- **db:** notifications, email prefs and grade-by date (migration 0019)
- **import:** the dry run lists history rows a user replaces and codes a reclaim takes
- **review:** download solution files as soon as a student is opened
- **tasks:** link check specs to tasks by slug
- **files:** open .rar and .7z submissions through sandboxed bsdtar
- **admin:** allocation notice for unjoined Excel graders; hide Set UPN without Microsoft
- **admin:** codes, pending graders and Moodle history in the admin pages
- **history:** import Moodle grades as history; warn on sheet rows without a code
- **invites:** invite a workbook grader by name and move their history on redeem
- **timeline:** show workbook marks, pending grader names and imported grades
- **excel:** keep workbook graders without an account as pending graders
- **codes:** manual student codes and pending-grader rotation history
- **db:** migration 0018 for pending graders, history and marks

### Fixes

- **deploy:** refuse dev mail, relay trace and golden-update keys on import
- **retention:** one coverage rule; lock errors are not "busy"
- **deploy:** import only allowlisted env keys from an archive
- S17 review round 1 — redirect SSRF, load never switches silently
- no sideways overflow at Large on narrow screens
- **retention:** Delete files obeys safe mode; race-free cleanup lock
- **notify:** S20 round 1b — engine errors, stale grades, versions, labels
- a recognised key beats an earlier provider pick; px code padding
- **notify:** completion message also for tasks without any date
- **deploy:** refuse S21's e2e and AI override keys in an imported env
- **deploy:** migration-level guard, stricter env merge, opt-in Funnel
- tidy the key setup copy and keep the zoom control off the first line
- **retention:** purge only what the rules allow, in safe mode too
- keep the shell's appearance script out of React's script handling
- **checker:** never leave temp dirs behind, even after a timeout kill
- **notify:** S20 fix round 1 — completion, deadlines, refresh, dedupe
- **import:** Apply needs a new dry run after Replace changes; plan from codes already lost
- **import:** the dry run predicts what apply does for Replace and for codes held elsewhere
- **tasks:** spec-list caches ignore a clock that steps back; tests reset them
- **files:** build checker inputs without collisions, back off when a refusal cannot be saved
- **files:** never let a cached name start with a dot
- **review:** show the no-code notice only when the sheet has a student-code field
- **history:** a null or missing grades list is not an answer from Moodle
- **codes:** a reclaim names the admin and counts the squatter's grades that still carry the code
- **tasks:** cache a down checker and link specs only on active courses
- **files:** keep archive views out of students' reach and surface sandbox failures
- **codes:** a stronger source reclaims a package-squatted code; ignore bad idnumbers
- **history:** Moodle history skips the app's own published grades and drops cleared ones
- **rotation:** count each task and student once in workbook history
- **excel:** a real user takes over pending rows; review says why a code blocks Save
- **security:** bound workbook-created pending graders; claim only live work

### Refactoring

- move the AI tables to schema-ai and order 0020 before 0021
- **review:** write package codes as automatic (no actor) with S19's options

## v0.11.1 — 2026-10-02

### Features

- **relay:** new-UI 'Approve sign in' page and Back on a passkey page

### Fixes

- **relay:** read a shape-found number only when the card asks for one
- **relay:** read an Approve-page number only when it is unambiguous
- **relay:** never leave an accepted choice unanswered
- **web:** read only the relay's own result names, never prototype keys

## v0.11.0 — 2026-10-02

### Features

- **web:** choose how to verify, remember the type, self-help for passkey-only
- **relay:** answer an accepted choice with its method type
- **relay:** take the passkey page's other way and let the user choose a method

## v0.10.0 — 2026-10-02

### Features

- **admin:** set a user's TalTech username (UPN) for Microsoft linking
- **login:** Sign in with Microsoft and admin Moodle connections
- **relay:** treat passkey pages as needs_browser

### Fixes

- **login:** release the hand-off guard only on a back/forward restore
- **auth:** Set UPN only for graders and yourself, typed twice, announced
- **login:** let Continue work again after a failed hand-off POST
- **moodle:** name the admin's TalTech username on a connect mismatch
- **auth:** bind Moodle by full UPN unless local-part usernames are enabled
- **auth:** refuse a Microsoft account whose email belongs to another user
- **auth:** count only top-level document navigations on Microsoft GETs
- **login:** Sign in button, settings help, nav entry, single hand-off submit
- **review:** wait for Moodle access in Analyse and expire refused access
- **auth:** count only navigations on Microsoft GETs; clear __Host- cookie
- **auth:** bind Moodle to Microsoft users by username, drop on removal
- **auth:** link Microsoft accounts by UPN only and refuse guests
- **relay:** allow login.microsoft.com by default

## v0.9.3 — 2026-10-02

### Features

- **relay:** log the host of a blocked navigation

## v0.9.2 — 2026-10-02

### Features

- **login:** show the guided step in the sign-in panel
- **relay:** guided step for Microsoft pages the relay does not know
- **relay:** log masked page text on every Microsoft page change

### Fixes

- **login:** audit each guided step once per attempt; limit polling
- **relay:** harden the guided step's screenshot and actions
- **relay:** confine navigation to trusted origins; bound guided steps
- **login:** audit each guided step once, even without a screenshot

## v0.9.1 — 2026-10-02

### Fixes

- **auth:** accept the Moodle username as the typed login
- **relay:** handle Microsoft's combined email and password page
- **deploy:** relay without PrivateTmp; log the navigation error code

## v0.9.0 — 2026-10-02

### Features

- **checker:** CHECKER_SANDBOX_NPROC and bwrap --disable-userns
- **deploy:** systemd units, backup timer, install.sh and bwrap AppArmor profile
- **deploy:** rosgrader CLI for versioned updates, rollback, status and backups
- **web:** show the release version, add /healthz
- **release:** release script, changelog generation and root package
- **web:** copy review in the file, the section and a compare view
- **web:** copy groups, matched sections and multi-peer compare data
- **checker:** report matched line ranges per similar peer
- **review:** reviewer actions in the workspace top bar, direct-POST refusal e2e, s9 screenshots
- **review:** publish and responses-sheet append gated on approval, reviewer-only Apply, review mail tests, s9 e2e flows
- **review:** /admin/review list and actions, reviewer buttons in the workspace, grader-side status chips and return notes, nav badge
- **review:** effective reviewer setting, review state on grades, approve/return/edit-and-approve/approve-all, review mails
- **ai:** bring-your-own-key AI suggestions for needs-you rows, redaction, provider layer, profile setup
- **publish:** publish final grades to Moodle with preview, per-student retry, dry run in safe mode
- **safety:** safe mode — guard module, read-only Moodle allowlist, sheet and mail gating, test grades, Go live, banner and settings
- **invites:** emailed email-bound invites with resend, governance and reminder notifications
- **mail:** outbox, nodemailer SMTP sender, templates, /admin/outbox and Gmail runbook
- **review:** notice when a grade was made with an older sheet version (fix round 1, item 4)
- **grades:** S4b — sheet-sync state for admins, save refusal tests, direct-POST and admin e2e
- **review:** evidence drawer in the full-sheet layout; compact workspace tabs below xl
- **review:** grading workspace on S8's GradingSheet, grade save, sheet append
- **review:** workspace panes, submission file routes and similarity side-by-side
- **review:** checker client, analysis-on-open cache and safe submission reader
- **points:** admin adjustments, final-score overrides and the automatic late penalty
- **admin:** overview matrix, graders, student timeline, tasks & courses, import/export, similarity, audit
- **allocation:** Distribute with preview, Distribute new, drops pool, rebalance and reassign
- **queue:** real grader queue with rotation warnings, drops and course switcher
- **rubrics:** re-score existing grades with a newer sheet version
- **rubrics:** admin rubric builder, grading-sheet pages and demo media
- **rubric:** shared GradingSheet component with filters, auto/edited rows, keyboard and submit gating
- **rubrics:** Google Form import with Numeric weights and Forms API images
- **rubrics:** rubric model v2, media storage and persistence (rebased on S2, migration 0005)
- **web:** per-client cap on starting Uni-ID attempts
- **web:** real Uni-ID sign-in through the relay, manual token fallback, governance UI
- **auth:** admin governance with removal proposals and votes
- **relay:** Uni-ID login relay service with page state machine
- **excel:** grading workbook import with dry-run plan, and export in the original layout
- **google:** Forms rubric parser, Sheets response writer and weights reader
- **moodle:** typed web-service client, course sync, file cache, multi-course and student codes
- **db:** multi-course schema — courses, course_students, task course scoping, grading marks
- **checker:** configurable build-dir severity for only-desired-files (default almost)
- **checker:** schema_version, report status/reason and whitespace-normalised row keys
- add per-request nonce CSP and tighten security headers
- collapse nav to an icon rail below xl for dense screens
- add clickable mockup of queue, review, overview, users and login
- add synthetic mockup data
- add app shell, login gate routes and users admin
- add course-local date formatting and Python highlighter
- **checker:** analysis pipeline, FastAPI service and CLI with golden reports
- **checker:** winnowing similarity against peer submissions
- **checker:** bubblewrap colcon build sandbox with graceful skip
- **tasks:** rubric specs for tasks 1, 2, 3.1 and 3.2 with form coverage test
- **checker:** MuJoCo MJCF geometry, joint and inertia checks
- **checker:** rclpy node checks from static AST facts
- **checker:** check registry with file-layout and package checks
- **checker:** safe unpack of zip/tar/dir submissions with bomb and traversal guards
- **checker:** report contract models and JSON schema
- add design tokens and shadcn/ui primitives
- wire session cookies, proxy gate and admin-only audit reads
- add invite-only login gate, sessions and user admin
- add Drizzle schema, migrations and SQLite bootstrap
- add AES-256-GCM envelope crypto and token helpers

### Fixes

- **deploy:** round 2 — lock advances on success, restore point written on success, current switched only after the restore
- **deploy:** data-safety fix round 1 (restore point, recover, failed-update copy, downgrade guard)
- **deploy:** drop PrivateTmp from the checker unit so bwrap can create user namespaces
- **deploy:** clear start-limit state before every deliberate restart
- **deploy:** roll back on any failure after the point of no return, pin GitHub host key, harden units
- review round on fix round 2 (panel files from regions, abort signal on timeout, fixed hit order)
- **web:** serve only region-named peer files, mark stale peers in the panel, drop dead queued comparisons
- **checker:** starter code splits copies on both sides; bound the region cost across many files
- **web:** serve only peer files the hit names, pick the peer file by line, drop resubmitted peers
- **checker:** linear region merge, starter-code gaps, trimmed region edges
- review round on copy review
- **review:** fix round 2 — legacy settle from publish evidence (one-shot), edit-and-approve refuses unseen changes, approve-all dedupes ids
- **review:** fix round 1 — approval covers all student-visible text and what the reviewer saw, stale edits refused, legacy backfills, re-promoted reviewer, safe-mode rule for real grades, per-student reviewer check, lighter badge
- **s9:** S5 follow-ups N1–N8 — exact go-live restore, safe-mode tombstones, linear redaction, teacher text, mail claim, publish claim time, JPEG EOI, letter folding
- **publish:** claim each student before calling Moodle so concurrent Apply sends once (fix round 1, item 7)
- **sheets:** held-back real grades are retryable and swept once live; SafeModeBlocked is never 'unknown' (fix round 1, item 6)
- **ai:** no redirects, no echoed custom-server bodies, rate-limit slot reserved before any call (fix round 1, items 4+9)
- **ai:** redact across diacritics, package metadata, home paths and the whole course; strip image metadata, screenshots off by default (fix round 1, item 3)
- **mail:** suppress at enqueue, re-check per send, Go live suppresses queued mail; redact dev captures (fix round 1, items 2+8)
- **safety:** test adjustments/overrides never leak past Go live; discard restores the superseded real grade (fix round 1, items 1+5)
- **review:** viewing a rotation repeat also waits for the confirmation (fix round 1, item 3)
- **review:** similarity peers below the task's flag threshold stay on the server (fix round 1, item 2)
- **grades:** never duplicate a responses-sheet row on retry (fix round 1, item 1)
- **review:** harden submission reading and grade save after slice-5 review
- **s4:** review round — private rotation data, drops, +1 rotation, orphaned students, archived confirm loop
- **media:** at most 3 unfinished uploads per user, stale parts purged on every call; picture downloads only from googleusercontent.com
- **rubrics:** no sheets on archived-course or removed tasks; refuse imports without a form id
- **rubrics:** strict answer shapes, one shared rounding rule, blank rows score 0, own-property lookups
- **rubrics:** review round — autosave, upload and retry races, re-import safety, download and probe hardening
- **media:** keep dynamic media paths out of Turbopack file tracing
- **relay:** bounded MFA waits, short per-email window, sturdier log redaction
- **governance:** adding admins can't sway removals; removed admins return as graders
- **login:** no password in URLs, no open relay oracle, bounded start requests
- **relay:** ship the in-page detector as plain source so it survives tsx
- **google:** refuse duplicated header columns; USER_ENTERED-safe cells
- **excel:** blank Done never resets done; export Done as x/blank like the real workbook
- **moodle:** task slugs from real titles, removed assignments, archive/ordering races, null-tolerant schemas, download integrity, authorised file fetch, distribution eligibility
- **db:** task removal/stale columns (migration 0004) and fail-loud boot on tasks without a course
- **checker:** isolate /analyse in a timed child process and reject root/NUL paths
- **checker:** cgroup scope, dropped capabilities, nproc 64 and no-root rule for the build sandbox
- **checker:** follow MJCF frame/include, downgrade uncertain fails, test wheel body z axis
- **checker:** unresolvable rclpy constructs warn instead of failing
- **checker:** grade package name from package.xml/folder only, never the archive name
- show auto-check results only for opened students in queue mock
- cap sessions at 7 days and use __Host- cookie in production
- require a localhost base URL for dev login
- bind accounts to their Moodle identity on first login
- make grader codes unique and set-once for graders
- invites die with their creator's admin rights
- anchor runtime data ignores to repo root and commit DataTable
- show admin rule refusals instead of an error page
- slide session cookie only on GET navigations
- re-check admin inside immediate transactions
- require 16-byte GCM tags and 12-byte IVs on decrypt
- refuse with invite_used when an invite claim loses a race
- reject control-character open redirects in next param
- submit sign-out before the account menu unmounts
- **checker:** harden against hostile archives, XML and sources found in review
- **checker:** treat parser stack overflow on hostile sources as unparsable
