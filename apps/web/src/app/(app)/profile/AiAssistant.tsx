"use client";

import { Check, ExternalLink, Sparkles, Trash2 } from "lucide-react";
import { type FormEvent, startTransition, useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { QuickKeySetup } from "@/components/ai/QuickKeySetup";
import { type AiKeyTestState, type AiSaveState, deleteAiKeyAction, saveAiKeyAction, setAiModelAction, testAiKeyAction } from "./actions";

export interface PresetView {
  id: string;
  label: string;
  keyUrl: string | null;
  keyHint: string;
  defaultModel: string | null;
  needsBaseUrl: boolean;
  disabled: boolean;
  note?: string;
}

export interface SavedKeyView {
  provider: string;
  label: string;
  model: string | null;
  baseUrl: string | null;
}

export interface UsageView {
  requests: number;
  last24h: number;
  promptTokens: number;
  completionTokens: number;
}

/**
 * Profile → AI assistant: the one-step Gemini setup first; "More options" keeps the guided "pick a provider → paste →
 * test → pick a model → save" for other providers and custom servers. The key is sent to the server
 * once and never comes back: saved keys are listed by provider and model only.
 */
export function AiAssistant({ presets, saved, usage, courseDefault }: { presets: PresetView[]; saved: SavedKeyView[]; usage: UsageView; courseDefault: { provider: string | null; model: string | null } }) {
  const firstFree = presets.find((p) => !p.disabled)!;
  const [provider, setProvider] = useState(firstFree.id);
  const preset = presets.find((p) => p.id === provider)!;
  const [apiKey, setApiKey] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [model, setModel] = useState("");
  const [test, runTest, testing] = useActionState<AiKeyTestState, FormData>(testAiKeyAction, {});
  const [save, runSave, saving] = useActionState<AiSaveState, FormData>(async (prev, fd) => {
    const r = await saveAiKeyAction(prev, fd);
    if (r.saved) setApiKey("");
    return r;
  }, {});
  // S31: a model list belongs to the provider it was loaded for — never offer one provider's models for another.
  const models = test.provider === provider ? (test.models ?? []) : [];
  const tested = test.provider === provider ? test.model : undefined;
  // S34: no `action` prop — React 19 resets a form after its action, and the reset put the Provider list back on its
  // first option while the state kept the picked one, so "Save" sent an OpenAI key as Gemini. Submit by hand instead.
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    // saving needs the Save button itself: a browser that can't name the submitter only tests
    const intent = (e.nativeEvent as SubmitEvent).submitter?.getAttribute("data-intent");
    const fd = new FormData(e.currentTarget);
    startTransition(() => (intent === "save" ? runSave(fd) : runTest(fd)));
  };

  return (
    <section id="ai" aria-labelledby="ai-title" className="grid max-w-xl gap-4 rounded-[var(--panel-radius)] border border-rule p-4" data-testid="ai-assistant">
      <div>
        <h2 id="ai-title" className="flex items-center gap-2 text-sm font-semibold">
          <Sparkles className="size-4 text-accent" aria-hidden /> AI assistant
        </h2>
        <p className="mt-1 text-[0.8125rem] text-ink-2">
          Optional. Add your own free AI key to get suggestions for the grading-sheet rows that need you — suggestions only, you decide.
        </p>
        {courseDefault.provider && (
          <p className="mt-1 text-xs text-ink-3">
            Course default: {presets.find((p) => p.id === courseDefault.provider)?.label ?? courseDefault.provider}
            {courseDefault.model ? ` · ${courseDefault.model}` : ""}
          </p>
        )}
      </div>

      {saved.length > 0 && (
        <ul className="grid gap-2" aria-label="Saved keys" data-testid="ai-saved-keys">
          {saved.map((k) => (
            <SavedKey key={k.provider} saved={k} />
          ))}
        </ul>
      )}

      <QuickKeySetup />

      <details className="group rounded-[var(--p-radius-1)] border border-rule" data-testid="ai-more-options">
        <summary className="cursor-pointer px-3 py-2 text-[0.8125rem] font-medium text-ink-2 select-none hover:text-ink">More options — another provider, a custom server or a specific model</summary>
        <form method="post" onSubmit={submit} className="grid gap-3 border-t border-rule p-3" data-testid="ai-add-key">
          <fieldset className="grid gap-1.5">
            <Label htmlFor="ai-provider">1. Provider</Label>
            <NativeSelect id="ai-provider" name="provider" value={provider} onChange={(e) => {
                setProvider(e.target.value);
                setModel("");
              }} className="w-full max-w-64">
              {presets.map((p) => (
                <option key={p.id} value={p.id} disabled={p.disabled}>
                  {p.label}
                  {p.disabled ? " — coming later" : ""}
                </option>
              ))}
            </NativeSelect>
            {presets.filter((p) => p.disabled).map((p) => (
              <p key={p.id} className="text-xs text-ink-3" data-testid="ai-chatgpt-plan-note">
                {p.label}: {p.note}
              </p>
            ))}
          </fieldset>
          <div className="grid gap-1 text-xs text-ink-2" data-testid="ai-key-help">
            <span className="font-medium">2. Get a key</span>
            <span>{preset.keyHint}</span>
            {preset.keyUrl && (
              <a href={preset.keyUrl} target="_blank" rel="noopener noreferrer" className="inline-flex w-fit items-center gap-1 font-medium text-accent hover:underline">
                Open the key page <ExternalLink className="size-3" aria-hidden />
                <span className="sr-only">(opens in a new tab)</span>
              </a>
            )}
          </div>
          {preset.needsBaseUrl && (
            <div className="grid gap-1.5">
              <Label htmlFor="ai-base-url">Base URL</Label>
              <Input id="ai-base-url" name="baseUrl" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://llm.example.org/v1" autoComplete="off" />
            </div>
          )}
          <div className="grid gap-1.5">
            <Label htmlFor="ai-key">3. Paste the key</Label>
            <Input id="ai-key" name="apiKey" type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} autoComplete="off" spellCheck={false} placeholder="Paste here — it is not shown again" className="font-mono" />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="ai-model">4. Model</Label>
            {models.length > 0 ? (
              <NativeSelect id="ai-model" name="model" value={model || (tested && models.includes(tested) ? tested : models.includes(preset.defaultModel ?? "") ? (preset.defaultModel ?? "") : models[0])} onChange={(e) => setModel(e.target.value)} data-testid="ai-model-select">
                {models.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </NativeSelect>
            ) : (
              <Input id="ai-model" name="model" value={model} onChange={(e) => setModel(e.target.value)} placeholder={preset.defaultModel ?? "model name"} autoComplete="off" />
            )}
            <p className="text-xs text-ink-3">Test the key to load the provider&apos;s model list; leave the model empty to use the default.</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" data-intent="test" variant="outline" disabled={testing || apiKey.length === 0} data-testid="ai-test-key">
              {testing ? "Testing…" : "Test key"}
            </Button>
            <Button type="submit" data-intent="save" disabled={saving || apiKey.length === 0} data-testid="ai-save-key">
              Save key
            </Button>
          </div>
          {test.ok && test.provider === provider && (
            <p role="status" className="flex items-center gap-1 text-[0.8125rem] text-pass" data-testid="ai-test-ok">
              <Check className="size-4" aria-hidden /> The key works ({test.model}){models.length ? ` — ${models.length} models available` : ""}.
            </p>
          )}
          {test.error && (
            <p role="alert" className="text-[0.8125rem] text-danger" data-testid="ai-test-error">
              {test.error}
            </p>
          )}
          {save.error && (
            <p role="alert" className="text-[0.8125rem] text-danger">
              {save.error}
            </p>
          )}
          {save.saved && (
            <p role="status" className="text-[0.8125rem] text-pass" data-testid="ai-saved">
              Key saved.
            </p>
          )}
        </form>
      </details>

      <p className="text-xs text-ink-3" data-testid="ai-usage">
        Your usage here: {usage.requests} suggestion request{usage.requests === 1 ? "" : "s"} ({usage.last24h} in the last 24 h) · {usage.promptTokens.toLocaleString("en")} tokens in,{" "}
        {usage.completionTokens.toLocaleString("en")} out. Your provider&apos;s own free limits apply.
      </p>
    </section>
  );
}

function SavedKey({ saved }: { saved: SavedKeyView }) {
  const [state, run, pending] = useActionState<AiSaveState, FormData>(setAiModelAction, {});
  return (
    <li className="grid gap-1.5 rounded-[var(--p-radius-1)] border border-rule bg-sunken/40 px-3 py-2 text-[0.8125rem]" data-testid="ai-saved-key">
      <div className="flex flex-wrap items-center gap-2">
        <Check className="size-4 text-pass" aria-hidden />
        <strong>{saved.label}</strong>
        <span className="text-ink-2">key saved</span>
        {saved.baseUrl && <span className="font-mono text-xs text-ink-3">{saved.baseUrl}</span>}
        <form action={deleteAiKeyAction} className="ml-auto">
          <input type="hidden" name="provider" value={saved.provider} />
          <Button size="xs" variant="ghost" aria-label={`Delete the ${saved.label} key`}>
            <Trash2 aria-hidden /> Delete
          </Button>
        </form>
      </div>
      <form action={run} className="flex flex-wrap items-center gap-2">
        <input type="hidden" name="provider" value={saved.provider} />
        <Label htmlFor={`model-${saved.provider}`} className="text-xs text-ink-2">
          Model
        </Label>
        <Input id={`model-${saved.provider}`} name="model" defaultValue={saved.model ?? ""} placeholder="default" className="h-7 w-56 text-xs" autoComplete="off" />
        <Button size="xs" variant="outline" disabled={pending}>
          Save model
        </Button>
        {state.saved && <span className="text-xs text-pass">Saved.</span>}
        {state.error && <span className="text-xs text-danger">{state.error}</span>}
      </form>
    </li>
  );
}
