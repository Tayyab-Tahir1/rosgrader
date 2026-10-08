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
   * a row that **needs you** and is still empty gets the AI's option (marked **AI**, with the model's reason);
   * a **checker answer** you haven't changed is replaced only when the AI disagrees with **at least 70 % confidence**
     and gives a reason — the row then says "AI changed this · checker said …" with **Undo**. Otherwise the checker's
     answer stays and the row says "AI disagrees: … " with **Use AI answer**;
   * a row where the AI agrees with the checker says "AI agrees";
   * your own answers are never overwritten (the AI's answer for such a row is listed in the panel with **Use**).

   While it runs, the panel shows a spinner and the rows it may change say **AI checking…** (a row you set meanwhile
   is left alone). When the answers land, a note says **AI answers are in** with what was filled and changed; close
   it with ×. The run is **kept**: reopening the student shows it again without a new request. It runs again on its own only
   after a resubmission (a new analysis). **Run again** asks once more (it updates rows that still hold the earlier
   AI or checker answer); **Run again with screenshots** appears for models that take images. The AI writes no
   feedback paragraph.

Your own counter (suggestion requests, tokens) is on the same Profile section. Free tiers have their own limits; the
app adds a per-user limit of **30 requests per hour** (`ROSGRADER_AI_RATE_PER_HOUR`).

## What is sent

For the rows being asked about — the rows that need the grader first, then the checker's single-choice answers, least
confident first, each with the checker's answer; at most 30 rows in up to 3 requests of 10 — the row text and its
options, the checker's evidence and hints, size-capped excerpts of the relevant source files (≤ 2,500 characters
each, ≤ 12,000 in total, prompt ≤ ~7,000 tokens) and — only on **Run again with screenshots** with a model that takes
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
