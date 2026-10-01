"use client";

import { BellRing } from "lucide-react";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";

/** "Remind me": the reviewer mails themselves how many grades wait (no scheduler — it is a button). */
export function RemindMeButton({ courseId, action }: { courseId: number; action: (courseId: number) => Promise<{ error?: string; message?: string }> }) {
  const [pending, start] = useTransition();
  const [text, setText] = useState<{ error?: string; message?: string } | null>(null);
  return (
    <span className="inline-flex items-center gap-2">
      <Button size="sm" variant="outline" disabled={pending} data-testid="remind-me" onClick={() => start(async () => setText(await action(courseId)))}>
        <BellRing aria-hidden /> Remind me
      </Button>
      {text && (
        <span role={text.error ? "alert" : "status"} className={text.error ? "text-xs text-danger" : "text-xs text-ink-2"}>
          {text.error ?? text.message}
        </span>
      )}
    </span>
  );
}
