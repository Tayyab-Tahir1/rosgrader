"use client";

import { RefreshCw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";

/** Sends a grade whose responses-sheet row failed (or got stuck) again; the grade itself is already saved. */
export function RetrySheetButton({ action }: { action: () => Promise<{ ok?: boolean; error?: string }> }) {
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
        <RefreshCw aria-hidden className={pending ? "animate-spin" : undefined} /> {pending ? "Sending…" : "Retry sheet"}
      </Button>
      {error && (
        <span role="alert" className="text-danger">
          {error}
        </span>
      )}
    </span>
  );
}
