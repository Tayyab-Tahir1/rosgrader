# AI assistant (bring your own key)

Optional help for the grading-sheet rows that **need the grader** (the checker could not decide). Each grader uses
**their own free API key**; the app never has a shared key and admins can't see anybody's key. The AI only
**suggests** — nothing is pre-selected or saved; a suggestion is applied by one click on **Accept**.

## For a grader

1. **Profile → AI assistant**. Pick a provider (Google Gemini, Groq, OpenRouter, OpenAI, or *Custom (base URL)*).
   Each preset links to the page where you create a free key (Gemini: <https://aistudio.google.com/apikey>,
   Groq: <https://console.groq.com/keys>, OpenRouter: <https://openrouter.ai/keys>).
2. Paste the key and press **Test key** — a tiny request; a wrong key is explained ("the provider rejected the
   key"). The provider's model list appears; choose one (or leave it at the default).
3. **Save key.** The key is encrypted at rest (AES-256-GCM, same envelope as Moodle tokens) and is **never shown
   again** — not in the page, not to admins, not in logs. **Delete** removes it.
4. In the review workspace the sheet shows an **AI suggestions** panel above the rows. **Get suggestions** asks the
   provider for the "needs you" rows. Each suggestion shows the option, the model's confidence and a short reason;
   **Accept** answers that row. **Use as comment draft** puts a short feedback paragraph into the comment field
   (editable). "Include screenshots" appears for models that take images.

Your own counter (suggestion requests, tokens) is on the same Profile section. Free tiers have their own limits; the
app adds a per-user limit of **30 requests per hour** (`ROSGRADER_AI_RATE_PER_HOUR`).

## What is sent

For the rows being asked about: the row text and its options, the checker's evidence and hints, size-capped excerpts
of the relevant source files (≤ 2,500 characters each, ≤ 12,000 in total, prompt ≤ ~7,000 tokens) and — when the
model takes images and the grader leaves it ticked — up to 3 screenshots. **Redaction** runs on everything first:
the student's name, email, student code, Moodle id and username, the grader's own, and course folder names
(`ias0220_<code>` → `ias0220_<student>`), plus any email address in the text. Rows are never dropped to fit the
budget; excerpts are shortened and the panel says so.

## Replies are validated

The model must answer with JSON `{"suggestions":[{"rowKeyNorm","suggestedOption","confidence","reason"}],"narrative"}`.
Every suggestion must name one of the rows asked about and **one of that row's own options** (case/space-insensitive,
shown in the sheet's spelling); anything else is dropped and counted ("1 unusable suggestion ignored"). A reply that
isn't JSON is an error the grader can retry.

## Admins

* **Admin → Settings → AI assistant**: a course-wide *default provider and model*. It's a preference — a grader still
  needs their own key, and the default only picks among keys they have.
* **Custom provider** (e.g. the TalTech HPC llama.cpp server, any OpenAI-compatible endpoint): the base URL must be
  https and public. The server refuses loopback/private/link-local/metadata addresses so a grader can't aim it at the
  machine's own services; to allow an internal or http host, list its hostname in `ROSGRADER_AI_ALLOWED_HOSTS`.
  (DNS rebinding isn't defended against — keep the allow-list to hosts you control.)
* Safe mode (see `safe-mode.md`) does not affect the AI: it is an explicit grader action that sends only redacted
  grading material to the grader's own provider.

## ChatGPT plan ("Sign in with ChatGPT") — not available

The provider list has a disabled **ChatGPT plan** entry and the code has a documented extension point
(`CHATGPT_PLAN_ID` in `src/lib/ai/providers.ts`) with **no implementation**: OpenAI's flow isn't open to hosted
websites yet (commercial-partner approval, Plus/Pro only). When it opens, add an `AiProvider` whose `chat()` uses the
plan's endpoint and remove `disabled`; the rest (redaction, validation, UI) is provider-agnostic.
