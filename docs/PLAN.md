# ROSGrader — IAS0220 grading hub — plan

Authored 2026-09-30 by the supervisor session (big-project scheme). Classification: **architectural**.
Approved by the user 2026-09-30. Every session starts by reading this file and `docs/PROGRESS.md`.

## 1. Context
IAS0220 *Robot Guidance and Software* (TalTech, 2026 autumn, ~66 students, 14 ROS 2 / MuJoCo tasks, deadlines
every Thursday 13:00 until 2026-12-18) is graded by a team of TAs across four disconnected systems: Moodle
(submissions), a SharePoint Excel (who grades whom, done, comments), one Google Form per task (the rubric) with
a responses Google Sheet (+ "Numeric" weights tab, + an Apps Script "Grader"). Goal: **one web app** on `newpc`
where a TalTech-authenticated grader sees their queue, opens a student, gets an automatic human-readable
analysis of the ROS package (files, naming, nodes/topics, MuJoCo geometry, build, similarity, optional AI notes),
a rubric pre-filled from that analysis, can open/download everything to verify, and saves the grade — which
lands in the existing responses sheet with the grader recorded. Admins see everything and run allocation,
exports and Moodle publishing. Needed ASAP (proper MVP), built with Claude cloud sessions to use free credits.

## 2. Facts verified (2026-09-30)
**Moodle** `moodle.taltech.ee`, course 37892 "IAS0220_EN_2026_sügis"; Tayyab has teacher/grading access.
- Login providers: `auth_oidc` "TalTech Uni-ID" (Microsoft Entra) + TARA (ID-card/Mobile-ID/Smart-ID). No local
  passwords → `/login/token.php` unusable. `tool_mobile_get_public_config`: `enablewebservices=1`,
  `enablemobilewebservice=1`, `typeoflogin=2`, `launchurl=/admin/tool/mobile/launch.php` → a mobile-app WS
  token is obtainable via the SSO launch flow (redirects to `moodlemobile://token=<base64>`).
- WS functions to use: `core_webservice_get_site_info`, `core_enrol_get_enrolled_users`,
  `mod_assign_get_assignments`, `mod_assign_get_submissions`, `mod_assign_get_grades`,
  `mod_assign_get_user_flags` (extensions), `mod_assign_save_grade`; files via `webservice/pluginfile.php?token=`.
- Assignments: Task 1, 2, 3.1, 3.2, 4.1, 4.2, 5.1, 5.2, 6.1, 6.2, 7, 8.1, 8.2, 9. Task 2: 66 participants,
  52 submitted, 52 "needs grading" (grades are not currently pushed to Moodle).
- Grading table identity fields: username + email (no ID number shown) → 6-digit code via WS `idnumber` is
  **unverified**; Excel import is the guaranteed source.

**SharePoint `Grading_2026.xlsx`** (owner Laura Piho): sheets Task1, Task2, Task3.1, Task3.2, Overview.
Task sheet columns `Eesnimi | Perekonnanimi | Package number | HW submitted | Grader | Done | Comments`.
Graders 2026: Dimitris, Laura, Juhan, Youcef, Bauka, Tayyab. Overview = per-student Yes/No per task.

**Google Drive `2026_grading_scripts`** (visible to e.tayyab1024@gmail.com only): forms for tasks 1, 2, 3.1,
3.2, 4.1, 4.2, 5.1, 5.2, 6.1, 6.2, 7, 8.1, 8.2; response sheets for tasks 1, 2, 3.1; Apps Script `Grader`
(id `1u1GaZGd…OlQ-`, could not be opened — user to supply). Response sheet = `Form responses 1`
(Timestamp, Email, grader code, student code, one column per grid row `Question [row]`, comments) + `Numeric`
tab (row 2 = per-column weights, e.g. −3/−5/−2 penalties, +3/+4 features; rows = points per response).

**Google Forms**: full structure (all pages) is in the public `viewform` HTML as `FB_PUBLIC_LOAD_DATA_`
(verified by parsing 3 forms, no auth). Item types seen: 0 short, 1 paragraph, 2 multiple choice, 6/8 section
text, 7 grid (rows × {Yes/No, Correct/Incorrect, Yes/Almost/No, All correct/1/2-3/4-6 mistakes}), 11 image,
**3 dropdown** (Task 3.2 uses dropdowns for Grader name and Student number instead of short text). Forms require
Google sign-in. Parsed structures of the Task 1, 2, 3.1, 3.2 forms are in `fixtures/forms/*.json` (dropdown
personal data replaced with synthetic values).

**newpc** Ubuntu 24.04.3, x86_64, 14 cores, 30 GiB RAM, 324 GB free, **no GPU**. Node 20.20 / npm 10.8,
Python 3.12.3, git, Google Chrome 143, **ROS 2 Jazzy (`ros-jazzy-desktop`)**, `bwrap` (AppArmor userns
restriction = 1, verify bwrap profile), Tailscale 1.102 with **Funnel on** `https://newpc.tail7ead09.ts.net`
(`/` → :7788). SSH alias `taltech-hpc` reaches `base.hpc.taltech.ee:22`. Missing: docker, pnpm, uv, ollama.
**TalTech HPC** OnDemand has a llama.cpp app (A100/L40, ~€0.62/GPU-h) — deferred (BYOK chosen).
**Local**: `gh` logged in as `Tayyab-Tahir1` (repo scope).

## 3. Decisions (locked with the user, 2026-09-30)
| Topic | Decision |
|---|---|
| Roles | **Admin**: everything — all tasks/students, every grader's work and attribution, allocation, users (admins add admins/graders), task/form config, exports, Moodle publish. **Grader**: sees and grades only their own assigned students; sees their own history. |
| Admins & access | **Single bootstrap admin = Tayyab** (seeded from config by TalTech email/Uni-ID username at first deploy). Everyone else joins **only by invitation**: an admin picks the role (**admin** or **grader**) first, optionally binds the invite to a TalTech email, then gets a **one-time invite link** (random 256-bit token, stored hashed, expiry default 7 days, revocable, single use) to send. Opening it → Uni-ID login → identity must match the bound email (if set) → user created with the pre-chosen role. **Anyone else who logs in successfully with TalTech (students/staff) is refused** ("not invited — ask an admin") and nothing is stored beyond an audit entry. Admins can list pending/used/expired invites, revoke invites, change roles, deactivate users. No self-registration. The last active admin cannot be demoted/deactivated. |
| Admin governance (2026-09-30) | **No admin can remove/demote another admin alone.** Removal/demotion of an admin = a **proposal** that needs yes votes from a **majority of the other active admins (target excluded) and at least 2 yes votes**, within 7 days (proposer's vote counts; any no-majority or expiry closes it). **Exception — exactly 2 active admins:** the **senior** admin (earliest `adminSince`, i.e. became admin first; resets if demoted and re-promoted) may remove/demote the other directly. With 1 admin nothing can be removed (last-admin rule). Admins may **step down** themselves (not if last admin). **Any single admin can deactivate graders** (audited). Every proposal, vote, outcome is in the audit log and shown as a **banner to all admins** until closed (email notifications later, when mail is configured).  **Adding admins (user decision 2026-09-30):** any single admin may promote a grader or send an admin invite (audited, banner). Only admins who were already admins when a proposal opened may vote on it / count as eligible. A removed admin is deactivated **and** reverts to grader (reactivation returns them as grader). Residual risk accepted by the user: colluding admins can add allies before opening a *new* proposal. |
| Multi-course / next years (2026-09-30) | The app is course-agnostic: a **Course** entity (Moodle course id, name, term/year, status active/archived). Admin "Courses" page lists the admin's Moodle courses (`core_enrol_get_users_courses`), **adds/updates a course from Moodle** (imports its assignments as tasks, roster, submissions; re-sync on demand), maps each task to its Google Form + responses sheet + check spec. Tasks/students/submissions/allocations/grades are course-scoped; archiving a course makes it read-only. Users, roles and graders' history persist across courses; rotation history is per course. Course switcher in the top bar. |
| Grading sheets become native (2026-09-30) | Long-term the app **replaces Google Forms/Sheets**. One unified **Rubric** model (sections, grid rows, single/multiple choice, short/long text, section text, **images and short videos**, points per option = the Numeric-tab weights, required flags) with **versions** (a version is frozen once any grade uses it; editing creates a new version; grades keep their version). Sources: (a) **Import from Google Form** — structure via public parse, **images via the Google Forms API** (service account shared on the forms folder) downloaded into app media storage so they're permanent; weights from the Numeric tab; (b) **Build in-app** — admin **rubric builder** (add/reorder sections & items, options with points, required, upload images ≤ 10 MB png/jpg/webp/gif and short videos ≤ 50 MB / ≤ 2 min mp4/webm, preview as grader, duplicate from another task/course). Grading sheet UI: **view mode** (read-only, pictures/videos shown) and **edit/complete mode**; **Submit only when every required item is answered**. Outputs per task: app DB always (source of truth for native rubrics); optional append to a Google responses sheet (legacy, per-task toggle); xlsx/CSV export; Moodle publish. Media stored under `DATA_DIR/media/` (content-hash names, served only to logged-in users, correct MIME, no SVG/HTML). |
| Email (2026-09-30) | App sends mail through a **dedicated no-reply Gmail account** (user creates it, e.g. `rosgrader.noreply@gmail.com`, 2-step verification + app password) via Gmail SMTP (smtp.gmail.com:465, nodemailer); `From: ROSGrader <…>`, footer "automated message — do not reply", no Reply-To. Credentials only in newpc's 0600 env file. **Invites:** admin chooses role → **enters the invitee's email** (required for emailed invites) → the invite is **bound to that email** → app emails the one-time link (HTML + plain text, course name, inviter, role, expiry); "copy link" remains as fallback; resend / revoke. Later uses: admin-vote notifications, grading-deadline reminders (opt-out per user). Outbox table with status + retry; failures visible to admins; rate limit ~100/day. |
| Points (2026-09-30) | Admins set **points per option** in the rubric builder (S8); changing points on a used sheet creates a new version and offers **"Re-score existing grades"** (preview of per-student changes → apply, audited). Per-grade **admin adjustments** (± with reason), exceptional **final-score override** (with reason), optional per-task **automatic late penalty** (off by default). Final = override ?? rubric score + adjustments; used by exports and Moodle publish (S4/S5). |
| Safe mode (2026-10-01) | **Nothing touches real students while testing.** Safe mode is **on by default**: the app may *read* Moodle (roster, submissions, files) but never calls a Moodle write function, never writes to a Google Sheet, and sends email only to an allowlist (the user's own addresses). Optional allowlists let a sandbox Moodle course / a copy of a responses sheet receive real writes. Grades saved in safe mode are tagged **test** and can never be published or appended; admins discard them before going live. `ROSGRADER_SAFE_MODE=1` on the server forces it; with the env off, an admin switches to **Live** in Admin → Settings (typed confirmation, audited, banner on every page in both modes). The user goes live for real students themselves. Built in S5 (`docs/briefs/S5-safe-mode.md`). |
| Admin review before publish (2026-10-01) | A grader's **Submit** never reaches Moodle: it puts the grade in the **review list**. One **reviewing admin per course, for all its tasks**, chosen by the **first admin** (the most senior active admin; until they choose, they are the reviewer). Only the reviewer may **Approve**, **Return to grader** (with a note), **Edit and approve**, **Approve all**, and **Publish to Moodle**. The reviewer's own grades go to the same list. Only approved grades are published; any later change to an approved grade sends it back for review. Other admins keep viewing and adjusting, but they can't approve or publish. Built in S9 (`docs/briefs/S9-review-gate.md`). |
| Copy review (2026-10-02) | When a student's work matches other students, the grader sees it where it happens. A **pop-up** appears on opening the student, a **notice bar** in each matching file, and the **copied lines are highlighted** with a popover listing the matching students and their scores. One click opens a **compare view of both or all** (2–4 columns, synced scrolling on the matched sections). Students linked by matches form **copy groups**, shown as a chip in the queue, the review list and the admin similarity page. Access does not widen: a grader sees a peer's file only when that peer matched the grader's own student. The checker reports matched line ranges as an additive change to the report contract. Built in S10 (`docs/briefs/S10-copy-review.md`). |
| Updates & versions (2026-10-02) | Releases are **git tags `vMAJOR.MINOR.PATCH`** on the private GitHub repo (go-live = `v1.0.0`); `CHANGELOG.md` is generated from the conventional commits; the version shows in the footer/About and to admins. On newpc a **`rosgrader` command** (in `~/.local/bin`) does `rosgrader --version`, `--check` (new release available? + changelog), `--update [vX.Y.Z]`, `--rollback`, `status`, `logs`, `backup`. **Update steps:** fetch the tag through a read-only deploy key → build it into `releases/<version>/` while the old version keeps serving → back up the SQLite DB → migrate → switch the `current` symlink → restart the systemd user units → health check → **automatic rollback** if the check fails. Old releases (last 3) and pre-update DB backups are kept. Rollback after a migration restores the pre-update DB, and the command warns that grades saved since then would be lost. Making a release from the Mac is one command (`npm run release -- minor`). All free: git, a GitHub deploy key and the existing systemd units. Built in S7. |
| Fast sign-in with passkeys (2026-10-02) | The first sign-in is always TalTech Uni-ID with MFA. After that, users can add a **passkey** (Face ID / Touch ID / Windows Hello / Android fingerprint or screen lock) in Profile → "Fast sign-in" and later sign in with one touch. A passkey sign-in works only while the person is an **active, invited user**, and it reuses their stored encrypted Moodle access. When that access expires, the app asks for one Uni-ID sign-in again. Each passkey belongs to one device, can be renamed or removed by its owner, and is revoked automatically when the user is deactivated or removed; admins can revoke a user's passkeys. A passkey is bound to the app's address (`newpc.tail7ead09.ts.net`), so a domain change means re-adding them. Standard WebAuthn, free. Built in S11 (`docs/briefs/S11-passkeys.md`). |
| Sign in with Microsoft (2026-10-02) | **The main sign-in is the standard Microsoft redirect (OpenID Connect)**: "Sign in with TalTech" opens Microsoft's real page **in the user's own browser** (passkeys, Face ID and Authenticator all work), and Microsoft sends the user back to ROSGrader signed in. **ROSGrader never sees TalTech passwords.** Identity is the Entra object id (bound on first sign-in) plus UPN/email; the invite-only gate and governance are unchanged. **Moodle access is separate:** admins connect their Moodle access once in Admin → Moodle connection (via the relay where it works, or the paste-a-link fallback). Sync and file downloads use a connected admin's access (course-wide service access); publishing uses the reviewer's own access. Graders no longer need Moodle access to sign in. **Password first, Microsoft hand-off** (user, 2026-10-02): the login form takes Uni-ID email + password and tries the relay sign-in; number match / push / code are relayed inline. If Microsoft asks for anything the relay cannot do (passkey, security-info setup, unknown page), the attempt is cancelled and the browser goes automatically to Microsoft's own page with the email pre-filled; the user finishes the step there and Microsoft returns them to ROSGrader signed in. A "Sign in with Microsoft instead" link is always shown; admins can turn password sign-in off. Prerequisite: an **app registration** in Microsoft Entra, preferably in TalTech's tenant (`docs/runbooks/microsoft-app-registration.md`). **S11 app passkeys are dropped**, since Microsoft sign-in already gives one-touch passkey/Face ID sign-in. Built in S14. |
| Email + password sign-in (2026-10-05) | **Supersedes person sign-in in "Login", "Sign in with Microsoft" and "Admins & access" (matching by Uni-ID).** TalTech users were refused at invite acceptance because TalTech has short and long address forms, and the invite's bound email had to equal the typed Uni-ID email and the Moodle profile email or username. People now sign in with **email + password**. The login accepts the stored email or the stored username, so both TalTech forms work. Admins invite **any email** (Gmail or TalTech; the email is required). The invitee opens the one-time link, creates a password and is signed in. **Two-step** is an authenticator app (TOTP: Google and Microsoft Authenticator). It is optional: offered right after the password is created (Skip) and in Profile (set up / change / turn off). There are no backup codes; a lost phone means an admin resets two-step (a grader's by any admin, an admin's by the senior admin only). **Forgot password** is a self-service email link (1 h) plus admin-sent links (7 days). Joined users get "create your password" links and pending invites get the new invite email, both when an admin clicks the "Move to passwords" buttons. Revoked and expired invites can be deleted one at a time or cleared together. People choose their own display name (invite form, set-up link, Profile → Name); sign-in no longer overwrites it. **Moodle connection watch** (user, 2026-10-05: admins rarely open the app, graders use it daily): every 6 h the app checks each admin connection. Expiry alerts the owner (in-app + email), and all admins when sync has stopped. While it stays stopped, all admins get a daily reminder. The owner gets a reminder to reconnect after 70 days (`ROSGRADER_MOODLE_RECONNECT_DAYS`). Admin → Moodle connection shows each connection's health and a reconnect-by date. The Uni-ID relay stays only for Admin → Moodle connection; an admin with no Moodle account bound may connect one, which is then bound. TalTech person sign-in is kept only behind the operator env `ROSGRADER_TALTECH_SIGNIN=1` (emergency/bootstrap). scrypt (N=2^15, r=8, p=3); TOTP secrets are encrypted with `ROSGRADER_SECRET_KEY`. Built in S33a/S33b (`docs/briefs/S33-password-signin.md`), released as **v1.1.0**. |
| Improvements v0.12 (2026-10-03) | Files show as soon as a student is opened (no spec needed; .rar/.7z unpacked via bsdtar in bwrap) — S18. Student code = Excel Package number (+ from the package name, + admin manual edit); Excel history kept (grader, done, comments, HW submitted, Overview) and Moodle grades imported as read-only history; Excel graders without an account become pending graders, the admin picks the Excel name at invite and the history moves on first sign-in — S19. Email via a Gmail no-reply: assigned, resubmitted, reviewer summary once per task, grade returned, grading-deadline reminder — S20. Easier per-grader AI key (Gemini first, auto-detect/test/save) and text size Small/Medium/Large + code zoom, saved per user — S21. |
| Notifications (2026-10-02) | Graders and admins are told about everything that concerns them, **in the app** (a bell with an unread count and a notifications page) **and by email** through the no-reply outbox, following the safe-mode rules. Email for assignments is **one per grader per admin action** ("You have 11 new students in Task 4.1"), never one per student. Events: students assigned or reassigned to you (Distribute, Distribute new, reassign from drops) · a student moved away from you · an assigned student resubmitted · a grade returned or edited (S9) · the grade-by date coming up (an optional per-task date; automatic reminders 2 days before and on the day, only to graders with work left) · for admins and the reviewer, a dropped student needs reassigning, grades are waiting for review (**to the reviewer, once per task**: when every student of that task who needs grading has a submitted grade, or on the task's grade-by date, whichever comes first; never daily or per grade) and an invite was accepted. Each user picks **per event: email now / daily digest / app only**; governance and return/edit mails are always sent. Built in S12 (`docs/briefs/S12-notifications.md`). |
| Address & app install (2026-10-02) | **Option A**: the app stays behind Tailscale Funnel, so it is encrypted end to end to the server and Cloudflare never sees TalTech passwords. Users get a **short, easy link** that forwards to the app (GitHub Pages or afraid.org web forwarding, free; the exact name is confirmed with the user before anything is published). ROSGrader becomes an **installable app** (PWA: "Add to Home Screen" / "Install"), so users open it from an icon. Own domain via Cloudflare: declined (TLS is decrypted at Cloudflare). Built in S13. |
| Portability (2026-10-02) | The app must move to another machine (e.g. a lab server) easily and keep working. **Stable address:** ROSGrader gets its **own Tailscale node named `rosgrader`** (a second, userspace `tailscaled` run as a user service), so the address is `https://rosgrader.tail7ead09.ts.net`, independent of the host. Passkeys, links and bookmarks survive a move. **Move:** `rosgrader export` → one encrypted archive (DB, files, media, env including secrets, the node state) → `install.sh` on the new machine → `rosgrader import` → health check; documented, rehearsed and tested. Supported hosts are Ubuntu 22.04/24.04 with Node 20+, Python 3.10+, Chrome and bwrap. Built in S13, before S11 passkeys go live. |
| Data retention (2026-10-02) | Student files live **only on the server** (graders' machines keep only what they explicitly download). Automatic cleanup, with admin-adjustable defaults: **downloaded and unpacked submissions** are removed 30 days after the student's grade for that task is published (they can be re-fetched from Moodle on demand); **checker build and temp folders** are removed right after each analysis; **old analysis reports** are pruned to those a grade references plus the latest per submission; **sent outbox rows** are deleted after 90 days; **DB backups** keep 14 daily and the last 5 pre-update or rollback copies; **an archived course's files** are removed 30 days after archiving. Grades, rubrics and the audit log are kept until an admin deletes the course; one year after a course ends, admins are reminded. Admin → Storage shows disk use per category, with a warning at 80 %. Built in S13. |
| Login | **App-relayed Uni-ID**: our form takes Uni-ID email+password → headless Chrome on newpc runs Microsoft SSO → Moodle mobile launch → captures `moodlemobile://token`. Relays MFA (Authenticator **number match** + **push approve**; TOTP fallback) to our UI. Password held in memory only for the attempt; Moodle token stored AES-GCM encrypted. Identity from `core_webservice_get_site_info` (+ user fields) must belong to an active user or a valid invite (see Admins & access). |
| Grader profile | Name, Uni-ID username, email, Moodle user id captured at login; grader sets their "grader code" once. |
| Rubric source | Parse the task's Google Form automatically from its URL (`FB_PUBLIC_LOAD_DATA_`); weights optionally read from the Numeric tab row 2 to preview points. New forms = admin pastes URL. |
| Grade output | **App appends the row to the task's "(Responses)" Google Sheet** via a Google service account, matching header text exactly (email = grader TalTech email, grader code, student code, `Question [row]` answers in form option text, both comment fields). App DB also stores every grade + audit trail. |
| Excel | **Import once** (grader assignment/done/comments/codes) → app is master → **Export xlsx** in the same layout. |
| Allocation (updated 2026-09-30) | **Admin clicks "Distribute"** per task (nothing automatic). Only students that **need grading** are distributed: Moodle status *submitted* (not draft/new/no submission), not already graded, and **not** covered by an extension whose extended deadline hasn't passed (they become eligible afterwards and show under "Waiting — extension until …"); late submissions are included and flagged. Even split among all active users — **every admin is always a grader too** (no opt-out), minimising repeat grader–student pairs. Later arrivals (late/extension) → "Distribute new" assigns only the unassigned eligible ones. **Graders cannot switch or take others' students**: a grader may **Drop** a student from their list (optional reason; not after grading started unless admin); dropped students go to an **Unassigned** pool; any admin reassigns them to another grader or to themselves. Rotation: previous-grader warnings everywhere (highlight + hover card), confirmation before opening, never blocking. Graders see only their own students.  **Balancing (2026-09-30):** the pool = **all active users** — every admin is always also a grader (admins only have extra powers on top; no opt-out switch). Uneven counts resolve automatically: everyone gets ⌊n/g⌋ and the remainder r goes as +1 to r people, **rotating across tasks** (those who got an extra last time are last in line; ties by fewer total students this course). Dropped students show **"Dropped by <name> · <time> · <reason> — needs reassignment"** in the Unassigned pool, admin overview and the student's timeline until reassigned; reassign suggests the grader(s) currently **below their fair share** first, and graders below fair share are highlighted on the allocation board with "can take N more". |
| Automatic distribution (2026-10-08, S37) | Supersedes "nothing automatic" above, **per course, off by default** (Admin → Settings; any admin; audited). While on, a 15-minute pass (Moodle sync with the service access, then the checks; also started at server boot) hands out every new eligible submission of tasks **still being graded** (grade-by date not passed, or no dates) with the Distribute planner — before the deadline, at it, and late work after it. The planner now picks the +1 holders inside the flow, so a lone arrival avoids a repeat pair and the +1 rotation only breaks ties. **Before the task's deadline (S38, 2026-10-08)** arrivals are held back to the expected split: each grader may hold at most their share of the **expected number of submissions** (the course's average over earlier tasks; the roster on the first task; the task's own count once higher — 51 over 8 graders = 6 each, 7 for three, the +1 rotating), and **busy graders** (more than 2 ungraded students on earlier tasks whose grade-by date has not passed; a returned grade counts) get nothing until they are down to 2 or that grade-by date passes; whatever nobody may take waits in the pool. **At the deadline** everything waiting goes to everyone by the normal fair split, busy or not, and the split is **evened out once**: students automatic distribution placed and their grader has not opened move from graders above their fair share to those below it (repeat pairs still avoided; the fullest keep the +1; re-armed if the deadline moves later; the grader who loses students gets one "moved away" notification). Dropped students and those of deactivated users stay manual. Runs are recorded as automatic (`created_by` = senior admin). Graders get one in-app row per task and day with the day's total, and at most one email. Admins get a summary an hour after the deadline; with the switch off, "N submissions to distribute" then, and daily from 08:00 for a week while any wait (email kind "Distribution after a deadline"). |
| Autonomy trigger | Analysis runs **only when a grader opens a student**; cached per submission version; manual "re-analyse". |
| Checks | Static (files/naming/package/AST/MuJoCo XML) + **ROS sandbox `colcon build`** (bwrap, no network, CPU/mem/time limits, native Jazzy) + **similarity** vs other submissions of same task. Output = human-readable report with evidence per rubric row. |
| AI | **BYOK only (MVP)**: each grader adds a free key (Groq / Gemini / OpenRouter) via guided "get key → paste → test" UI, stored encrypted; OpenAI-compatible provider layer (HPC llama.cpp can plug in later). Only code, screenshots, student code sent — never names/emails. AI suggests, never finalises.  **ChatGPT plan (2026-10-01):** OpenAI's "Sign in with ChatGPT" (DevDay 2026) can't be used yet — hosted websites need commercial-partner approval (waitlist), plan usage is Plus/Pro only (Edu not listed), and the open path targets local desktop/CLI apps. S5 leaves a documented `chatgpt-plan` provider slot; user may apply via OpenAI's interest form. **AI check (S40, 2026-10-08, user's decision):** with a key saved, the AI runs on a grader's first open of a student (kept per submission version; "Run again" on request), answers the rows that need the grader and cross-checks the checker's answers; it fills empty rows, replaces a checker answer only at ≥ 70 % confidence with a reason (else "AI disagrees"), never overwrites the grader's answers, sends screenshots only on "Run again with screenshots", and writes no feedback paragraph. **Reference solutions and file-only answers (S41, 2026-10-08, user's decision):** no new YAML check specs are needed: the AI reads the grading form's own instructions and each course's reference repository (Admin → Settings, GitHub, daily refresh; matched to tasks by number, editable per task) and answers only rows the files settle — behaviour, plots and videos stay with the grader, who downloads the submission; a row is filled only at ≥ 70 % confidence; tasks without a spec get the AI check on the files alone. |
| Moodle push | **Admin-triggered** "Publish to Moodle" per task (points + student comment via `mod_assign_save_grade`). |
| Dashboard extras | Late/extension flags; per-student history timeline; grader workload & progress (admin). |
| Slack | Skipped for now. |
| Domain | **Tailscale Funnel** on newpc, `https://newpc.tail7ead09.ts.net:8443` (port 443 `/` is already mapped to another service and stays untouched) (public HTTPS, works anywhere). |
| Stack | Next.js 16 + React 19 + TS + Tailwind 4 + shadcn/ui + SQLite (Drizzle) + Vitest/Playwright; Python 3.12 checker (FastAPI, localhost only); Node Playwright relay using system Chrome (`channel: 'chrome'`). systemd **user** services, no Docker. |
| Design | `/ui-ux-pro-max` + `/design` (design-system, ui-styling, brand; logo/icon generators need a Gemini key + pip install → ask then, fallback hand-made SVG) + `frontend-design`. Clickable mockup approved by the user before the UI build. |
| Maker credit | "Designed & built by **Tayyab Tahir**" with a `mailto:e.tayyab1024@gmail.com` link and a GitHub mark icon → `https://github.com/Tayyab-Tahir1`, in the app footer, on the login screen, and on an About page. Shipped as a reusable `<MakerCredit/>` component (in S1 mockup + shell). |
| Repo / workers | Private `github.com/Tayyab-Tahir1/rosgrader`. Workers = **Claude cloud sessions** (free credits) on branches `s<N>-<role>`, opening draft PRs; **synthetic fixtures only** in the repo/cloud. Real-data integration + deploy = local session with newpc access. |
| Google | User creates free GCP service account on e.tayyab1024 (guided), shares `2026_grading_scripts`; user supplies the Apps Script code/behaviour. |

## 4. Product definition
**ROSGrader** — "open a student, see what's wrong, confirm, save." Surfaces:
- **Grader**: *My queue* (per task, status chips: to do / in progress / done, late flag, auto-check score badge,
  "graded before" marker) → **Review workspace**: left file tree (unpacked submission), centre code viewer
  (syntax-highlighted, search) / image viewer (screenshots side-by-side) / build log, right **report + rubric**
  (each rubric row pre-answered with evidence link + confidence; paragraph fields with templated comments);
  download original zip; Save → sheet + DB. Profile: grader code, AI key.
- **Admin**: *Course overview* (students × tasks matrix: submitted/when/late/graded/points/grader),
  *Task detail* (submission stats, allocation board with rotation warnings, publish to Moodle), *Graders*
  (workload/progress/avg time), *Student timeline*, *Users & invites* (choose role → generate/copy one-time invite link;
  pending/used/expired list; revoke; change role; deactivate), *Tasks config* (Moodle assignment ↔ Form URL
  ↔ Responses sheet ↔ check spec), *Import/Export xlsx*, *Audit log*.

## 5. Architecture
```
rosgrader/                       (local: /Volumes/PortableSSD/Projects/IAS0220_grading; newpc: ~/Projects/rosgrader)
├── apps/web/                    Next.js 16 app (UI + route handlers + server actions)
│   ├── src/app/(auth)/login     relay login UI (email/password → MFA number/push waiting state)
│   ├── src/app/(app)/…          queue, review/[task]/[student], admin/*
│   ├── src/lib/db/              Drizzle schema + migrations (SQLite file in DATA_DIR)
│   ├── src/lib/auth/            session cookie, roles, allowlist, CSRF, rate limit
│   ├── src/lib/moodle/          typed WS client + sync (roster, assignments, submissions, flags, files)
│   ├── src/lib/google/          form parser (FB_PUBLIC_LOAD_DATA_), Sheets writer/reader (service account)
│   ├── src/lib/excel/           xlsx import/export (exceljs)
│   ├── src/lib/ai/              OpenAI-compatible provider layer, BYOK key vault, prompt builders, redaction
│   └── src/lib/checker-client/  calls the Python checker over localhost
├── services/checker/            Python 3.12 FastAPI (127.0.0.1 only)
│   ├── unpack.py                safe zip/tar extraction (zip-slip, size/count bomb limits)
│   ├── checks/                  files.py, package.py (package.xml/setup.py), rosnodes.py (AST: node names,
│   │                            create_publisher/subscription topics+types, timer periods), mujoco.py (XML:
│   │                            bodies/joints/geoms, wheel spacing/diameter, visuals), screenshots.py
│   ├── sandbox.py               bwrap + prlimit colcon build (no net, tmpfs, timeout), captured log
│   ├── similarity.py            token winnowing fingerprints across same-task submissions
│   └── report.py                RubricRow → {answer, confidence, evidence[]} + markdown summary
├── services/relay/              Node Playwright Uni-ID relay (127.0.0.1 only): start(email,pw) → state stream
│                                (mfa_number | push_wait | totp | done(token) | error)
├── tasks/<task-id>.yaml         check spec per task: rubric row text → check id + params (e.g. wheel_spacing 0.35)
├── fixtures/                    SYNTHETIC submissions (good / broken variants) for tasks 1, 2, 3.1, 3.2 + fake
│                                Moodle WS JSON + fake form HTML — no real student data, ever
├── design-system/rosgrader/     MASTER.md tokens (ui-ux-pro-max --persist)
├── deploy/                      systemd user units, Funnel command, backup script, runbook
└── docs/                        PLAN.md, PROGRESS.md, briefs/
```
Data flow: login → relay → Moodle token → session. Queue page → (stale > 5 min) Moodle sync → DB. Open student
→ download files (cached in `DATA_DIR/submissions/<task>/<student>/<version>/`) → checker `/analyse` (static
→ sandbox build → similarity) → report cached → (optional) AI pass with grader's key → rubric pre-filled →
grader edits → Save → DB + Sheets append → admin Publish → Moodle.

## 6. Domain design
- **Invite**(tokenHash, role, boundEmail?, createdBy, expiresAt, usedBy?, usedAt?, revokedAt?). Login gate
  order: SSO identity → active User? → else valid invite token in the login flow? → else refuse + audit.
- **Course**(moodleCourseId, name, term, status active|archived, createdBy); all task-level entities carry
  `courseId`. **AdminRemovalProposal**(targetId, proposerId, action remove|demote, createdAt, expiresAt,
  status open|passed|rejected|expired|cancelled) + **Vote**(proposalId, voterId, yes|no, at); User gains `adminSince`.
- **Entities**: User(role, active, invitedBy, moodleId, username, email, name, graderCode, encMoodleToken, encAiKeys), Student
  (moodleId, name, email, code, codeSource), Task(moodleCmid, assignId, formUrl, responsesSheetId, specId,
  weights, deadlines), Submission(task, student, status, timemodified, late, extension, version hash, files),
  Allocation(task, student, grader, assignedBy, overrideConfirmed), Grade(task, student, grader, answers JSON,
  comments, points, sheetRow, publishedAt), AnalysisRun(submission version, report JSON, durations), AuditLog.
- **Rotation**: prior graders of a student = Grades/Allocations on earlier tasks; auto-assign minimises repeats
  then balances load; manual override records `overrideConfirmed`.
- **Rubric mapping**: grid row → check id in `tasks/<id>.yaml`; unmapped / subjective rows = "needs human" (AI
  suggestion if key present). Answers only ever use the form's own option strings.
- **Access control**: every route/file stream checks role; graders only for students allocated to them.
- **Security/GDPR**: data stays on newpc; secrets in `~/.config/rosgrader/env` (0600); cookie httpOnly/Secure/
  SameSite=Lax + CSRF; login rate limit; untrusted code only inside bwrap; relay never logs credentials;
  retention: purge submissions after course end (admin action).

## 7. Dependencies & budget
Free: Moodle WS, Google Sheets API (service account), Tailscale Funnel, BYOK free tiers. Cloud worker credits:
user's free Claude cloud credits. No paid services. Installs on newpc (ask at S7): Python venv packages
(fastapi, uvicorn, lxml), npm deps, Playwright uses system Chrome (no browser download).

## 8. Verification & Definition of Done (supervisor runs before accepting any session)
- `apps/web`: `npm run lint` · `npx tsc --noEmit` · `npm test` (Vitest) · `npm run build`; UI sessions also
  `npm run test:e2e` (Playwright, fixtures only, hermetic).
- `services/checker`: `python3 -m py_compile` on changed files; `python3 -m pytest -q` in its venv (cloud) /
  project venv (newpc); report snapshots on all fixtures reproduced by the supervisor.
- `services/relay`: `npx tsc --noEmit` + unit tests with a mocked login page state machine.
- Scope: `git diff --stat` vs brief; no secrets/`.env*`/data dirs committed; no debug prints/TODO stubs; files
  < 800 lines. Code-review subagent every session (Opus for core, Sonnet for routine).

## 9. Session plan
| # | Goal & deliverables | Worker (where, model, flag) | Done when |
|---|---|---|---|
| S0 | **Setup** (supervisor): create private repo, `git init`, commit PLAN/PROGRESS/briefs, generate synthetic fixtures spec, push. | supervisor (local) | repo pushed; S1 brief in `docs/briefs/` |
| S1 | **Foundation + design**: monorepo scaffold; Next.js 16/Tailwind 4/shadcn; Drizzle schema + migrations for all entities; session/roles middleware, **invite system** (create/redeem/revoke, login gate refusing un-invited identities,
bootstrap admin seed) with a **dev-login stub** standing in for Uni-ID; `/design` + `/ui-ux-pro-max` → `design-system/rosgrader/MASTER.md` tokens; app shell; **clickable mockup** of queue, review workspace, admin overview (static data) for user approval. | cloud `rosgrader-s1-foundation` (opus, core) | DoD green; mockup approved by user |
| S2 | **Integrations (TS)**: Moodle WS client + sync + file cache; late/extension flags; Google Form parser (all item types, fixtures of the 3 real public forms' structure); Sheets append/read (mocked SA); weights reader; xlsx import/export. | cloud `rosgrader-s2-integrations` (sonnet, routine) | tests against fixtures; round-trip xlsx |
| S3 | **Checker service (Py)**: safe unpack; static checks for tasks 1, 2, 3.1, 3.2 (+ generic spec engine); bwrap sandbox runner (skips gracefully where bwrap/ROS absent); similarity; report JSON + markdown; synthetic fixtures (good/broken). | cloud `rosgrader-s3-checker` (opus, core) | pytest green; reports correct on every fixture variant |
| S4 | **UI build**: grader queue, review workspace (file tree, code/image viewer, report, pre-filled rubric, save), admin overview matrix, task detail + allocation board (auto-assign, rotation confirm), graders workload, student timeline, users/roles, tasks config. | cloud `rosgrader-s4-ui` (sonnet high, routine+design) | e2e flows pass on fixtures; screenshots at 1440/1024/768 |
| S5 | **AI + publish + email**: mailer (Gmail SMTP, outbox, emailed bound invites, governance notifications); BYOK vault + guided key setup/test (Groq/Gemini/OpenRouter), redaction, AI suggestions for "needs human" rows + narrative report (vision for screenshots); admin Publish to Moodle; audit log view. | cloud `rosgrader-s5-ai-publish` (sonnet, routine) | tests with mocked providers; no PII in prompts (test) |
| S6 | **Uni-ID relay + real integration** (needs you present for MFA): relay service against the live Microsoft login; real Moodle token; verify `idnumber`; GCP service account setup (guided) + share folder; Apps Script review; real Excel import; one real task end-to-end in a local run. | local `rosgrader-s6-integration` (opus, core) | you log in with Uni-ID+MFA; Task 3.2 list + one analysed student shown |
| S8 | **Rubric builder + media + Forms-API import**: unified Rubric model v2 with versions, media storage/serving, Google Form import incl. images (Forms API) + Numeric weights, admin builder UI (sections/items/options/points/required/media, reorder, preview, duplicate), grading sheet renders media, native scoring replaces Numeric tab, per-task output toggles. | cloud `rosgrader-s8-rubrics` (opus, core) | builder creates a sheet with image+video used to grade a fixture end-to-end; imported Task 3.1 form shows its images |
| S7 | **Deploy on newpc**: `~/Projects/rosgrader`, venv, `npm ci && npm run build`, systemd user units (web, checker, relay), bwrap sandbox verified with ROS Jazzy, Tailscale Funnel :8443, SQLite backup timer, runbook; security review. | local `rosgrader-s7-deploy` (sonnet, routine) + security-reviewer | https URL works from phone off-LAN; graders can log in |
Parallel: S2 ∥ S3 (disjoint: `apps/web/src/lib/{moodle,google,excel}` vs `services/checker`). S4 after S1 mockup
approval (can overlap S3). S5 after S2+S4. S6 relay part may start right after S1 (disjoint `services/relay`).
Target: S1–S3 within ~3 days, S4–S5 ~2 days, S6–S7 ~1–2 days → MVP live ≈ 7 Oct (before Task 4.1 grading).

## 10. Orchestration protocol (project-specific)
- Workers are **cloud sessions** started by you at claude.ai/code on repo `Tayyab-Tahir1/rosgrader` with the
  one-line prompt the supervisor gives ("Execute docs/briefs/S<N>-<role>.md; work on branch s<N>-<role>; open a
  draft PR; do not merge"). Cloud sessions cannot message back → supervisor verifies by fetching the branch/PR.
- Briefs state: allowed paths, no real data, tests first, DoD commands, module size ≤ 800 lines, no commits to
  `main`, subagents report only to the worker.
- S6/S7 are local sessions (need newpc, Moodle, MFA). Nothing on newpc is changed before S7 and each install/
  service/Funnel change there is confirmed with you first.
- Commits/merges only when you ask; the supervisor merges PRs after verification + review.

## 11. Risks & mitigations
| Risk | Mitigation |
|---|---|
| Microsoft login automation breaks / bot-detected / against TalTech IT policy | Relay uses real Chrome (not bundled Chromium), human-paced; fallback built in S6: manual "browser SSO + paste token link" flow. Tokens last weeks, so logins are rare. |
| `mod_assign_*` not in the mobile-app service for TAs' role | Verify in S6 with your token; fallback: admin token for sync, grader token for identity only. |
| Apps Script relies on `onFormSubmit` trigger (sheet-append bypasses it) | Read script in S6; if needed call its function via a time-driven trigger or submit via pre-filled form link fallback. |
| Student code not in Moodle | Excel import is the primary source; mismatch flags vs package name. |
| bwrap blocked by AppArmor userns restriction | Verify in S7; fallback: dedicated low-priv user + `systemd-run --user` scope with `PrivateNetwork`, or skip build check (static checks still run). |
| Malicious/huge submissions | Safe unpack limits, sandbox, timeouts, localhost-only services. |
| Cloud workers need data they can't have | Rich synthetic fixtures (S0/S3) mirroring real rubric rows; real-data check only in S6. |
| Schedule slip | MVP cut line: login + sync + queue + review + static checks + sheet save; AI/publish/timeline can trail. |

## 12. First action after approval
1. `git init` in `/Volumes/PortableSSD/Projects/IAS0220_grading`, create private repo `Tayyab-Tahir1/rosgrader`
   (`gh repo create --private`), add `.gitignore` (data/, .env*, node_modules, .venv).
2. Write `docs/PLAN.md` (this file), `docs/PROGRESS.md`, `docs/briefs/S1-foundation.md` (+ S2, S3 briefs so
   they can start in parallel right after S1 lands), fixture spec (rubrics of tasks 1/2/3.1 already extracted).
3. Push, then hand you the exact cloud-session prompt for S1 and stop.
4. Save a project memory (roles, hosting, decisions pointer).

## v0.13 — finish (2026-10-03)
User: finish everything without their intervention, then email them to test; demo videos for admin and grader;
a short generic domain that works without Tailscale (GoDaddy → Cloudflare Tunnel). Safe mode stays on until the user
says otherwise.

| Session | Brief | Worker | Migration |
|---|---|---|---|
| Hotfix | sign-out always leaves the app → v0.12.1 | rosgrader-s13-portability | — |
| S22 | docs/briefs/S22-followups-web.md | rosgrader-s19-history | 0022 |
| S23 | docs/briefs/S23-followups-ops.md | rosgrader-s18-files | — |
| S24 | docs/briefs/S24-custom-domain.md — **on hold** (2026-10-03): the user's supervisor or TalTech IT will decide on a domain; until then the short link https://tinyurl.com/rosgrader → the :8443 Funnel address | — | — |
| S25 | docs/briefs/S25-demo-videos.md (after S22, S23 and the hotfix) | rosgrader-s21-comfort | — |

Then: v0.13.0 → `rosgrader --update` on newpc → email the user. User-only step: turning safe mode off.


## v1.1 — email + password sign-in (2026-10-05)
The user asked for the big-project scheme: two parallel local Opus workers (medium effort) share one worktree `/Volumes/PortableSSD/Projects/IAS0220_grading-s33` (branch `s33-password-signin`), each owning disjoint paths.

| Session | Brief | Worker | Migration |
|---|---|---|---|
| S33a | docs/briefs/S33a-core.md — logic, data, mail (`src/lib`, `drizzle`, proxy, next.config, runbook) | rosgrader-s33a-core | 0026 |
| S33b | docs/briefs/S33b-ui.md — pages, components, e2e (`src/app`, `src/components`, `e2e`) | rosgrader-s33b-ui | — |

Then: supervisor DoD + Opus code and security review → fixes → PR → merge → `npm run release -- minor` (v1.1.0) → push → the user runs `rosgrader --update v1.1.0` on lab.

## v1.7 — TA meetings (2026-10-13)
The user asked for a place to log weekly TA meetings: each TA sees the students of their Moodle group (Participants →
Groups, one group per TA, named after the TA), logs date, task, attended or absent, a 0–10 rating (attended only),
comments and image/PDF attachments, and emails students through desktop Outlook (`mailto:`). Admins see every log and
export it to Excel. Decisions with the user: "student role only" applies to Meetings only; the current TA sees the
whole history of their students and edits only their own entries; the rating is optional; the task list is the live
tasks plus "General / other"; attachments are PNG, JPEG, WebP or PDF up to 10 MB, ten per meeting.

| Session | Scope | Worker | Migration |
|---|---|---|---|
| S45 | Moodle groups and roles in the sync; `src/lib/meetings`; `/meetings` (My students, student log, All meetings + export, Groups); e2e | supervisor (local) | 0032 |

Then: DoD + code and security review → fixes → PR → merge (by the user) → `npm run release -- minor` (v1.7.0) → push →
the user runs `rosgrader --update v1.7.0` on lab.

### S46: Publish from Review, TA-meeting markers, strict rotation, full grading history (2026-10-16)

Asked by the user: approved grades never reached Moodle (approval sends nothing, and the separate Publish page was
never run: 60 approved grades waiting); show each student's TA meeting (attended, rating, TA) on the Overview and in
Review; a switch, plus a minimum TA rating, so only students who attended are published; a student allocated but not
yet graded on Task 4.1 must not go to the same grader on 4.2; My queue → History stopped at Task 3.1 and should look
professional. Decisions with the user: Publish moves into Review (select or unselect any student, non-attendees
flagged red, the switch on that tab); a meeting counts for a task only when logged for it; publishing relies only on
a working Moodle connection (the reviewer's, else any connected admin's); the previous task's grader is never
repeated unless nobody else can take the student (before the deadline the student waits).

| Session | Scope | Worker | Migration |
|---|---|---|---|
| S46 | `lib/meetings/marks`; Review → Publish tab, `no_meeting` / `low_meeting_score`, publish account fallback; rotation counts allocations, strict previous-task rule; history from app grades, workbook marks and sheets, redesigned with charts | supervisor + two worktree workers | 0033 |

### S47: Videos in the review's Media tab (2026-10-20)

Asked by the user: students also submit videos (MKV, MP4 or any other format); graders should watch them where the
screenshots are, and the Screenshots tab should be called Media. Decision with the user: play what the browser can,
and convert the rest with ffmpeg on the server when it is installed (otherwise a Download).

| Session | Scope | Worker | Migration |
|---|---|---|---|
| S47 | `video` entry kind; `/review/[task]/[student]/video` (byte ranges; POST starts a playable copy); `lib/files/video-convert` (sandboxed ffprobe/ffmpeg, per-version budget, queue); Media tab and `VideoPlayer` | supervisor (local) | none |
