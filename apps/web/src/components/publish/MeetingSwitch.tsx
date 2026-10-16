"use client";

import { CalendarCheck } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { NativeSelect } from "@/components/ui/native-select";
import { Switch } from "@/components/ui/switch";

type Result = Promise<{ ok?: true; error?: string }>;
type Action = (courseId: number, on: boolean) => Result;
type MinAction = (courseId: number, min: number | null) => Result;

/**
 * S46: "Only students who attended a TA meeting" on Review → Publish, with the lowest TA rating they need; both saved
 * for the course and enforced by the server.
 */
export function MeetingSwitch({ courseId, on, min, disabled, action, minAction }: { courseId: number; on: boolean; min: number | null; disabled: boolean; action: Action; minAction: MinAction }) {
  const id = useId();
  const router = useRouter();
  const [checked, setChecked] = useState(on);
  const [minimum, setMinimum] = useState(min === null ? "" : String(min));
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="meeting-switch">
      <Switch
        id={id}
        checked={checked}
        disabled={disabled || pending}
        aria-describedby={`${id}-hint`}
        onCheckedChange={(next) => {
          setChecked(next);
          setError(null);
          start(async () => {
            const r = await action(courseId, next);
            if (r.error) {
              setChecked(!next);
              setError(r.error);
              return;
            }
            router.refresh();
          });
        }}
      />
      <label htmlFor={id} className="flex cursor-pointer items-center gap-1.5 text-[0.8125rem] font-medium">
        <CalendarCheck className="size-4 text-meeting" aria-hidden /> Only students who attended a TA meeting
      </label>
      <label className="flex items-center gap-1.5 text-xs text-ink-2">
        with a TA rating of at least
        <NativeSelect
          aria-label="Minimum TA rating"
          data-testid="meeting-min-score"
          value={minimum}
          disabled={disabled || pending}
          className="h-7 w-24 py-0 text-xs"
          onChange={(e) => {
            const next = e.target.value;
            const before = minimum;
            setMinimum(next);
            setError(null);
            start(async () => {
              const r = await minAction(courseId, next === "" ? null : Number(next));
              if (r.error) {
                setMinimum(before);
                setError(r.error);
                return;
              }
              router.refresh();
            });
          }}
        >
          <option value="">any rating</option>
          {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => (
            <option key={n} value={n}>
              {n}/10
            </option>
          ))}
        </NativeSelect>
      </label>
      <span id={`${id}-hint`} className="text-xs text-ink-3">
        {checked
          ? `On: students without an attended meeting for this task${minimum ? `, or rated below ${minimum}/10 (or not rated),` : ""} are held.`
          : "Off: everyone approved can be published; students who would be held are flagged red."}
      </span>
      {error && (
        <span role="alert" className="text-xs text-danger">
          {error}
        </span>
      )}
    </div>
  );
}
