# ROSGrader checker service

Python 3.12 service that analyses one student's ROS 2 submission for a task and pre-answers that task's
Google-Form rubric. It unpacks the archive safely, runs static checks (files, naming, package, rclpy AST,
MuJoCo MJCF geometry), optionally runs `colcon build` in a bubblewrap sandbox, compares the code against
peer submissions, and returns a JSON **report**. Student code is never imported or executed outside the sandbox.
Python is parsed with `ast` and XML with `defusedxml`.

## Run

```bash
cd services/checker
python3 -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt -r requirements-dev.txt

python -m pytest -q                                   # tests (ROS integration test auto-skips without Jazzy)
python -m checker.cli analyse --task task-2 ../../fixtures/submissions/task-2/wrong-topic.zip
python -m checker.cli analyse --task task-2 <path> --peer <peer.zip> --build --json

CHECKER_DATA_ROOT=/srv/rosgrader/data python -m checker   # API on 127.0.0.1:7790 (CHECKER_PORT)
# or: CHECKER_DATA_ROOT=... uvicorn checker.app:app --host 127.0.0.1 --port 7790
```

| Env var | Meaning |
|---|---|
| `CHECKER_DATA_ROOT` | **Required for the API.** Every submission / peer path must resolve (symlinks included) inside it. |
| `CHECKER_PORT` | Port for `python -m checker` (default 7790). Always binds 127.0.0.1. |
| `CHECKER_TASKS_DIR` | Task specs (default `<repo>/tasks`). |
| `CHECKER_FORMS_DIR` | Form fixtures used by `/tasks` coverage (default `<repo>/fixtures/forms`). |

## API

| Method | Path | Body / result |
|---|---|---|
| GET | `/health` | `{status, version, bwrap, ros, build_available, build_reason}` |
| GET | `/tasks` | `[{task_id, title, rubric_rows, rows_with_checks, form_answerable_items, checks}]` |
| POST | `/analyse` | `{task_id, submission_path, peer_paths: [..], build: bool}` → **Report**. 400 path outside root, 404 missing path / unknown task. |

Peers whose file/dir name starts with `_` (e.g. `_template.zip`) are treated as the **template baseline**: their
fingerprints are excluded from similarity instead of being compared.

## Report contract (`report.schema.json`)

Generated from the pydantic models in `checker/models.py` (`python -m checker.schema` rewrites it; a test fails
if it is stale). Keep it stable: the web app consumes it.

```jsonc
{
  "checker_version": "0.1.0",
  "task_id": "task-2",
  "submission": { "sha256": "…", "archive_name": "good.zip", "files_count": 9, "total_bytes": 4500,
                  "package_name": "ias0220_912345", "detected_student_code": "912345",
                  "tree": ["ias0220_912345/package.xml", "…"],
                  "flags": ["ignored: build/", "nested archive unpacked: x.zip"] },
  "checks": [ { "id": "task2.walker.topic_velocity", "title": "Publishes to /velocity",
                "status": "pass|fail|warn|skip|error", "summary": "one sentence",
                "evidence": [ { "path": "…/random_walker.py", "line": 18,
                                "excerpt": "self.velocity_publisher = self.create_publisher(Vector3, '/velocity', 10)" } ],
                "details": { } } ],
  "rubric": [ { "item_title": "Criterion 2. The script  \"random_walker.py\"",
                "row": "Publishes to the topic \"/velocity\"",
                "row_key": "Criterion 2. The script  \"random_walker.py\" [Publishes to the topic \"/velocity\"]",
                "answer": "Yes", "confidence": 0.95, "basis": "auto|needs_human",
                "check_ids": ["task2.walker.topic_velocity"], "explanation": "…" } ],
  "build": { "status": "ok|failed|timeout|skipped|error", "reason": "", "duration_s": 0.0, "log_tail": "" },
  "similarity": [ { "peer_id": "peer-01", "score": 0.8, "shared_files": ["random_walker.py"] } ],
  "summary_markdown": "## Task 2 — auto-analysis\n…",
  "durations": { "unpack_s": 0.0, "static_s": 0.0, "build_s": 0.0, "similarity_s": 0.0 }
}
```

- `row_key` = `"<item title> [<row text>]"` exactly as Google Sheets names response columns (original
  whitespace kept, including trailing spaces/newlines in titles). Non-grid choice items: `row = null`,
  `row_key = item title`.
- `answer` is always one of the item's option strings, or `null`. `basis: "needs_human"` means the grader must
  decide; a non-null answer there is only a suggestion. `null` answers always have `confidence: 0`.
- `submission.flags` is an addition to the brief's contract: unpack observations (ignored `build/`,
  `install/`, `log/`, `__MACOSX/`, `.DS_Store`; nested archive; rejection reason).
- `checks[].details.optional = true` marks bonus checks (their failures are not listed as problems).
- A rejected (hostile/corrupt) archive still returns a full report: one `submission.unpack` check with
  `status: "error"` and every rubric row `needs_human` / `null`.

## Task specs (`tasks/<task-id>.yaml`)

One spec per task maps **every answerable item of the form** (`fixtures/forms/<task>.json`: grid rows, choice and
dropdown items) to checks and an answer rule. `tests/test_spec_coverage.py` fails if a form item or row is not
covered, if texts/options drift, or if an answer is not an option string — so a new form fails loudly until
mapped.

```yaml
checks:
  - id: task2.walker.rate_velocity          # unique; referenced by rows
    kind: ros.publish_rate                  # a registered check function (see below)
    title: /velocity at 2 Hz
    params: {file: random_walker.py, node: walker, topic: /velocity, hz: 2}
    optional: false                         # bonus checks: true
items:
  - item: 'Criterion 2. The script  "random_walker.py"'   # verbatim form title
    kind: grid                              # grid | choice | ignore (ignore needs `reason`)
    options: ['Yes', 'No']                  # verbatim form options
    rows:
      - row: Messages on "/velocity" are published at a frequency of 2 Hz
        checks: [task2.walker.rate_velocity]
        on:                                 # rule keyed by the WORST status of the row's checks
          pass: {answer: 'Yes', confidence: 0.9}
          warn: {answer: 'Yes', confidence: 0.5, basis: needs_human}
          fail: {answer: 'No', confidence: 0.85}
      - row: All links have a visual property
        bands:                              # or: map a numeric detail of one check to an option
          check: task31.mj.visuals
          field: missing_count
          bands: [{max: 0, answer: 'Yes', confidence: 0.85}, {max: 2, answer: 'Yes but with error …', confidence: 0.7}, …]
```

A status with no rule (e.g. `skip`, `error`) yields `answer: null, basis: needs_human`. The pseudo check id
`build` maps the sandbox result (`ok→pass, failed/timeout→fail, skipped→skip`) for rows that want it (no current
form row does).

### Check kinds

| Module | Kinds |
|---|---|
| `checks/files.py` | `files.find` (names/alternatives/globs, case/separator/extension tolerance, dir rules), `files.nodes_location`, `files.only_desired`, `files.images` (format + size from header bytes) |
| `checks/package.py` | `package.name` (`ias0220_<6 digits>`; `ias02220_`, `ias_0220_`, case variants → warn), `package.manifest`, `package.entry_points` (setup.py AST / setup.cfg) |
| `checks/rosnodes.py` | `ros.node_name`, `ros.endpoint` (publisher/subscription, topic, msg type via import resolution), `ros.publish_rate` (timer period → Hz, constants and `1/2` resolved), `ros.logs_for_topic`, `ros.random_values`, `ros.name_and_time_format`, `ros.split_and_display`, `ros.displacement`, `ros.position_update`, `ros.uses_msg` |
| `checks/mujoco.py`, `mujoco_joints.py` | `mujoco.body_named`, `joint_named`, `wheel_spacing`, `wheel_diameter`, `caster_clearance`, `head_size`, `visuals`, `collision_defined`, `inertial_defined`, `mass_correct`, `inertia_correct`, `wheel_joints`, `wheel_axis_base_y`, `caster_joints`, `parent_is`, `children_of`, `support_height`, `footprint_level`, `wheel_markers`, `xml_stats` |

Node scripts are located by exact name, then a tolerant name (`Random-Walker.py`), then by the node name they
create. Relative topic names (`'velocity'`) count as `/velocity` (they resolve there in the root namespace).

### MuJoCo conventions

- The analysed MJCF is the `<mujoco>` XML with the most bodies (`package.xml` excluded). `<default>` classes,
  `childclass`, `<compiler angle/eulerseq>`, `quat`/`euler`/`axisangle`/`zaxis`/`xyaxes` and `fromto` are
  supported; `<include>` and `<frame>` are reported as warnings, meshes cannot be measured. Duplicate body names are renamed
  (`<duplicate name N>`) with a warning, nesting deeper than 64 bodies is cut, and non-numeric / non-finite
  attribute values count as missing.
- Link names accept `name|alternative|*glob*` (e.g. `head|*head*`).
- **Visual geom**: group 0–2 (rendered by default). **Collision geom**: `contype | conaffinity != 0` after
  defaults (MuJoCo's default is 1/1, so a geom collides unless both are set to 0).
- Geoms with a size below 0.1 mm (the rubric's alignment helper boxes) are ignored for measurements.
- Wheel spacing = |Δy| of the wheel bodies in the base frame; diameter = 2 × radius of the wheel's largest
  cylinder; tolerance ±2 %. Head: every geom dimension in 20–40 mm.
- Mass (task 3.2): with no `expected_masses` param, a link's mass is judged by the density of its main geom
  (50–20 000 kg/m³) — hence low confidence / `needs_human`. Inertia: the declared `diaginertia`/`fullinertia` is
  compared (±10 %) with a solid box/cylinder/sphere/ellipsoid of the link's largest geom and its declared mass,
  rotated into the inertial frame; a match up to axis order also counts.

## Unpack rules (`checker/unpack.py`)

`.zip`, `.tar`, `.tar.gz`/`.tgz` or a directory (analysed in place). One nested archive level is unpacked when
the archive contains nothing else. The whole archive is **rejected** on: absolute paths, `..` traversal,
symlinks, hardlinks, device/FIFO members, > 5 000 entries (tar members are counted lazily), an archive file
> 200 MB, > 200 MB uncompressed, a file > 50 MB, or a member (≥ 1 MB) compressed more than 100:1, and on any
corrupt/encrypted/inconsistent archive. Sizes are enforced while streaming, not trusted from headers; a nested
archive shares the outer archive's budget. Symlinks in directory input are skipped and flagged.
`__MACOSX/`, `.DS_Store`, `build/`, `install/`, `log/` are skipped but reported (they feed "only desired files").
Package roots = dirs with `package.xml`; the student code comes from `ias0220_(\d{6})` in the package name,
folder or archive name.

## Sandbox build (`checker/sandbox.py`)

`bwrap --unshare-all --die-with-parent --new-session --clearenv`, read-only `/usr` (+ `/bin`, `/lib*` links),
a small `/etc` subset and `/opt/ros/jazzy`; `/tmp` and `/ws` are tmpfs capped at 1 GiB (`--size`); the package is bound read-only at `/submission` and copied into a
tmpfs `/ws/src/<pkg>` before `source setup.bash && colcon build`. Limits via `setrlimit` in the child: CPU 300 s,
address space 4 GiB, nproc 512, file size 512 MB, no core dumps; wall timeout 120 s (process group killed).
Output is streamed and only the last 1 MB is kept; the last 200 lines are returned. Missing `bwrap` / ROS, or
bwrap failing before colcon starts (first line `bwrap: …`, e.g. the AppArmor user-namespace restriction on
Ubuntu 24.04), gives `status: "skipped"` with a reason — never an exception. Output after colcon's first
`Starting >>>` line can't turn a failed build into `skipped`.

## Similarity (`checker/similarity.py`)

`.py`, `.xml`, `.launch`, `.yaml`, `.urdf`, `.xacro`, `.sdf` files (boilerplate `package.xml`, `setup.py`,
`setup.cfg`, ament lint tests excluded) → tokens (Python: comments/whitespace dropped, identifiers defined in the
file renamed to `V`, docstrings collapsed; XML/YAML: comments stripped, lower-cased) → 5-gram BLAKE2 hashes →
winnowing (window 4). Fingerprints from `_`-prefixed template peers, or present in > 60 % of peers (≥ 3 peers),
are removed. Score = Jaccard of the fingerprint sets; the top 5 peers with score ≥ 0.5 are returned with the
files that individually match (≥ 0.5). Deterministic.

## Fixtures

`fixtures/submissions/build_fixtures.py` regenerates every synthetic archive deterministically (fixed
timestamps): tasks 1, 2, 3.1, 3.2 good/broken variants, a hostile set, and `fixtures/peers/task-2/`
(`peer-01` is a near-copy of task-2 `good`, `_template` is the baseline). Golden answers:
`tests/golden/<task>-<variant>.json` (refresh with `CHECKER_UPDATE_GOLDEN=1 python -m pytest tests/test_golden.py`
only after reviewing the diff); `tests/test_golden.py::FLIPS` independently states which rows each broken
variant must change.
