# S3 fixes — worker `rosgrader-s3-checker` (same cloud session, branch `s3-checker`)

Supervisor verification on the production box (newpc, Python 3.12.3): `pytest` 209 passed / 1 skipped;
CLI outputs match your report. Real `-m ros` run: **bwrap is blocked by AppArmor user-namespace restriction**
("Creating new namespace failed") — your skip path reported it correctly; the host fix is S7's job, not yours.
An independent code review found the items below. Fix in order, **every item with a regression test using the
exact input described** (add fixture variants where natural), re-run the DoD, and add a "Fix round 1" section to
the PR description (item → commit, new golden flips). Same rules as `docs/briefs/S3-checker.md`.

**Guiding principle for this round:** a confident wrong answer is worse than "needs you". Whenever the checker
cannot *resolve* something (unresolved expression, unsupported construct, parser warning), the result is `warn`
→ rubric basis `needs_human` (or `auto` ≤ 0.5), never a confident `No`. Only a *resolved* contradiction is `fail`.

## HIGH
1. **Archive filename launders a wrong package name** (`unpack.py:342`, `checks/package.py:34`).
   `ias0220_123456.zip` containing `my_package/package.xml` (`<name>my_package</name>`) → "Correct" at 0.95.
   Grade `package.name` / `files.nodes_location` **only** from package.xml `<name>` and the package folder name;
   the archive-derived code is for identification only (and at most `warn`).
2. **Unreadable rclpy code becomes a confident "No"** (`checks/rosnodes.py`, `pyast.py`). Each must become
   `warn` (unresolved) — or be resolved correctly:
   - topic from a parameter / f-string / variable not statically known (`rosnodes.py:92`) → `warn`, and don't
     let it sink Criterion 4;
   - `from geometry_msgs.msg import *` (`:101`) → resolve the name against the star-imported package when the
     name is a known msg of that package, else `warn`; same for `uses_msg` (Pose);
   - node name via default arg `def __init__(self, name='walker'): super().__init__(name)` (`:78`) → resolve
     parameter defaults; else `warn`;
   - no `create_timer`: `while rclpy.ok(): …; time.sleep(0.5)` or `create_rate(2)` → recognise sleep/rate
     loops (derive Hz when constant) else `warn` (`:143`);
   - logger alias `self.log = self.get_logger(); self.log.info(...)` (`pyast.py:192`, `rosnodes.py:173`);
   - `random.choice(self.values)` and `random.randint(0, 2) - 1` (`rosnodes.py:184`) → resolve `self.<attr>`
     assigned in `__init__`; arithmetic offsets → `warn` if not evaluable.

## MEDIUM
3. **Reassigned constants keep the first value** (`pyast.py:180,267`): `period = 1.0` then `period = 0.5` in a
   branch → "1 Hz" at 0.85. Names assigned more than once in scope → unresolved → `warn`.
4. **Unsupported MJCF constructs still yield confident fails** (`mjcf.py:328,363`): descend into `<frame>`
   (compose its pos/quat/euler into children); follow `<include file=…>` within the submission root (path-safe;
   merge compiler/default). If anything remains unsupported (non-empty `model.warnings`), downgrade that model's
   `fail`s to `warn`.
5. **Wheel-axis row can falsely pass** (`mujoco_joints.py:67`): the row asks whether the wheel **body frame's z
   axis** is coaxial with base y — test `qrot(wheel_quat, (0,0,1))`, not the joint axis. Regression: unrotated
   wheel bodies + joint `axis="0 1 0"` must not pass that row.
6. **Sandbox resource isolation** (`sandbox.py:94-104`): run the build under a transient cgroup scope when
   available — `systemd-run --user --scope -p MemoryMax=2G -p TasksMax=128 -p CPUQuota=200% …` wrapping bwrap
   (fall back to current rlimits with a `details.cgroup: false` note when `systemd-run` is unavailable); lower
   nproc to ~64; add `--cap-drop ALL`; refuse to run the sandbox as root. Unit-test the command construction.

## LOW
7. **API root/NUL handling** (`app.py:39`): `submission_path` of `""`/`"."` resolves to the data root → reject
   (`resolved != root`, must be a file or a dir strictly inside); `ValueError`/`OSError` from `resolve()` → 400.
8. **Whitespace-robust row keys**: form titles contain trailing `"  \n"` / `" \n\n"`. Keep `row_key` exact (it
   mirrors the Sheets header) **and** add `row_key_norm` (whitespace collapsed + stripped); spec matching uses
   the normalised form. Document in README that consumers match on `row_key_norm`.
9. **Schema evolution**: add `schema_version: "1"` at the top level; document the compatibility rule (additive
   fields bump minor; consumers ignore unknown fields). Keep `additionalProperties: false` only in the test
   validator.

## Answers to your open questions
- Q1 (Task 3.2 reference masses): not available yet — keep `needs_human` with the density-plausibility hint.
  The spec key `expected_masses` stays optional; the supervisor will fill it if the course sheet provides them.
- Q2 ("only desired files" severity): make it configurable per task in the YAML (`build_dirs: almost|no`,
  default `almost`); junk ≥ 3 items stays `No`.
- Q3 (overall timeout): yes — run each `/analyse` in a child process with a wall-clock limit (default 180 s,
  env `CHECKER_ANALYSE_TIMEOUT_S`) returning a report with `status: error`, reason `timeout` (valid schema).
- Q4 (similarity calibration): deferred to S6 on real data.

## Definition of Done (paste in the PR)
```
cd services/checker && . .venv/bin/activate
python -m py_compile $(git ls-files '*.py')
python -m pytest -q
python -m checker.cli analyse --task task-2 ../../fixtures/submissions/task-2/good.zip
```
Plus a table: each item above → test name(s) that now cover it.
