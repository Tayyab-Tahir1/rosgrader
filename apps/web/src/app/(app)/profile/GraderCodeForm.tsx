"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { type ProfileState, saveGraderCode } from "./actions";

export function GraderCodeForm({ current }: { current: string | null }) {
  const [state, action, pending] = useActionState<ProfileState, FormData>(saveGraderCode, {});
  return (
    <form action={action} className="grid max-w-sm gap-1.5">
      <Label htmlFor="graderCode">Grader code</Label>
      <p id="graderCode-help" className="text-xs text-ink-3">
        Written to the grading sheet&apos;s grader code column with every grade you save.
      </p>
      <div className="flex gap-2">
        <Input
          id="graderCode"
          name="graderCode"
          defaultValue={current ?? ""}
          required
          maxLength={32}
          aria-describedby="graderCode-help"
          aria-invalid={state.error ? true : undefined}
          className="font-mono"
        />
        <Button type="submit" disabled={pending}>
          Save code
        </Button>
      </div>
      {state.error && (
        <p role="alert" className="text-[0.8125rem] text-danger">
          {state.error}
        </p>
      )}
      {state.saved && (
        <p role="status" className="text-[0.8125rem] text-pass">
          Grader code saved.
        </p>
      )}
    </form>
  );
}
