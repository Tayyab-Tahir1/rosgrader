"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";

interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

type Hint = { kind: "prompt"; event: InstallPromptEvent } | { kind: "ios" } | null;

const isStandalone = () =>
  window.matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;

/** iPhone/iPad Safari: no install prompt, only Share → Add to Home Screen. */
const isIosSafari = () => /iP(hone|ad|od)/.test(navigator.userAgent) && /Safari/.test(navigator.userAgent) && !/CriOS|FxiOS|EdgiOS/.test(navigator.userAgent);

/**
 * Registers the service worker (static assets only, public/sw.js) and offers "Install ROSGrader" — only when the
 * browser supports installing and the app is not already installed. With `signedOut`, it first tells the worker to
 * drop its cache (pages are never cached: they are no-store; the worker only keeps static assets).
 */
export function InstallHint({ signedOut = false }: { signedOut?: boolean }) {
  const [hint, setHint] = useState<Hint>(null);

  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    if (signedOut) {
      navigator.serviceWorker.controller?.postMessage("clear");
      if ("caches" in window) void caches.keys().then((keys) => Promise.all(keys.map((k) => caches.delete(k))));
    }
    navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => undefined);
    if (isStandalone()) return;
    const onPrompt = (e: Event) => {
      e.preventDefault();
      setHint({ kind: "prompt", event: e as InstallPromptEvent });
    };
    const onInstalled = () => setHint(null);
    window.addEventListener("beforeinstallprompt", onPrompt);
    window.addEventListener("appinstalled", onInstalled);
    // after hydration (the server renders no hint)
    const ios = isIosSafari() ? window.setTimeout(() => setHint({ kind: "ios" }), 0) : undefined;
    return () => {
      window.clearTimeout(ios);
      window.removeEventListener("beforeinstallprompt", onPrompt);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, [signedOut]);

  if (!hint) return null;
  return (
    <aside data-testid="install-hint" className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-[var(--panel-radius)] border border-rule bg-sunken px-3 py-2 text-[0.8125rem]">
      {hint.kind === "prompt" ? (
        <>
          <span>Open ROSGrader from its own icon, like an app.</span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={async () => {
              await hint.event.prompt();
              await hint.event.userChoice;
              setHint(null);
            }}
          >
            Install ROSGrader
          </Button>
        </>
      ) : (
        <span>
          To install ROSGrader, tap <strong>Share</strong>, then <strong>Add to Home Screen</strong>.
        </span>
      )}
    </aside>
  );
}
