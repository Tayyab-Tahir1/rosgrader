"use client";

import { LogIn } from "lucide-react";
import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { manualLogin, type ManualLoginState } from "./actions";

export function ManualForm({ hidden }: { hidden: Record<string, string> }) {
  const [state, action, pending] = useActionState<ManualLoginState, FormData>(manualLogin, {});
  return (
    <form action={action} className="grid gap-3" aria-label="Sign in with a Moodle token link">
      {Object.entries(hidden).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      <div className="grid gap-1.5">
        <Label htmlFor="token-link">Moodle token link</Label>
        <Textarea
          id="token-link"
          name="link"
          required
          rows={3}
          spellCheck={false}
          autoComplete="off"
          placeholder="moodlemobile://token=…"
          className="font-mono text-xs"
        />
      </div>
      {state.error && (
        <p role="alert" className="text-[0.8125rem] text-fail">
          {state.error}
        </p>
      )}
      <Button type="submit" disabled={pending} className="w-full">
        <LogIn aria-hidden /> Verify and sign in
      </Button>
    </form>
  );
}
