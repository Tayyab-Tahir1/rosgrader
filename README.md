# ROSGrader

Grading hub for **IAS0220 Robot Guidance and Software** (TalTech). It pulls submissions from Moodle, runs
automatic checks on students' ROS 2 / MuJoCo packages, pre-fills the task's grading rubric (Google Form), and
records who graded what. Graders review, adjust and save; admins allocate work, invite graders and publish to
Moodle.

- Plan & decisions: [`docs/PLAN.md`](docs/PLAN.md) · progress: [`docs/PROGRESS.md`](docs/PROGRESS.md)
- Web app: `apps/web` (Next.js 16) · analysis service: `services/checker` (Python 3.12) · login relay:
  `services/relay`
- Repository contains **synthetic fixtures only** — no real student data.

## Web app quickstart (`apps/web`)
Requires Node ≥ 20.9 (production runs 20.20).
```bash
cd apps/web
npm ci
cp .env.example .env.local   # set ROSGRADER_SECRET_KEY, ROSGRADER_BOOTSTRAP_ADMIN_EMAIL; ROSGRADER_DEV_LOGIN=1 for the dev stub
npm run dev                  # http://localhost:3000 — the clickable mockup lives at /mockup
npm run lint && npm run typecheck && npm test && npm run build
npm run test:e2e             # Playwright; starts its own dev server on :3200 with a throwaway database
SCREENSHOTS=1 npx playwright test e2e/screenshots.spec.ts   # refresh docs/mockups/*.png
```
The database (`$DATA_DIR/rosgrader.sqlite`) is created and migrated on first request; `npm run db:generate`
creates a new migration after editing `src/lib/db/schema.ts`.

## Deploy and releases
Runs on newpc as systemd user services behind Tailscale Funnel, in safe mode. Install, updates, rollback, Google
service account and the go-live checklist: [`docs/runbooks/deploy-newpc.md`](docs/runbooks/deploy-newpc.md),
[`updates.md`](docs/runbooks/updates.md), [`google-service-account.md`](docs/runbooks/google-service-account.md),
[`go-live.md`](docs/runbooks/go-live.md). Make a release: `npm run release -- minor` (then push the printed command).
Move to another machine: `rosgrader --server-transfer` there, `rosgrader --server-host` here
([`move-server.md`](docs/runbooks/move-server.md)). Deploy tests: `npm run test:deploy` · `npm run test:release`.

Designed & built by **Tayyab Tahir** · e.tayyab1024@gmail.com · [github.com/Tayyab-Tahir1](https://github.com/Tayyab-Tahir1)
