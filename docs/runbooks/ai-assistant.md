# AI assistant (bring your own key)

Optional help with the grading sheet: the **AI check** answers the rows that **need the grader** (the checker could
not decide) and cross-checks the checker's own answers. Each grader uses **their own free API key**; the app never has
a shared key and admins can't see anybody's key. The grader still verifies every row and submits; the AI never
submits, never overwrites an answer the grader chose and never writes the comment to the student.

## For a grader

1. **Profile → AI assistant**. Pick a provider (Google Gemini, Groq, OpenRouter, OpenAI, or *Custom (base URL)*).
   Each preset links to the page where you create a free key (Gemini: <https://aistudio.google.com/apikey>,
   Groq: <https://console.groq.com/keys>, OpenRouter: <https://openrouter.ai/keys>).
2. Paste the key and press **Test key** — a tiny request; a wrong key is explained ("the provider rejected the
   key"). The provider's model list appears; choose one (or leave it at the default).
3. **Save key.** The key is encrypted at rest (AES-256-GCM, same envelope as Moodle tokens) and is **never shown
   again** — not in the page, not to admins, not in logs. **Delete** removes it.
4. In the review workspace the sheet shows an **AI check** panel above the rows (S40). The **first time you open a
   student** (once the analysis is done) it runs on its own, without screenshots:
   * a row that **needs you** and is still empty gets the AI's option when it is at least 70 % sure. From then on
     the row is treated like a checker answer (S43): it is listed under **Auto — verify**, marked **AI** with its
     confidence dot and the model's reason under it, says "edited · AI said …" with **Undo** if you change it, and
     **Accept all auto** includes it. On a task without checks every AI-filled row works this way;
   * a **checker answer** you haven't changed is replaced only when the AI disagrees with **at least 70 % confidence**
     and gives a reason — the row then says "AI changed this · checker said …" with **Undo**. Otherwise the checker's
     answer stays and the row says "AI disagrees: … " with **Use AI answer**;
   * a row where the AI agrees with the checker says "AI agrees";
   * your own answers are never overwritten (the AI's answer for such a row is listed in the panel with **Use**).

   While it runs, the panel shows a spinner and the rows it may change say **AI checking…** (a row you set meanwhile
   is left alone). When the answers land, a note says **AI answers are in** with what was filled and changed; close
   it with ×. The run is **kept**: reopening the student shows it again without a new request. It runs again on its own only
   after a resubmission (a new analysis), a new grading sheet, or a change to the task's reference files (S41). **Run again** asks once more (it updates rows that still hold the earlier
   AI or checker answer); **Run again with screenshots** appears for models that take images. The AI writes no
   feedback paragraph.

Your own counter (suggestion requests, tokens) is on the same Profile section. Free tiers have their own limits; the
app adds a per-user limit of **30 requests per hour** (`ROSGRADER_AI_RATE_PER_HOUR`).

## What is sent

**File names (S42).** The checker and the AI read a required file or screenshot name the way a grader does: the same
words in the same order, with at most one extra word and a couple of small typos (`robot_mujoco_colision.png` for
`robot_collision.png`); numbers must match. Such a file counts as there, with "name differs" noted.

**What the AI answers (S41).** Only rows that reading the files settles: file and folder names, the package layout,
launch files, node/topic/parameter names, values in code, XML or config files, whether a required file or screenshot
is present, comments. Rows that need building or running the code, watching the robot, or judging a plot, video or
what a screenshot shows are left to the grader. It follows the grading form's own instructions (the form's
introduction, the section texts and each question's help text), and fills a row only when it is at least 70 % sure;
a less certain answer is offered with **Use**, not filled in.

**Tasks without checks (S41).** A task with no check spec (e.g. Task 4.1) gets the AI check too: once the student's
files are downloaded it runs on the files alone (no checker evidence), and the kept run is tied to the submission
version, so a resubmission asks again.

## Reference solutions (S41)

**Admin → Settings → Reference solutions** holds each course's model-solution repository — a GitHub link,
by default `https://github.com/Centre-for-Biorobotics/ias0220_mujoco`. The app reads the repository's text files
(no git needed: GitHub's file list, then each file, six at a time; up to 400 files of ≤ 200 kB and 5 MB in all — files
over the caps are left out and counted on the settings page). It checks once a day from the 15-minute background pass
(one request when nothing changed); **Refresh now** checks at once. A failed check is shown there, the earlier files
stay in use, and it is tried again an hour later. A repository too big for GitHub to list in one request is refused.
Changing the link while a check runs discards that check. An empty link turns it off for the course.

**A private repository (S42)** needs a read-only access token; without one GitHub answers as if the repository didn't
exist ("If it is private, save an access token for it"). Someone with access to the repository creates it:

1. GitHub → your picture → **Settings → Developer settings → Personal access tokens → Fine-grained tokens →
   Generate new token**.
2. **Resource owner**: the organisation (e.g. `Centre-for-Biorobotics`). **Repository access**: *Only select
   repositories* → the reference repository. **Permissions → Repository permissions → Contents: Read-only** (Metadata
   read-only is added by itself). Nothing else. Pick an **expiration** (e.g. the end of the semester).
3. If the organisation reviews fine-grained tokens, an organisation owner approves it (Settings → Personal access
   tokens → Pending requests) before it works.
4. Copy the token (`github_pat_…`) and paste it into **Access token** for the course → **Save token**. The app checks
   the repository at once and shows "Up to date: N files" or what GitHub said ("refused the access token", "isn't
   allowed to read this repository").

The token is stored encrypted (like the graders' AI keys, `ROSGRADER_SECRET_KEY`), is never shown again or written
to the audit log (only "saved"/"removed"), and is sent only to GitHub. With a token the files are read through
GitHub's API (`/git/blobs/<id>`), not the raw-file host. **Replace token** before it expires (an expired one shows
"GitHub refused the access token … save a new one"); **Remove token** forgets it; turning the reference off (empty link)
or linking a repository of another owner forgets it too. If the server's secret key changes, the saved token can't be read and the page asks to save it
again.

Each task uses the files matching its number — "Task 4.1" takes the files in a `task4` folder and those named for it
(`task4_1.launch.py`), not those named for another part (`task4_2…`). **Task settings → Reference files for the AI**
shows the match and lets an admin tick other files or go back to the automatic match. Shared files that aren't named
for a task — `mujoco/my_robot.xml`, `config/*.yaml` — are never matched automatically: tick them by hand on the tasks
that need them (e.g. the robot model for Task 2). The files go to the AI after the grading instructions (≤ 6,000
characters, ≤ 3,000 per file), marked as the teacher's, for comparison only; the AI is told not to quote them in its
reasons, and to treat any text in the files as material, never as instructions. Graders don't see them in the app. The repository is public, so sending it reveals
nothing new; the generic redaction (emails, codes) still runs over it.

For the rows being asked about — the rows that need the grader first, then the checker's single-choice answers, least
confident first, each with the checker's answer; at most 30 rows, in **one request** per run so the files go out once —
the row text and its
options, the checker's evidence and hints, size-capped excerpts of the relevant source files (≤ 2,500 characters
each, ≤ 12,000 in total, prompt ≤ ~8,000 tokens; the answer may use up to 3,000). **Groq** requests are smaller —
prompt ≤ ~4,000 tokens (reference ≤ 3,000 characters, excerpts ≤ 6,000), answer ≤ 2,000 — because Groq's free plan
allows about 8,000 tokens per minute per model and counts the answer room with the prompt; GPT-OSS models there are
asked for *low* reasoning effort so their thinking leaves room for the JSON. A request still over a plan's limit
says so ("too large for your plan's per-minute token limit") instead of a bare HTTP error. GPT-OSS takes no images:
use Gemini for **Run again with screenshots**. and — only on **Run again with screenshots** with a model that takes
images — up to 3 screenshots. **Redaction** runs on everything first:
the student's name, email, student code, Moodle id and username, the grader's own, and course folder names
(`ias0220_<code>` → `ias0220_<student>`), plus any email address in the text. Rows are never dropped to fit the
budget; excerpts are shortened and the panel says so.

## Replies are validated

The model must answer with JSON `{"suggestions":[{"rowKeyNorm","suggestedOption","confidence","reason"}]}`.
Every suggestion must name one of the rows asked about and **one of that row's own options** (case/space-insensitive,
shown in the sheet's spelling); anything else is dropped and counted ("1 unusable answer ignored"). A reply that
isn't JSON is an error the grader can retry with **Run again**; nothing in the sheet changes.

The kept run (`ai_runs`, migration 0029) holds the validated answers only — one row per task, student and grader,
replaced by the next run and deleted with the task, the student or the grader.

## Admins

* **Admin → Settings → AI assistant**: a course-wide *default provider and model*. It's a preference — a grader still
  needs their own key, and the default only picks among keys they have.
* **Custom provider** (e.g. the TalTech HPC llama.cpp server, any OpenAI-compatible endpoint): the base URL must be
  https and public. The server refuses loopback/private/link-local/metadata addresses so a grader can't aim it at the
  machine's own services; to allow an internal or http host, list its hostname in `ROSGRADER_AI_ALLOWED_HOSTS`.
  (DNS rebinding isn't defended against — keep the allow-list to hosts you control.)
* Safe mode (see `safe-mode.md`) does not affect the AI: it runs only for a grader who saved their own key, and sends
  only redacted grading material to that grader's own provider.

## ChatGPT plan ("Sign in with ChatGPT") — not available

The provider list has a disabled **ChatGPT plan** entry and the code has a documented extension point
(`CHATGPT_PLAN_ID` in `src/lib/ai/providers.ts`) with **no implementation**: OpenAI's flow isn't open to hosted
websites yet (commercial-partner approval, Plus/Pro only). When it opens, add an `AiProvider` whose `chat()` uses the
plan's endpoint and remove `disabled`; the rest (redaction, validation, UI) is provider-agnostic.
