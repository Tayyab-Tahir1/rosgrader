"use client";

import { Check, ExternalLink, KeyRound, LoaderCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { useActionState, useEffect, useId, useRef, useState } from "react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { cn } from "@/lib/utils";
import { type QuickKeyState, quickSetupAiKeyAction } from "./actions";

export const GEMINI_KEY_URL = "https://aistudio.google.com/apikey";
const PICKABLE = [
  { id: "gemini", label: "Google Gemini" },
  { id: "groq", label: "Groq" },
  { id: "openrouter", label: "OpenRouter" },
  { id: "openai", label: "OpenAI" },
];

/**
 * One-step AI key setup (Gemini's free tier recommended): get the key in a new tab, paste it here, and it is checked
 * and saved on its own. The field is emptied after every attempt; the key is never shown again.
 */
export function QuickKeySetup({ compact = false, onSaved }: { compact?: boolean; onSaved?: () => void }) {
  const router = useRouter();
  const id = useId();
  const form = useRef<HTMLFormElement>(null);
  const [state, run, pending] = useActionState<QuickKeyState, FormData>(quickSetupAiKeyAction, {});
  const ok = state.ok === true;
  // kept in state: the form reset after each attempt (which empties the key) must not undo the pick
  const [provider, setProvider] = useState("");
  useEffect(() => {
    if (!ok) return;
    if (onSaved) onSaved();
    else router.refresh();
  }, [ok, state.seq, onSaved, router]);

  return (
    <div className={cn("grid gap-3", compact ? "text-xs" : "text-[0.8125rem]")} data-testid="quick-key-setup">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <a href={GEMINI_KEY_URL} target="_blank" rel="noopener noreferrer" className={cn(buttonVariants({ size: compact ? "sm" : "default" }), "h-auto min-h-8 max-w-full shrink gap-1.5 py-1.5 text-left whitespace-normal")} data-testid="quick-key-get">
          <KeyRound aria-hidden className="size-4" /> Get your free key (Google Gemini)
          <ExternalLink aria-hidden className="size-3.5 opacity-80" />
          <span className="sr-only">(opens in a new tab)</span>
        </a>
        <ol className="grid list-inside list-decimal gap-0.5 text-ink-2 marker:text-ink-3" aria-label="Steps">
          <li>Sign in with your Google account.</li>
          <li>Choose “Create API key” and copy it.</li>
          <li>Paste it below — it is tested and saved for you.</li>
        </ol>
      </div>
      <form ref={form} action={run} className="flex flex-wrap items-center gap-2" aria-describedby={`${id}-note`}>
        <label htmlFor={`${id}-key`} className="sr-only">
          Your AI key
        </label>
        <Input
          id={`${id}-key`}
          name="apiKey"
          type="password"
          required
          autoComplete="off"
          spellCheck={false}
          placeholder="Paste your key here"
          className="h-9 w-full max-w-sm font-mono sm:w-80"
          // read-only, not disabled, while checking: the field keeps the focus
          readOnly={pending}
          data-testid="quick-key-input"
          // a paste is the whole step: submit once the pasted text is in the field
          onPaste={() => {
            if (!pending) setTimeout(() => form.current?.requestSubmit(), 0);
          }}
        />
        {state.needsProvider && (
          <NativeSelect name="provider" aria-label="Provider" value={provider} onChange={(e) => setProvider(e.target.value)} className="h-9 w-44" data-testid="quick-key-provider">
            {/* left as is, the key's prefix still decides */}
            <option value="">Which provider?</option>
            {PICKABLE.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </NativeSelect>
        )}
        <Button type="submit" variant="outline" disabled={pending} className="h-9" data-testid="quick-key-submit">
          {pending ? (
            <>
              <LoaderCircle aria-hidden className="animate-spin" /> Checking…
            </>
          ) : (
            "Check and save"
          )}
        </Button>
      </form>
      <p id={`${id}-note`} className="text-ink-3">
        Your key is stored encrypted and never shown again; admins can&apos;t see it. Names, emails and student codes are removed from everything sent.
      </p>
      <div aria-live="polite">
        {ok && (
          <p role="status" className="flex items-center gap-1 text-pass" data-testid="quick-key-ok">
            <Check aria-hidden className="size-4" /> Saved — {state.label} is ready ({state.model}).
          </p>
        )}
        {state.error && (
          <p role="alert" className="text-danger" data-testid="quick-key-error">
            {state.error}
          </p>
        )}
      </div>
    </div>
  );
}
