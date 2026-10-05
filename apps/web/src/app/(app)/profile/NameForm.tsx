"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { type ProfileState, saveFullName } from "./actions";

export function NameForm({ current }: { current: string }) {
  const [state, action, pending] = useActionState<ProfileState, FormData>(saveFullName, {});
  return (
    <form action={action} className="grid max-w-sm gap-1.5">
      <Label htmlFor="fullName">Your name</Label>
      <p id="fullName-help" className="text-xs text-ink-3">
        Shown to other graders and admins.
      </p>
      <div className="flex gap-2">
        <Input id="fullName" name="fullName" defaultValue={current} autoComplete="name" required minLength={2} maxLength={100} aria-describedby="fullName-help" />
        <Button type="submit" disabled={pending}>
          Save name
        </Button>
      </div>
      {state.error && (
        <p role="alert" className="text-[0.8125rem] text-danger">
          {state.error}
        </p>
      )}
      {state.saved && (
        <p role="status" className="text-[0.8125rem] text-pass">
          Name saved.
        </p>
      )}
    </form>
  );
}
