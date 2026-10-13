"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import type { GroupFormState } from "./actions";

/** The TA of one Moodle group, changed in place. */
export function GroupGraderForm({
  groupId,
  groupName,
  graderId,
  staff,
  action,
}: {
  groupId: number;
  groupName: string;
  graderId: number | null;
  staff: { id: number; name: string }[];
  action: (prev: GroupFormState, data: FormData) => Promise<GroupFormState>;
}) {
  const [state, formAction, pending] = useActionState(action, {});
  return (
    <form action={formAction} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="groupId" value={groupId} />
      <NativeSelect name="graderId" defaultValue={graderId === null ? "none" : String(graderId)} aria-label={`TA of ${groupName}`} className="w-56">
        <option value="none">Nobody</option>
        <option value="auto">Match automatically</option>
        {staff.map((s) => (
          <option key={s.id} value={s.id}>
            {s.name}
          </option>
        ))}
      </NativeSelect>
      <Button type="submit" variant="outline" size="sm" disabled={pending}>
        {pending ? "Saving…" : "Save"}
      </Button>
      {state.ok && (
        <span role="status" className="text-xs text-pass">
          {state.ok}
        </span>
      )}
      {state.error && (
        <span role="alert" className="text-xs text-danger">
          {state.error}
        </span>
      )}
    </form>
  );
}
