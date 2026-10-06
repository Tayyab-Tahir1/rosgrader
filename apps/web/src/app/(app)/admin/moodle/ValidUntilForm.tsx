"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { setValidUntilAction, type ValidUntilState } from "./actions";

/** Correct the estimate with the date Moodle itself shows for the key. */
export function ValidUntilForm({ current, estimated }: { current: string; estimated: boolean }) {
  const [state, action, pending] = useActionState<ValidUntilState, FormData>(setValidUntilAction, {});
  return (
    <form action={action} className="grid max-w-md gap-1.5" aria-label="Moodle key expiry">
      <Label htmlFor="validUntil">Valid until — optional, only if your Moodle shows it under Preferences → Security keys</Label>
      <div className="flex flex-wrap gap-2">
        <Input id="validUntil" name="validUntil" type="date" defaultValue={estimated ? "" : current} required className="w-44" />
        <Button type="submit" name="intent" value="date" size="sm" variant="outline" disabled={pending}>
          Save date
        </Button>
        {!estimated && (
          <Button type="submit" name="intent" value="estimate" size="sm" variant="ghost" disabled={pending} formNoValidate>
            Use the estimate
          </Button>
        )}
      </div>
      {state.error && (
        <p role="alert" className="text-[0.8125rem] text-danger">
          {state.error}
        </p>
      )}
      {state.saved && (
        <p role="status" className="text-[0.8125rem] text-pass">
          Saved.
        </p>
      )}
    </form>
  );
}
