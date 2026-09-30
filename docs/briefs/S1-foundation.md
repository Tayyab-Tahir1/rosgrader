# S1 brief — worker `rosgrader-s1-foundation` (Opus, core) — foundation, access control, design system, clickable mockup

**Goal (one line):** scaffold the ROSGrader web app (Next.js 16) with its full database schema, TalTech-identity
login gate + invite-only access control (behind a dev login stub), the design system, and a clickable mockup of
the key screens that the user will approve before the real UI is built.

Read first, in order: `docs/PROGRESS.md` (S0 entry) → `docs/PLAN.md` §1, §3 (all decisions), §4, §5, §6 →
`fixtures/forms/task-2.json` (only to see realistic rubric row texts for mock data).

## Rules
- You run as a **Claude cloud session** on branch **`s1-foundation`** (create it from `main`). Push your branch and
  open a **draft PR** titled `S1: foundation, access control, design system, mockup`. **Do not merge. Do not push
  to `main`.** Commit in small logical commits (`feat:`, `test:`, `chore:` …, imperative, ≤72 chars). No AI
  attribution trailers.
- Allowed paths: `apps/web/**`, `design-system/**`, `docs/mockups/**`, root `.gitignore`, root `README.md`,
  `.github/workflows/**` (optional CI). **Do not touch** `docs/PLAN.md`, `docs/PROGRESS.md`, `docs/briefs/**`,
  `services/**`, `tasks/**`, `fixtures/**` (another worker owns `services/checker`, `tasks`, `fixtures/submissions`).
- Installing npm packages into `apps/web` is allowed (it is a new project). No global installs beyond what the
  toolchain needs. **Runtime target is Node 20.20** (the production box): set `"engines": {"node": ">=20.9"}` and
  use no Node-22-only APIs.
- **No real personal data anywhere.** Mock students/graders must be obviously synthetic (e.g. "Student 01",
  codes starting with 9xxxxx, graders "Grader Alpha"). The only real person in the app is the maker credit below.
- **Next.js 16 has breaking changes vs. older versions** (e.g. `middleware.ts` became `proxy.ts`, async request
  APIs, caching changes). Before writing routing/auth/caching code read the relevant guides in
  `apps/web/node_modules/next/dist/docs/`. Do not rely on memory of Next 13–15.
- TDD for all logic in `src/lib/**`: write the test, see it fail, implement. No network in tests. Files < 800
  lines, functions < 50 lines, no `console.log` debugging, no TODO stubs, no commented-out code.
- If you fork subagents: give each a narrow scope (files + task); they report only to you; you re-verify their
  work. They must never edit `docs/PLAN.md` / `docs/PROGRESS.md`.

## Deliverables

### 1. Scaffold — `apps/web/`
Next.js 16 (App Router, `src/` dir, TypeScript strict), React 19, Tailwind 4, ESLint, shadcn/ui (init + only the
components you use), `lucide-react` icons (no emoji as icons), Drizzle ORM + `better-sqlite3` + `drizzle-kit`,
Vitest (+ Testing Library for components), Playwright for e2e (Chromium). Scripts in `apps/web/package.json`:
`dev`, `build`, `start`, `lint`, `test` (vitest run), `test:e2e` (playwright; must build/start the app itself or
use `webServer` config), `db:generate`, `db:migrate`. Config via env (document every var in
`apps/web/.env.example`, never commit real `.env*`):
- `DATA_DIR` (SQLite file + later file cache; default `./.data` in dev), `ROSGRADER_SECRET_KEY` (base64 32 bytes),
  `ROSGRADER_BOOTSTRAP_ADMIN_EMAIL`, `ROSGRADER_DEV_LOGIN` (`1` enables the dev stub; must be impossible when
  `NODE_ENV=production`), `ROSGRADER_BASE_URL` (for invite links).
Root `.gitignore` already covers `.data/`, `.env*`, `node_modules`, `.venv` — extend if needed.

### 2. Database — `apps/web/src/lib/db/`
Drizzle schema + generated migrations for all entities in PLAN §6: `users` (role `admin|grader`, active,
invitedBy, moodleUserId, username, email unique, fullName, graderCode, encMoodleToken, createdAt, lastLoginAt),
`ai_keys` (userId, provider, encKey, label, createdAt), `sessions` (id = random 32B base64url stored **hashed**,
userId, expiresAt, createdAt, userAgent), `invites` (tokenHash unique, role, boundEmail nullable, createdBy,
createdAt, expiresAt, usedBy, usedAt, revokedAt), `students`, `tasks`, `submissions`, `allocations`,
`grades`, `analysis_runs`, `audit_log` (actorId nullable, action, target, meta JSON, at). Fields per PLAN §6;
add sensible indexes/uniques (e.g. one allocation per task+student, one current grade per task+student).
`db.ts` opens the DB at `${DATA_DIR}/rosgrader.sqlite` with WAL mode and runs migrations on boot.

### 3. Crypto — `src/lib/crypto.ts`
AES-256-GCM `encrypt(plaintext) → "v1.<iv>.<tag>.<ct>"` / `decrypt`, key from `ROSGRADER_SECRET_KEY`;
`randomToken(bytes=32)` base64url; `sha256(token)`. Tests: round-trip, tamper detection, wrong key fails.

### 4. Identity + access control — `src/lib/auth/`
- `types.ts`: `VerifiedIdentity { moodleUserId: number; username: string; email: string; fullName: string;
  moodleToken?: string }` and `IdentityProvider` interface. The real Uni-ID relay provider is built in S6; you
  build `DevIdentityProvider` (dev only: pick a synthetic identity from a list / type an email) — it must throw if
  `NODE_ENV=production` or `ROSGRADER_DEV_LOGIN!=1`.
- `gate.ts` — `admitIdentity(identity, inviteToken?)` implementing PLAN §3 "Admins & access" exactly:
  1. identity email equals `ROSGRADER_BOOTSTRAP_ADMIN_EMAIL` and no admin exists yet → create/activate as admin;
  2. active user with that email → admit (update profile fields, lastLoginAt, store encrypted moodleToken);
  3. else a valid invite token (not expired/used/revoked; `boundEmail` null or equal, case-insensitive) → create
     user with the invite's role, mark invite used **in one transaction** (single use under concurrency);
  4. else **refuse** with reason `not_invited` (or `invite_expired|invite_used|invite_revoked|email_mismatch`),
     write only an audit entry (no user row). Deactivated users are refused (`deactivated`).
- `invites.ts` — `createInvite({role, boundEmail?, expiresInDays=7}, actor)` returns the **plain link once**
  (`${ROSGRADER_BASE_URL}/invite/<token>`), stores only the hash; `listInvites` (status: pending/used/expired/
  revoked); `revokeInvite`. Admin-only.
- `users.ts` — `changeRole`, `setActive`; **the last active admin can never be demoted or deactivated**.
- `session.ts` — create/lookup/destroy sessions; cookie `rg_session` httpOnly, `Secure` in production,
  SameSite=Lax, 12 h sliding expiry; `requireUser()`, `requireAdmin()` helpers for server components/actions/route
  handlers; CSRF: server actions are fine; any JSON route handlers that mutate must check `Origin`.
- Every mutation writes `audit_log`.
- Routes: `/login` (dev stub UI now; the real relay UI — email/password → "Approve on your phone / enter number
  NN" states — comes in S6, but lay out the page so those states can drop in), `/invite/[token]` (shows role + who
  invited, then goes to login carrying the token), `/logout`, `/not-invited` (friendly refusal page).
- Tests (Vitest, in-memory or temp-file SQLite): bootstrap admin; uninvited refused & no user row created; invite
  happy path; expired; revoked; used twice (second refused); bound-email mismatch; case-insensitive email;
  deactivated refused; last-admin protection; grader cannot call admin functions; session expiry.

### 5. Design system — use the skills
The skills are vendored in the repo at `.claude/skills/` (`ui-ux-pro-max`, `design`, `design-system`,
`ui-styling`, `brand`, `frontend-design`); invoke them with the Skill tool. The search script is
`python3 .claude/skills/ui-ux-pro-max/scripts/search.py` (stdlib only). Do not edit `.claude/`.
1. Run the **`/ui-ux-pro-max`** skill: `--design-system --persist -p "ROSGrader" --output-dir <repo root>` with a
   query like "internal university grading console for robotics TAs, data-dense tables, code review workspace",
   dials `--density 8 --motion 3 --variance 4` → `design-system/rosgrader/MASTER.md`. Treat its output as input,
   not gospel.
2. Run **`/design`** → its `design-system` sub-skill (three-layer tokens: primitive → semantic → component, as CSS
   variables in `apps/web/src/app/globals.css` + Tailwind 4 `@theme`) and `ui-styling` sub-skill (shadcn/ui +
   Tailwind setup). **Do not run the logo/icon/CIP generators** (they need a Gemini key; not available). Hand-author
   a simple SVG logo mark for "ROSGrader" (e.g. a stylised wheel/odometry arc + check mark) in
   `apps/web/src/components/brand/Logo.tsx`.
3. Also apply the **`frontend-design`** skill's quality bar. Direction (decided): **precision engineering console**
   — Swiss/International, grid-aligned, dense but calm; light theme first with a real dark theme (both
   intentional); neutral graphite/paper surfaces + one confident accent; semantic status tokens used everywhere:
   `pass`, `fail`, `warn`, `needs-human`, `late`, `extension`, `submitted`, `missing`, `graded`, `in-progress`.
   Typography with character: a sans + mono pairing (e.g. IBM Plex Sans + IBM Plex Mono, or the MASTER.md pick),
   tabular numerals in tables, via `next/font`. Visible focus rings, WCAG AA contrast, `prefers-reduced-motion`,
   no emoji icons, keyboard navigation (j/k to move in queues is a plus).
4. `<MakerCredit/>` component — "Designed & built by **Tayyab Tahir**" · envelope icon `mailto:e.tayyab1024@gmail.com`
   · GitHub mark icon (inline SVG of the GitHub logo) linking `https://github.com/Tayyab-Tahir1` (`target=_blank`,
   `rel="noopener noreferrer"`, accessible labels). Shown in the app footer, on `/login`, and on an `/about` page.

### 6. App shell + clickable mockup
App shell: top bar (logo, course switcher placeholder "IAS0220 · 2026 Autumn", task switcher, user menu with role
badge), left nav that differs by role (Grader: My queue, Profile · Admin: Overview, Tasks, Allocation, Graders,
Students, Users & invites, Import/Export, Audit log), footer with `<MakerCredit/>`.
Build **mockup routes under `/mockup/*`** with static synthetic data (a `src/mock/` module) — clickable between
each other, role toggle (admin/grader) in the corner:
1. `/mockup/queue` — grader queue for a task: table with student, code, submitted at, late/extension chips,
   auto-check badge (e.g. "11/14 auto ✓, 3 need you"), "graded before (Task 2)" marker, status, keyboard nav.
2. `/mockup/review` — review workspace: left file tree of a ROS package; centre tabs (code viewer with syntax
   highlight + line numbers, screenshot viewer, build log); right panel = auto-check report (per check: status,
   one-line explanation, evidence links that jump to file:line) above the rubric form rendered from
   `fixtures/forms/task-2.json` shape (grid rows with the form's own options, pre-selected answers showing a
   confidence dot and "auto"/"needs you" tag), comments fields, "Download original", "Save grade". Include the
   **rotation confirmation dialog** ("You graded this student in Task 2 — grade again?").
3. `/mockup/overview` — admin students × tasks matrix (status cells, points, grader initials, late markers),
   filters, per-task progress bars, grader workload strip.
4. `/mockup/users` — Users & invites: users table (role, active, last login), "Invite" flow where the admin
   **chooses the role first**, optional bound email, expiry, then sees the one-time link with copy button;
   pending/used/expired/revoked invites list with revoke.
5. `/mockup/login` — login page (TalTech Uni-ID email + password, then MFA number-match state "Enter **47** in
   Authenticator" and push-wait state), with MakerCredit.
Then capture screenshots with Playwright at 1440 and 1024 width, light **and** dark, into
`docs/mockups/*.png` (commit them — the user reviews these in the PR).

### 7. E2E (Playwright, hermetic)
- dev-login as bootstrap admin → sees admin nav; create grader invite → open link in fresh context → dev-login
  with a different synthetic email → lands as grader with grader nav; uninvited email → `/not-invited`.
- mockup pages render without console errors.

## Definition of Done (run from `apps/web`, paste outputs in the PR description)
```
npm run lint
npx tsc --noEmit
npm test
npm run build
npm run test:e2e
```
Plus: `git diff --stat main...s1-foundation` limited to allowed paths; `grep -rn "console.log\|TODO" src` → none.

## Reply
Cloud sessions cannot message the supervisor. Put the report in the **draft PR description**: DoD outputs (test
counts), list of screenshots, env vars added, any deviation from this brief and why, anything skipped and why,
and open questions for the supervisor.
