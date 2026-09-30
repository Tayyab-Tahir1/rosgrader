# ROSGrader

Grading hub for **IAS0220 Robot Guidance and Software** (TalTech). It pulls submissions from Moodle, runs
automatic checks on students' ROS 2 / MuJoCo packages, pre-fills the task's grading rubric (Google Form), and
records who graded what. Graders review, adjust and save; admins allocate work, invite graders and publish to
Moodle.

- Plan & decisions: [`docs/PLAN.md`](docs/PLAN.md) · progress: [`docs/PROGRESS.md`](docs/PROGRESS.md)
- Web app: `apps/web` (Next.js 16) · analysis service: `services/checker` (Python 3.12) · login relay:
  `services/relay`
- Repository contains **synthetic fixtures only** — no real student data.

Designed & built by **Tayyab Tahir** · e.tayyab1024@gmail.com · [github.com/Tayyab-Tahir1](https://github.com/Tayyab-Tahir1)
