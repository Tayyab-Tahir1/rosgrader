"use client";

import { createPortal } from "react-dom";

/** Covers the whole app the moment sign-out starts, so nothing signed-in stays visible while the request runs. */
export function SigningOutCover() {
  return createPortal(
    <div role="status" aria-live="polite" className="fixed inset-0 z-[100] grid place-items-center bg-bg text-[0.9375rem] text-ink-2" data-testid="signing-out">
      Signing out…
    </div>,
    document.body,
  );
}
