# S21 brief — worker `rosgrader-s21-comfort` — easy AI key setup and text size

## User decisions (2026-10-03)
- **AI key:** each grader keeps their own key, but setup becomes one smooth step. Gemini (free) is the recommended
  provider. Steps: click "Get your free key", sign in to Google, create the key, paste it; the app tests and saves it
  automatically. It is offered right in the grading page, not only in Profile.
- **Text size:** app-wide **Small / Medium / Large** presets (not a slider), plus a **separate zoom for the code/file
  viewer**. Saved per user, so it follows the account to other devices.

## Setup and rules
- Branch **`s21-comfort`**, worktree `/Volumes/PortableSSD/Projects/IAS0220_grading-s21`.
- Start with `git fetch origin && git merge --no-edit origin/main`. **S18 must be merged first** (shared
  `CopyCodeViewer.tsx`). The supervisor tells you when; until then, read and plan only.
- Draft PR "S21: AI key setup and text size".
- Same rules as S18/S19:
  - TDD; synthetic data only.
  - No real AI calls in tests: mock `lib/ai`.
  - No merge, no force push, no AI trailers.
  - No newpc access, no `.env` reads.
  - Files under 800 lines.

**Allowed paths:**
- `apps/web/src/lib/ai/providers.ts`
- `apps/web/src/app/(app)/profile/{AiAssistant.tsx,page.tsx}` (the AI and text-size sections only)
- `apps/web/src/components/ai/**`
- `apps/web/src/components/theme/**`
- `apps/web/src/app/layout.tsx` (pre-paint script only)
- `apps/web/src/app/globals.css`
- `apps/web/src/components/similarity/{code-lines.ts,CompareView.tsx}`
- `apps/web/src/components/review/CodeViewer.tsx`
- `apps/web/src/components/workspace/CopyCodeViewer.tsx`
- top-bar control in `apps/web/src/components/shell/**`
- `apps/web/src/lib/db/**` (additive migration, next free number)
- `apps/web/e2e/**`

## Build

### 1. AI key
- **`detectProvider(key)`** recognises:
  - `AIza…` → gemini
  - `gsk_…` → groq
  - `sk-or-…` → openrouter, checked **before** `sk-` → openai
  - anything else → ask the user
- **Shared `<QuickKeySetup>`:**
  - A big "Get your free key (Google Gemini)" button opens https://aistudio.google.com/apikey in a new tab, with
    three short steps.
  - Paste field. On paste, detect the provider, auto-test (`lib/ai/suggest.ts` listModels plus the tiny chat; respect
    the existing rate limit) and auto-save (`lib/ai/vault.ts` `saveAiKey`) only when the test passes.
  - Clear errors: wrong key, quota exceeded, network.
  - The key is never shown again and never logged.
- **Where it appears:** the `AiSuggestionsPanel` no-key state, replacing the "Add a key in Profile" link, and
  Profile → AI assistant, where the advanced provider/model choice stays under "More options".

### 2. Text size
- **Migration:** `users.text_size` (`s|m|l`, default `m`) and `users.code_zoom` (e.g. 90–160 %, default 100).
- **Mirroring:** both values are mirrored into a cookie and localStorage, so a pre-paint script can apply them before
  first paint. Copy the `THEME_SCRIPT` pattern (`components/theme/*`, nonce in `app/layout.tsx`); it sets
  `html[data-text="s|m|l"]` and `--code-zoom`.
- **Root font size:** `globals.css` currently has `html { font-size: 16px }`. Replace it with presets, e.g. S = 15px,
  M = 16px, L = 18px; verify nothing overflows at L, at 1440 and at 390.
- **Code zoom:**
  - Applied in `CodeViewer.tsx` and `CopyCodeViewer.tsx` (now `text-[0.78rem] leading-5`).
  - `LINE_HEIGHT = 20` in `components/similarity/code-lines.ts`, which `CompareView.tsx` also uses, must become
    zoom-aware: jump-to-line, highlighted copy regions and scroll sync have to stay correct at every zoom.
  - Controls: a small "A− A A+" in the code viewer toolbar. Keyboard: Ctrl/Cmd + `=` / `-` inside the viewer only.
- **App-size controls:** Profile → Appearance (Small / Medium / Large), plus a quick toggle in the top bar user menu.
  Saved to the user on change.

## Tests
- **Unit:**
  - `detectProvider` table;
  - auto-save only after a successful test;
  - line-height maths at each zoom;
  - pre-paint script output for each preset.
- **e2e:**
  - no flash of the wrong size on load;
  - Large persists after re-login in a new context;
  - jump-to-line and the compare view stay aligned at 150 % zoom;
  - pasting a fake Gemini key (mocked test endpoint) saves it.
- **Screens** at 1440 and 390, light and dark: the grading page with QuickKeySetup, and the app at S/M/L.

## Definition of Done
- In `apps/web`: lint (0 warnings), `npm run typecheck`, `npm test`, `npm run test:clock`, build, test:e2e (both
  configs).
- From the repo root: `npm run test:deploy`.
- Run a security-reviewer pass (key handling) and fix what it finds.
- Reply to the supervisor with the PR number, head sha, command tails, findings and screenshot paths.
