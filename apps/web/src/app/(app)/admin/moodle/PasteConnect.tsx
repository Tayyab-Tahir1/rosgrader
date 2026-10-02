"use client";

import { Check, Copy, Link2 } from "lucide-react";
import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { connectByPasteAction, type PasteState } from "./actions";

/** "Copy this link": for admins who want to open it in another browser or profile, where they are signed in to Moodle. */
function CopyLink({ url }: { url: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={() =>
        navigator.clipboard
          ?.writeText(url)
          .then(() => setCopied(true))
          .catch(() => setCopied(false))
      }
    >
      {copied ? <Check aria-hidden /> : <Copy aria-hidden />} {copied ? "Copied" : "Copy this link"}
    </Button>
  );
}

export function PasteConnect({ launch, hidden }: { launch: string; hidden: Record<string, string> }) {
  const [state, action, pending] = useActionState<PasteState, FormData>(connectByPasteAction, {});
  return (
    <div className="grid gap-4">
      <ol className="grid list-decimal gap-2.5 pl-5 text-[0.8125rem]">
        <li>
          <span className="flex flex-wrap items-center gap-2">
            <a href={launch} target="_blank" rel="noreferrer noopener" className="font-medium text-accent hover:underline" data-testid="moodle-launch-link">
              Open this Moodle link
            </a>
            <span className="text-ink-3">or</span>
            <CopyLink url={launch} />
          </span>
          <span className="mt-1 block text-ink-2">Sign in to Moodle with your own Uni-ID if it asks (passkeys and Authenticator work there).</span>
        </li>
        <li>Your browser then tries to open the Moodle app. Cancel that prompt; you don&apos;t need the app.</li>
        <li>
          Copy the link that starts with <code className="font-mono text-xs">moodlemobile://token=</code>. In Chrome or Edge: F12 → <em>Console</em>, the line
          &ldquo;Failed to launch &lsquo;moodlemobile://…&rsquo;&rdquo;. In any browser: F12 → <em>Network</em> → <code className="font-mono text-xs">launch.php</code> →
          response header <em>Location</em>.
        </li>
        <li>Paste it below within 15 minutes. It works like a password for your Moodle account: paste it only here.</li>
      </ol>
      <form action={action} className="grid gap-3" aria-label="Connect Moodle with a pasted link">
        {Object.entries(hidden).map(([name, value]) => (
          <input key={name} type="hidden" name={name} value={value} />
        ))}
        <div className="grid gap-1.5">
          <Label htmlFor="moodle-link">Moodle token link</Label>
          <Textarea id="moodle-link" name="link" required rows={3} spellCheck={false} autoComplete="off" placeholder="moodlemobile://token=…" className="font-mono text-xs" />
        </div>
        {state.error && (
          <p role="alert" className="text-[0.8125rem] text-fail">
            {state.error}
          </p>
        )}
        <Button type="submit" disabled={pending} className="justify-self-start">
          <Link2 aria-hidden /> Connect Moodle
        </Button>
      </form>
    </div>
  );
}
