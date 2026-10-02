# S13 brief — worker `rosgrader-s13-ops` (Sonnet high, local session; works on newpc over SSH) — portable deploy, stable address, short link, installable app, automatic cleanup

> **Update 2026-10-03 (supervisor):** worker is `rosgrader-s13-portability` (Opus medium), branch **`s13-portability`** (worktree `/Volumes/PortableSSD/Projects/IAS0220_grading-s13`), not `s13-ops`. **No newpc access at all in this session** (it runs overnight without the user): build and test everything locally; write every newpc step (Tailscale short name, Funnel, first export/import) as exact commands in the runbook for the user to approve and run later. Start after S18 is merged (shared `lib/files/**`); the supervisor tells you when. `ROSGRADER_SAFE_*` and mail are configured on newpc now; S18 adds `.view.zip` caches and archive temp dirs under `DATA_DIR/tmp` — retention must cover those.


**Goal (one line):** ROSGrader can move to another machine with one export and one import, keeps the same address,
is easy to reach (short link, installable app), and cleans up its own files so the disk never fills up.

**Starts after v0.9.0 is deployed and the login test is done.** It can run in parallel with S11 and S12 (shared
`db/**` migrations: the later branch renumbers on rebase). Read first: `docs/PROGRESS.md` → `docs/PLAN.md` §3 rows
"Address & app install", "Portability", "Data retention", "Updates & versions", "Safe mode" →
`docs/runbooks/{deploy-newpc,updates,go-live}.md` → `deploy/**` (CLI, units, install.sh, tests) →
`apps/web/src/lib/files/**`, `src/lib/moodle/sync.ts` (file cache), `src/lib/checker-client/**`,
`services/checker/checker/{analyse,sandbox,unpack}.py` (temp dirs), `src/lib/mail/outbox.ts`,
`src/app/(app)/admin/settings/**`.

## Rules
- Local session, branch **`s13-ops`** from `main`, worktree `/Volumes/PortableSSD/Projects/IAS0220_grading-s13`.
  Draft PR `S13: portability, address, retention`. No merge, no push to main. Conventional commits, no AI trailers.
- Allowed paths:
  - `deploy/**`, `docs/runbooks/**`;
  - `apps/web/src/lib/retention/**` (new) and `apps/web/src/lib/files/**`;
  - `apps/web/src/app/(app)/admin/{settings,storage}/**`;
  - `apps/web/public/**` and `apps/web/src/app/manifest.*` (PWA);
  - `apps/web/src/app/layout.tsx` (manifest and theme meta only);
  - `apps/web/src/lib/db/**` (additive);
  - `services/checker/checker/{analyse,sandbox}.py` (temp cleanup only) and their tests;
  - `apps/web/e2e/**`;
  - a new public link page under `link-page/**` (static HTML only).
- **newpc**: the same rules as S7. Never touch other projects or the existing Funnel mappings. Announce each change.
  **Ask the supervisor and wait** before:
  - (a) starting the second `tailscaled` (it needs an auth key the user creates);
  - (b) enabling Funnel on the new node;
  - (c) publishing the link page anywhere (GitHub Pages or afraid.org);
  - (d) deleting any real data on newpc.
  The user does every Tailscale admin-console step and every sudo step themselves.
- No new runtime deps (the PWA uses a hand-written manifest and a minimal service worker that **never caches
  authenticated pages or API responses**, only static assets). TDD. No network in tests. Synthetic data.

## Deliverables
1. **Stable address: its own Tailscale node `rosgrader`.**
   - A user unit `rosgrader-tailscaled.service` runs a second `tailscaled --tun=userspace-networking
     --statedir=%h/Projects/rosgrader/shared/tailscale --socket=…/tailscaled.sock` with hostname `rosgrader`.
   - `rosgrader tailscale up` uses an auth key the user pastes once and that is never stored in the repo. Then
     `serve` and `funnel` on that node: `:443` → `127.0.0.1:7810`.
   - Result: `https://rosgrader.tail7ead09.ts.net`.
   - Write the exact admin-console steps for the user: create the auth key (reusable off, tag `tag:rosgrader` if
     using tags), allow Funnel for that node in the tailnet policy (`nodeAttrs` funnel), and a non-expiring node key.
   - Keep the newpc `:8443` mapping until the user confirms the new address works, then remove only that mapping
     with approval.
   - Set `ROSGRADER_BASE_URL` to the new address; cookies and origin checks follow it. Verify sign-in on the new
     address, rehearsed with the dev login on a local origin.
   - **Fallback** if userspace Funnel doesn't work on this Tailscale version: document why, keep `:8443`, and use
     the short link (item 3) as the stable entry point.
2. **Move to another machine:**
   - `rosgrader export [--out FILE]` stops writes briefly (web stop) and creates one archive:
     - an online DB backup;
     - `shared/data/**` (submissions, media);
     - the env file;
     - the `rosgrader` node's Tailscale state;
     - the release version.
   - The archive is encrypted with a passphrase the user types (`openssl enc -aes-256-cbc -pbkdf2` or `age` if
     present; no new deps beyond what Ubuntu ships). Web restarts afterwards.
   - `rosgrader import FILE` on a fresh machine (after `install.sh --no-update`): restores everything, checks out the
     same version, migrates if needed, starts the services, runs the health checks. It refuses if the target already
     has data, unless `--force` and typing `REPLACE`.
   - The Tailscale node moves with its state, so the address stays the same. Stop the old node first; the runbook
     says so in bold.
   - `docs/runbooks/move-server.md`: prerequisites (Ubuntu 22.04/24.04, Node 20+, Python 3.10+, Chrome,
     bubblewrap, the AppArmor profile, linger), step by step, rollback (start the old machine again), and what
     breaks if the steps are skipped.
   - Make `install.sh` and the units **host-agnostic**: no hard-coded user name, home, Node path or ports outside
     the env file. Detect `node` and `python3` and refuse with a clear message if a version is too old. Test it in a
     clean Ubuntu 22.04/24.04 container **if Docker is available on newpc; it isn't**, so rehearse instead in a
     second throwaway directory tree on newpc with a different `ROSGRADER_HOME`.
   - Rehearsal: export from newpc, import into `~/rosgrader-move-test` on newpc (a different home and ports), and
     both health checks pass. Then clean up.
3. **Short link page** (`link-page/index.html`): a tiny static page with the ROSGrader logo and the maker credit
   that immediately redirects (meta refresh plus a JS fallback plus a visible link) to the app address read from
   one constant. It also includes the PWA install hint. **Do not publish it.** Prepare it, plus the exact steps for
   (i) GitHub Pages in a new public repo `rosgrader-link`, which gives `tayyab-tahir1.github.io/rosgrader-link`,
   and (ii) afraid.org web forwarding. The user picks one and the supervisor gets approval to publish.
4. **Installable app (PWA):**
   - A manifest (name, short_name "ROSGrader", icons 192/512/maskable from the existing logo, `display:
     standalone`, theme colours from the tokens, `start_url /queue`).
   - A minimal service worker: static assets only, network-first, **never caches HTML of authenticated routes or
     any `/api`, `/review`, `/admin` or submission responses**, and is cleared on sign-out.
   - An "Install ROSGrader" hint in Profile and on the login page (only when the browser supports it).
   - Tests: the manifest is valid, the service worker's cache rules (unit), and Lighthouse "installable" if
     available in Playwright.
5. **Automatic cleanup (`lib/retention`)**, using the defaults from PLAN §3 "Data retention", admin-adjustable in
   Admin → Settings → Storage. One daily job at 04:00 (in-process timer, idempotent, audited with counts and bytes
   freed). Never during a running update; it uses the CLI lock state. It does:
   - delete downloaded and unpacked submission files N days after that task and student's grade is **published**
     (or the course is archived). The DB row is kept with `filesPurgedAt`. Opening that student again re-downloads
     from Moodle on demand with the current token (test with the fake Moodle);
   - the checker removes its build and temp dirs right after each analysis, even on crash or timeout (`finally` plus
     a startup sweep of stale temp dirs older than 1 h);
   - analysis reports: keep those referenced by a grade plus the latest per submission version; delete the rest;
   - outbox: delete sent, suppressed and failed rows older than 90 days;
   - backups (CLI): keep 14 daily and the **last 5** pre-update/pre-rollback/failed-update copies. Never delete the
     restore-point record's backup;
   - courses: one year after a course's end date, admins get a reminder notification ("Delete or keep course
     data?"); deletion stays a manual admin action with typed confirmation.
   - **Admin → Storage**: disk use per category (submissions, media, reports, DB, backups) and free disk, the last
     cleanup run with bytes freed, "Run cleanup now", and a warning banner for admins at 80 % disk use.
   - **Safe mode**: cleanup runs the same way (it only deletes local caches), but in safe mode "published" means
     dry-run-published, so test grades never trigger deletion of real students' files. Document this.
   - Tests: each rule with fixed clocks (`TEST_EPOCH`), re-download after purge, never purge unpublished grades'
     files, the backup prune keeps the restore point, a cleanup refused while the update lock is held, and the
     bytes-freed accounting.

## Definition of Done (reply to `rosgrader-grading-hub`, paste in the PR)
- Repo:
  - `npm run test:deploy` and `npm run test:release`;
  - `apps/web`: lint (0 warnings), typecheck, `npm test`, `npm run test:clock`, build, test:e2e;
  - checker pytest.
- newpc:
  - the export/import rehearsal output;
  - `rosgrader status` showing the cleanup timer;
  - the Storage page screenshot;
  - and, if (a) and (b) are approved and done: `tailscale --socket … status` for the `rosgrader` node and
    `curl -sI https://rosgrader.tail7ead09.ts.net/login`.
