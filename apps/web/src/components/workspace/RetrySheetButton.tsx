"use client";

import { RefreshCw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";

/** Sends (or, for an ambiguous failure, first looks for) a grade's responses-sheet row; the grade itself is already saved. */
export function RetrySheetButton({ action, label = "Retry sheet" }: { action: () => Promise<{ ok?: boolean; error?: string }>; label?: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <span className="inline-flex items-center gap-2">
      <Button
        size="xs"
        variant="outline"
        disabled={pending}
        data-testid="retry-sheet"
        onClick={() =>
          startTransition(async () => {
            setError(null);
            const r = await action();
            if (!r.ok) setError(r.error ?? "Could not send the row");
            router.refresh();
          })
        }
      >
        <RefreshCw aria-hidden className={pending ? "animate-spin" : undefined} /> {pending ? "Working…" : label}
      </Button>
      {error && (
        <span role="alert" className="text-danger">
          {error}
        </span>
      )}
    </span>
  );
}
