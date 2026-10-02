# S18 brief — worker `rosgrader-s14-msauth` — solution files as soon as a student is opened (urgent)

**Why.** The user can't see any solution files. On newpc (v0.11.1), **0 of 14 tasks have `spec_id`**, and `ensureAnalysis`
(`apps/web/src/lib/grades/analysis.ts:~131`) returns "This task has no check spec linked yet" **before** it calls
`fetchSubmissionFiles`. So nothing is ever downloaded, and the review page only says "Files are downloaded when the
analysis starts." 198 submissions have files (159 .zip, 43 .png, 1 .rar, 1 .txt, all on
`https://moodle.taltech.ee/webservice/pluginfile.php`). Specs exist only for task-1, task-2, task-3.1 and task-3.2
(`tasks/*.yaml`).

**User decisions (2026-10-03):** show the files as soon as a student is opened, whether or not a spec or the checker
is involved, and unpack **.rar and .7z** as well. The user approved an apt package on newpc for this.

Branch **`s18-files-on-open`** from `origin/main`. Draft PR "S18: files on open". Same rules as S14–S16: TDD,
synthetic fixtures only, no network in tests, no merge, no force push, no AI trailers, no newpc, no `.env` reads, and
files under 800 lines.

**Allowed paths:**
- `apps/web/src/lib/grades/{analysis,submission-view}.ts`, `apps/web/src/lib/moodle/files.ts`
- new `apps/web/src/lib/files/archive-extract.ts`, new `apps/web/src/lib/grades/spec-link.ts`
- `apps/web/src/lib/checker-client/**`
- `apps/web/src/app/(app)/review/**`, `apps/web/src/app/(app)/_lib/review-view.ts`
- `apps/web/src/components/workspace/**`, `apps/web/src/components/review/**`
- `apps/web/src/lib/moodle/student-code.ts` (call sites only; S19 owns its logic)
- `apps/web/src/app/(app)/admin/tasks/page.tsx` (auto-link call only)
- `deploy/install.sh` (a dependency check that warns only), `deploy/test/**`
- `apps/web/e2e/**`, `docs/runbooks/**`, test fixtures

## Build
1. **Download on open, separate from analysis.**
   - Add `ensureSubmissionFiles(deps, actor, taskId, studentId)`. It reuses `fetchSubmissionFiles` (`lib/moodle/files.ts`,
     which already has `assertMayRead`, the size checks and the cache) and the token from `serviceAccess`
     (`lib/moodle/access`).
   - A new `fetchFilesAction` calls it when the review page opens. The page shows the file tree as soon as the files
     are cached.
   - In `ensureAnalysis`, download first and only then check the spec.
   - Without a spec, return a new `no_spec` state. The UI says: "No automatic checks for this task yet — review the
     files and fill the sheet manually."
   - The existing no-access, expired-access and fetch-error messages are unchanged.
2. **View and review links.**
   - With `?view=1` or `?review=1`, admins (and the reviewer) may trigger the download read-only, without
     `markOpened`. `assertMayRead` still decides.
   - History viewers see only what is already cached.
   - Graders are unchanged: their own allocated students only.
3. **Linking specs automatically.**
   - Add `tasks()` to `lib/checker-client` (the checker's existing `GET /tasks`).
   - `linkSpecsBySlug(db, checker)` sets `specId = slug` **only where `specId` is null** and the checker lists that
     slug. Audit each change as `task.spec_autolink`.
   - Call it when a review opens and when the admin tasks page loads. It is a cheap no-op once linked.
   - If the checker is down, skip it quietly; files are still shown.
4. **.rar / .7z through `bsdtar` (package `libarchive-tools`).** New file `lib/files/archive-extract.ts`.
   - **How it runs:**
     - `execFile` with no shell, a timeout, and `prlimit --fsize`.
     - On Linux it runs inside `bwrap --unshare-all --clearenv --die-with-parent`, with the source bound read-only and
       only a fresh temp dir under `DATA_DIR` writable. The AppArmor bwrap profile on newpc already allows bwrap.
     - On macOS dev and in tests without bwrap, it runs unwrapped with the same limits, but only when
       `NODE_ENV !== "production"`.
   - **Before extracting:** list the archive with `bsdtar -tv`. Refuse it if:
     - it has more entries than `MAX_ENTRIES`, or more total bytes than `MAX_ARCHIVE_BYTES` (reuse the
       `submission-view.ts` constants);
     - any path fails `cleanEntryPath`;
     - any entry is a symlink, hardlink or device;
     - it is encrypted. Message: "This archive is password-protected — download the original instead".
   - **After extracting:** re-check the real sizes, then repack into `<name>.view.zip` with JSZip and cache it next to
     the original. The viewer and the checker use that zip, so every existing JSZip limit still applies.
   - **If `bsdtar` is missing:** the archive appears as one file with "Download original", plus a one-line note for
     admins: "Install libarchive-tools to open .rar/.7z".
5. **Small screens.** Below `lg` (`ReviewShell.tsx:198`), a **Files** button opens the tree in the existing
   Dialog/Sheet pattern.
6. **Code from the package.**
   - Take the checker's `detected_student_code` (it reaches `review-view.ts:75` as `detectedCode`), or
     `detectCodeFromPackageName` on the zip root folder or file name.
   - Save it with `applyStudentCode(tx, id, { package: code })`, which respects priority and conflicts.
   - Show it in the review header as "Code from package: 900001", and keep the existing "no code" text when there is
     none.
7. **Runbook.**
   - Note `sudo apt install libarchive-tools` in `docs/runbooks/deploy-newpc.md`.
   - `install.sh` only **warns** if `bsdtar` is missing; it never runs apt.

## Tests
- **Unit:**
  - A task without a spec still downloads and returns `no_spec`.
  - A view-only admin may download; a history viewer may not; a non-allocated grader is refused.
  - Auto-link fills only null ids and is audited.
  - Archive fixtures (synthetic and tiny, committed: one .rar, one .7z made with `bsdtar --format 7zip`, plus
    malicious variants) cover zip-slip, too many entries, oversize, symlink, hardlink and encrypted. Each refusal has
    a clear message. Tests that need `bsdtar` skip with a visible reason when it is absent.
  - The package code is saved with source `package`, and a conflict does not overwrite.
- **e2e:**
  - A task without a spec shows the file tree and the note.
  - A `.rar` submission shows its files.
  - At 390px the Files button opens the tree.
  - An admin `?review=1` link shows files.

## Definition of Done
- `apps/web`: lint (0 warnings), `npm run typecheck`, `npm test`, `npm run test:clock`, build, test:e2e (both
  configs).
- Repo root: `npm run test:deploy`.
- `services/relay`: lint, tsc, vitest.
- `services/checker`: pytest, only if touched.
- Run a security-reviewer pass on the archive and download paths, and fix its findings.
- Reply to `rosgrader-grading-hub` with the PR number, head sha, DoD tails, findings and screenshots: the review page
  on a no-spec task at 1440 and 390, and the .rar view.
