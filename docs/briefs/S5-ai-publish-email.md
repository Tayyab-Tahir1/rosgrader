# S5 brief — worker `rosgrader-s5-ai-publish` (Sonnet high) — AI assistance (BYOK), Moodle publish, email

**Goal (one line):** add the three remaining capabilities — optional AI help for "needs you" rubric rows using each
grader's own free API key (provider layer ready for "Sign in with ChatGPT" later), admin-triggered publishing of
final grades to Moodle, and outgoing email (emailed, email-bound invites + governance/deadline notifications)
through a dedicated no-reply Gmail.

**Starts after S4 is merged.** Read first: `docs/PROGRESS.md` → `docs/PLAN.md` §3 rows "AI", "Moodle push",
"Email (2026-09-30)", "Points", "Admin governance", "Admins & access" → `src/lib/grades/**` (final score, save),
`src/lib/moodle/client.ts` (`saveGrade`), `src/lib/auth/{invites,governance}.ts`, `src/app/(app)/admin/users/**`,
`src/app/(app)/review/**` + `src/components/review/**`, `src/components/rubric/**`, `src/lib/crypto.ts`,
`services/checker/README.md` (report contract).

## Rules
- Cloud session, branch **`s5-ai-publish`** from `main`; draft PR `S5: AI, publish, email`; no merge/push to main;
  conventional commits, no AI trailers. Push in slices: (1) mail, (2) invites by email, (3) Moodle publish, (4) AI.
- Allowed paths: `apps/web/src/lib/{ai,mail,publish}/**` (new), `apps/web/src/app/(app)/**` (profile AI keys,
  admin publish, users-invite email field, review AI panel, admin outbox), `apps/web/src/components/**`,
  `apps/web/src/lib/auth/invites.ts` (email-bound invite creation + resend only), `apps/web/src/lib/db/**`
  (additive migration, next number after main's latest), `apps/web/e2e/**`, `docs/runbooks/**`.
- New deps: `nodemailer` (+ types) only; AI via plain `fetch` to OpenAI-compatible endpoints (no vendor SDKs).
- No network in tests (fake SMTP transport, fake AI/Moodle servers); no real personal data; Node 20; Next 16 docs in
  `node_modules/next/dist/docs/`; TDD; files < 800 lines.

## Deliverables
1. **Mail** `src/lib/mail/`: nodemailer SMTP (`smtp.gmail.com:465`, `SMTP_USER`, `SMTP_APP_PASSWORD`,
   `MAIL_FROM_NAME=ROSGrader`), **outbox table** (to, template, payload, status queued/sent/failed, attempts,
   lastError, sentAt) with a background sender (in-process interval, exponential backoff, max 5 attempts, ~100/day
   cap), HTML + plain-text templates with the maker credit footer and "automated message — do not reply";
   no Reply-To. Admin page `/admin/outbox` (status, retry, error). Dev/test transport writes to the DB/log only.
   `docs/runbooks/gmail-noreply.md`: create the dedicated Gmail, 2-step verification, app password, env vars.
2. **Emailed invites**: Users & invites → choose role → **email (required for emailed invites)** → invite is
   **bound to that email** (S1 `boundEmail`) → email with the one-time link, course name, inviter, role, expiry;
   resend (new token, old one revoked), revoke, copy-link fallback kept. Tests: bound email enforced at redeem
   (already in gate) + resend revokes the previous token + outbox entry content (no token in logs).
3. **Notifications**: governance proposal opened/decided → email all eligible admins; grading-deadline reminders
   (admin-triggered "Remind graders" per task: each grader gets "N students left for Task X"); per-user opt-out of
   reminders in Profile (governance mails are mandatory for admins).
4. **Publish to Moodle** `src/lib/publish/` + `/admin/tasks/[task]/publish`: admin-only; preview table (student,
   final score, Moodle grade scale/max from `mod_assign_get_assignments`, comment-to-student, status: ready / no
   grade / needs re-score / already published + changed since); apply → `mod_assign_save_grade` per student
   (`applytoall=0`, `workflowstate` unchanged unless the course uses marking workflow — detect and document),
   feedback comment = comment to student (+ adjustments with reasons, if the admin ticks "include adjustments");
   uses the acting admin's Moodle token; per-student result + retry; idempotent (re-publish only changed);
   `publishedAt` + audit. Respect archived courses (read-only). Fake Moodle in tests (incl. a failing student).
5. **AI (BYOK)** `src/lib/ai/`:
   - Provider layer: `AiProvider { id, label, chat({system, messages, images?}) }` over **OpenAI-compatible**
     HTTP: presets **Gemini** (`https://generativelanguage.googleapis.com/v1beta/openai/`), **Groq**, **OpenRouter**,
     **OpenAI**, **Custom (base URL)** — the custom slot is how the TalTech HPC llama.cpp or a future provider plugs
     in. Leave an explicit, documented extension point `chatgpt-plan` (disabled, "coming when OpenAI opens Sign in with
     ChatGPT to us") — no implementation.
   - Profile → "AI assistant": guided flow per preset (link to get a free key, paste, **Test key** = tiny request,
     choose model from the provider's `/models` when available), stored **encrypted** (S1 crypto, `ai_keys` table),
     delete; admins can set a course-wide default provider/model but **never see graders' keys**.
   - Review workspace "AI suggestions" panel (button, never automatic): for `needs_human` rows build a prompt from
     the rubric row text + options, the checker evidence, relevant file excerpts (size-capped) and screenshots
     (vision if the model supports it); **redaction**: never send names, emails, Moodle ids, student codes (replace
     `ias0220_<code>` → `ias0220_<student>`), cap total tokens; response must be JSON
     `{rowKeyNorm, suggestedOption, confidence, reason}` validated with zod and restricted to that row's option
     strings → shown as suggestions (never pre-selected, never auto-saved; one click to accept). Also a short
     "narrative feedback draft" for the comment-to-student field (editable). Per-user rate limit; provider errors
     shown plainly; cost/usage counter per user.
   - Tests: prompt redaction (no PII — assert on a fixture with names/emails/codes), JSON validation rejects options
     outside the row, keys never logged or sent to the client after save, provider switch, vision payload shape.

## Definition of Done (from `apps/web`; `npm ci` in `services/relay` first)
`npm run lint` · `npm run typecheck` · `npm test` · `npm run build` · `npm run test:e2e`. Headline: e2e for emailed
invite → redeem; publish preview → apply with one failing student → retry; AI suggestion accepted on a needs-you row.

## Reply
Draft PR description: DoD outputs, env vars, runbook list, deviations/skips and why, questions.
