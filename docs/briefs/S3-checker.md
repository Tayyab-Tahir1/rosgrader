# S3 brief — worker `rosgrader-s3-checker` (Opus, core) — submission analysis service

**Goal (one line):** build the Python service that takes one student's ROS 2 submission for a task, safely
unpacks it, runs task-specific automatic checks (files, naming, package, Python node AST, MuJoCo XML geometry),
an optional sandboxed `colcon build`, and similarity against peers, and returns a report that pre-answers the
task's Google-Form rubric rows with evidence, confidence, and a human-readable summary.

Read first, in order: `docs/PROGRESS.md` (S0 entry) → `docs/PLAN.md` §1, §3 (rows "Checks", "Autonomy trigger",
"AI"), §5 (`services/checker`, `tasks/`, `fixtures/`), §6 "Rubric mapping", §11 → the rubric sources
`fixtures/forms/task-1.json`, `task-2.json`, `task-3.1.json`, `task-3.2.json` (Google Forms
`FB_PUBLIC_LOAD_DATA_`: `data[1][1]` is the item list; item = `[id, title, description, type, parts, ...]`;
type 7 = grid where each part has `part[1]` = options `[[text],…]` and `part[3]` = `[row text]`; type 2/3 =
choice/dropdown; 0/1 short/paragraph text; 6/8 section text; 11 image).

## Rules
- Claude **cloud session** on branch **`s3-checker`** from `main`; push and open a **draft PR** titled
  `S3: checker service`. **Do not merge / push to main.** Small conventional commits, no AI trailers.
- Allowed paths: `services/checker/**`, `tasks/**`, `fixtures/submissions/**`, `fixtures/peers/**`.
  **Do not touch** `apps/**`, `docs/**`, `fixtures/forms/**`, `.claude/**` (S1 works in `apps/web` in parallel).
- Python **3.12** (production box: Ubuntu 24.04, `python3` 3.12.3, ROS 2 **Jazzy** at `/opt/ros/jazzy`, `bwrap`
  available, **no Docker, no GPU**). Create `services/checker/.venv` for yourself (git-ignored). Runtime deps kept
  minimal and listed in `services/checker/requirements.txt`: `fastapi`, `uvicorn`, `pyyaml`, `defusedxml`,
  `pydantic` (v2). Dev: `pytest`, `httpx` in `requirements-dev.txt`. No other deps without a strong reason stated
  in the PR. Use stdlib `ast`, `zipfile`, `tarfile`, `hashlib`, `subprocess`.
- Student code is **untrusted**: never `import`/`exec` it outside the sandbox; parse with `ast` only. Parse XML
  with `defusedxml`.
- **No real student data.** All fixtures are synthetic packages you generate. No network in tests.
- TDD: tests first for every check. Modules < 800 lines, functions < 50 lines, type hints, no `print` debugging,
  no TODO stubs.
- Forked subagents (if any): narrow scope, report only to you, you re-verify; never edit `docs/`.

## Deliverables

### 1. Report contract — `services/checker/report.schema.json` (+ pydantic models in `models.py`)
The web app (S2/S4) consumes this; keep it stable and documented in `services/checker/README.md`.
```jsonc
{
  "checker_version": "0.1.0",
  "task_id": "task-2",
  "submission": { "sha256": "...", "archive_name": "...", "files_count": 12, "total_bytes": 34567,
                  "package_name": "ias0220_912345", "detected_student_code": "912345", "tree": ["ias0220_912345/package.xml", "..."] },
  "checks": [ { "id": "task2.walker.topic_velocity", "title": "Publishes to /velocity",
                "status": "pass|fail|warn|skip|error", "summary": "one human sentence",
                "evidence": [ { "path": "ias0220_912345/ias0220_912345/random_walker.py", "line": 14,
                                "excerpt": "self.create_publisher(Vector3, '/velocity', 10)" } ],
                "details": {} } ],
  "rubric": [ { "item_title": "Criterion 2. The script  \"random_walker.py\"",
                "row": "Publishes to the topic \"/velocity\"",
                "row_key": "Criterion 2. The script  \"random_walker.py\" [Publishes to the topic \"/velocity\"]",
                "answer": "Yes",            // MUST be one of that item's option strings exactly, or null
                "confidence": 0.95,         // 0..1
                "basis": "auto|needs_human",
                "check_ids": ["task2.walker.topic_velocity"],
                "explanation": "Found create_publisher(Vector3, '/velocity', 10) in random_walker.py:14" } ],
  "build": { "status": "ok|failed|timeout|skipped|error", "reason": "", "duration_s": 0.0, "log_tail": "" },
  "similarity": [ { "peer_id": "peer-07", "score": 0.83, "shared_files": ["random_walker.py"] } ],
  "summary_markdown": "## Task 2 — auto-analysis\n- 11/14 rubric rows answered automatically …",
  "durations": { "unpack_s": 0.1, "static_s": 0.2, "build_s": 0.0, "similarity_s": 0.1 }
}
```
`row_key` = `"<item title> [<row text>]"` exactly as Google Sheets names response columns (keep the title's
original whitespace). Non-grid choice items: `row` = null and `row_key` = item title.

### 2. Safe unpack — `services/checker/unpack.py`
Accept `.zip`, `.tar`, `.tar.gz`/`.tgz`, or an already-extracted directory; also nested single archives (a zip
inside a zip, once). Reject/flag: absolute paths, `..` traversal, symlinks/hardlinks, device files; limits:
≤ 5 000 files, ≤ 200 MB uncompressed, ≤ 50 MB per file, compression-ratio bomb guard. Ignore `__MACOSX/`,
`.DS_Store`, `build/`, `install/`, `log/` (but report their presence — "There are only desired files" rows).
Locate the package root(s) (dir containing `package.xml`); detect `package_name`, student code from
`ias0220_(\d{6})` (tolerate `ias02220_`, `ias_0220_` variants the rubric mentions → `warn`).

### 3. Check engine + task specs — `services/checker/checks/`, `tasks/<task-id>.yaml`
A YAML spec per task maps **every rubric row** of that task's form (take the exact texts from
`fixtures/forms/<task>.json`) to check ids + params + an answer rule (which option string to choose on pass /
fail / warn, and the confidence). Rows that are subjective or need runtime observation are mapped to
`needs_human` with helpful evidence where possible (e.g. show the timer period for "published at 2 Hz" as `auto`
because it's static, but "Messages … are displayed on the terminal" → look for `get_logger().info`/`print` calls
→ `auto` with medium confidence). A startup test asserts **every grid row / choice item of every form fixture is
covered** by its spec (so new forms fail loudly until mapped). Specs for **task-1, task-2, task-3.1, task-3.2**:
- Generic checks (`files.py`, `package.py`): required files/dirs with case/extension tolerance (e.g. screenshot
  `robot_mujoco_view_task3.png` also accepts `robot_mujoco_task3.*`, jpg/jpeg), "only desired files", package.xml
  parse (name, deps), setup.py/setup.cfg entry points, screenshots listed with image size/format (via header
  bytes, no PIL needed) so the UI can show them.
- `rosnodes.py` (AST, rclpy): node name in `super().__init__('walker')`/`Node('walker')`; publishers/
  subscriptions: topic string + msg type (resolve imports: `from geometry_msgs.msg import Vector3`), timer period
  → frequency (0.5 → 2 Hz; handle `1/2`, `1.0/2.0`, named constants in the same module); random choice from
  {-1,0,1} (`random.choice([-1,0,1])`, `randint(-1,1)`); `/name_and_time` string format with a comma and
  `time.time()`/`get_clock().now()`; `split(',')` usage; `Pose` message usage; displacement = velocity × dt
  pattern (medium confidence); Marker publisher on `/walker_path` (bonus). Everything reported with file:line.
- `mujoco.py` (MuJoCo MJCF XML): bodies (links) and joints with names/types/axes, parent-child tree, geoms with
  type/size/pos; compute wheel spacing (distance between left/right wheel body positions along base y) and wheel
  diameter (cylinder geom radius ×2), tolerance ±2 %; head size range 20–40 mm; visual geom present per link;
  hinge `caster_yaw`/`caster_roll` unlimited, `my_robot` free joint; passive wheel parented to holder; names
  `base_body, left_wheel, right_wheel, caster_swivel, caster_wheel, head(alt names allowed)`; joints
  `base_to_left_wheel, base_to_right_wheel`. Task 3.2: every body has `<inertial>` (mass + diaginertia/
  fullinertia) and a collision geom (contype/conaffinity ≠ 0 or `group` convention — document your rule); compute
  expected box/cylinder/sphere inertia from geom size+mass and report per-link deviation → suggest the
  "All correct / 1 mistake / 2-3 mistakes / 4-6 mistakes" option with **low confidence** (basis `needs_human`
  when uncertain).
- Task 1: screenshot present + image metadata → the "Shows terminal with package being built" row is
  `needs_human` (AI/grader decides) but evidence lists the image(s).

### 4. Sandbox build — `services/checker/sandbox.py`
`colcon build` of the unpacked package inside **bubblewrap**: read-only binds of `/usr`, `/lib*`, `/bin`, `/etc`
subset, `/opt/ros/jazzy`; writable tmpfs workspace copy; `--unshare-all` (no network) `--die-with-parent`,
`--new-session`; resource limits via `prlimit`/`resource` (CPU seconds, address space, nproc); wall timeout
(default 120 s); env sources `/opt/ros/jazzy/setup.bash`. Capture last ~200 lines of log. If `bwrap` or
`/opt/ros/jazzy` is absent (cloud), or bwrap fails due to user-namespace restrictions, return
`status: "skipped"` with a clear `reason` — never crash. Build outcome feeds rubric rows only where a spec says
so. Unit-test the command construction and the skip/timeout/fail parsing with a fake runner; an integration test
marked `@pytest.mark.ros` runs only when `/opt/ros/jazzy` exists.

### 5. Similarity — `services/checker/similarity.py`
Normalise Python/XML/launch sources (strip comments/whitespace, rename identifiers for .py via `ast`/tokenize),
k-gram winnowing fingerprints, Jaccard/containment per file and overall vs a list of peer submission dirs;
return top-5 peers with score ≥ 0.5 and shared files. Deterministic. Exclude template/boilerplate (e.g. a
`fixtures/peers/_template` baseline or files identical across > 60 % of peers).

### 6. Service — `services/checker/app.py` (FastAPI, bind 127.0.0.1)
- `GET /health` → version, bwrap/ros availability.
- `GET /tasks` → task ids with spec coverage.
- `POST /analyse` `{ task_id, submission_path, peer_paths: [..], build: true|false }` → report (schema above).
  Paths must resolve inside a configured root (`CHECKER_DATA_ROOT` env) — reject anything outside.
- `python -m checker` / `uvicorn` entry documented; CLI `python -m checker.cli analyse --task task-2 <path>`
  printing `summary_markdown` (useful for the supervisor to reproduce).

### 7. Synthetic fixtures — `fixtures/submissions/`, `fixtures/peers/`
A generator script `fixtures/submissions/build_fixtures.py` (committed; generated archives also committed, small)
producing for each task a **good** submission and **broken** variants, e.g. task-2: `good`, `wrong-topic`,
`wrong-rate`, `missing-position-calculator`, `extra-build-dir`, `bad-package-name`, `bonus`; task-3.1: `good`,
`wrong-spacing`, `wrong-joint-names`, `missing-visuals`, `missing-screenshot`; task-3.2: `good`,
`missing-inertia`, `wrong-mass`; task-1: `good`, `no-screenshot`; plus a hostile set: zip-slip, symlink,
bomb-like ratio, nested zip. Codes are synthetic (`ias0220_9xxxxx`). `fixtures/peers/` holds ~6 peer variants for
task-2 including one near-copy of `good`.

## Tests first (pytest, `services/checker/tests/`)
Per check module on the fixtures; spec coverage of every form row; each fixture's expected rubric answers
(golden files `tests/golden/<task>-<variant>.json`, reviewed by you — not just snapshots of whatever the code
produced); hostile archives rejected with reasons; path-root enforcement in the API; sandbox skip behaviour;
similarity ranks the near-copy first; report validates against `report.schema.json`.

## Definition of Done (paste outputs in the PR description)
```
cd services/checker && python3 -m venv .venv && . .venv/bin/activate && pip install -r requirements.txt -r requirements-dev.txt
python -m py_compile $(git ls-files '*.py')
python -m pytest -q
python -m checker.cli analyse --task task-2 ../../fixtures/submissions/task-2/wrong-topic.zip
python -m checker.cli analyse --task task-3.1 ../../fixtures/submissions/task-3.1/good.zip
```
Headline to report: per task, how many rubric rows are `auto` vs `needs_human`, and for every broken variant
whether the right row flipped.

## Reply
Cloud sessions cannot message the supervisor: put the report in the **draft PR description** (DoD outputs,
coverage table auto/needs_human per task, deviations and why, skipped items and why, open questions).
