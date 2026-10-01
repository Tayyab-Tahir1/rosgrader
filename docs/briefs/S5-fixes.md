# S5 fixes — worker `rosgrader-s5-ai-publish` (same cloud session, branch `s5-ai-publish`)

Supervisor fresh-clone verification of `06af2f1`: lint ✓ (1 warning) · typecheck ✓ · 79 files / **786 tests** ✓ ·
build ✓ · **75 e2e** ✓ (108 skipped screenshot captures). Independent review (Opus): safe-mode core holds (no Moodle or
Sheets write reaches the network in safe mode); 0 CRITICAL, 3 HIGH, 3 MEDIUM, 3 LOW. TDD (failing test with the exact
scenario first), full DoD, "Fix round 1" section in the PR description (item → commit → test). Same rules as
`S5-ai-publish-email.md` + `S5-safe-mode.md`. Rebase on `origin/main` first.

**Answers to your questions:** (1) yes — sandbox targets get real writes in safe mode, everything else dry run;
(2) exact addresses only, no wildcard; (3) keep "leave workflow state unchanged" as the default.

## HIGH — must hold before anyone clicks Go live
1. **Test overrides/adjustments leak after Go live** (`lib/grades/adjustments.ts` `addAdjustment`/`setOverride`,
   `lib/safety/mode.ts` `goLive`, `lib/publish/preview.ts`): an override entered in safe mode survives the discard and
   is published as "ready" with its test reason text. Add `isTest` to `grade_adjustments` and `score_overrides`
   (additive migration), set from `getSafetyMode` in both writers; exclude test ones from final score / preview /
   publish / export whenever the mode is live; soft-delete them in `goLive` when discarding (and list their count in
   the Go-live dialog). Regression test = the reviewer's scenario (override 3 in safe → go live → preview shows no grade).
2. **Mail suppression decided at send time** (`lib/mail/outbox.ts`, `transport.ts`): mail queued in safe mode (e.g.
   SMTP not configured yet, or > `BATCH` rows, or a switch mid-pass) can be delivered after going live. Decide at
   **enqueue**: in safe mode a non-allowlisted recipient is stored directly as `suppressed` (rendered, tokens
   redacted); re-check the mode **per row** right before each SMTP send; `goLive` marks every still-`queued` mail
   created before the switch as `suppressed` (audited, count shown in the dialog). Tests for all three paths.
3. **AI redaction gaps** (`lib/ai/redact.ts`, `gather.ts`): reproduce first with the reviewer's inputs.
   - Match on NFD-normalised text with diacritics stripped (text and name parts): `Jüri Õunapuu` must also catch
     `Juri Ounapuu`; don't keep name parts shorter than 3 chars (`Wei Li`).
   - Generically redact `<maintainer …>`/`<author …>` content + `email=` attributes in package.xml and
     `maintainer=`/`maintainer_email=`/`author=`/`author_email=` in setup.py/setup.cfg, whatever the value.
   - Redact `/home/<seg>/`, `/Users/<seg>/`, `C:\Users\<seg>\` and `user@host` shell prompts.
   - Add the student's email local part and Moodle username (if stored) to the identity; fill `others` with **all**
     course students' codes, names and emails, so a copied teammate's code/name is redacted too; `ias0220_<6
     digits>` redacted even when followed by word characters.
   - Screenshots: re-encode to strip metadata (EXIF/PNG text), or, if no encoder is available without new deps,
     default "include screenshots" to **off** with a one-line warning; document which.

## MEDIUM
4. **SSRF through redirect** (`lib/ai/providers.ts` `send`): `redirect: "error"` on every provider fetch (chat and
   `/models`); never echo a non-2xx body from a custom base URL to the client (generic message, details in server
   log without secrets); `testAiKeyAction`: rate limit + usage record **before** `listModels`. Test with a fake server
   returning 307 to loopback.
5. **Discarding test grades loses the real grade they superseded** (`goLive`): restore the most recent non-test,
   non-discarded grade for that task/student as current; audit; test.
6. **Real grade stuck at `skipped_safe_mode`** (`lib/grades/sheet-append.ts`): non-test grades in
   `skipped_safe_mode` become retryable (and picked up automatically) once live; catch `SafeModeBlocked` before
   `sending = true` and map it to `skipped_safe_mode`, never `unknown`. Tests.

## LOW
7. Concurrent Apply: claim each student row (`status: "sending"`) in an IMMEDIATE transaction before calling Moodle,
   or a per-task publish lock; test double submit → one `save_grade` per student.
8. Dev transport captures: apply `redactTokens` too.
9. AI rate limit race: insert the usage row before the provider call, update after; test parallel calls.
10. Lint warning `e2e/screenshots-s5.spec.ts:16` (`demo` unused) — lint must be warning-free.

## Definition of Done (from `apps/web`; `npm ci` in `services/relay` first, paste in the PR)
`npm run lint` · `npm run typecheck` · `npm test` · `npm run build` · `npm run test:e2e`.
