import { ArrowUpRight, CircleAlert } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { AuthFrame } from "@/components/auth/AuthFrame";
import { safeNext } from "@/lib/auth/redirect";
import { getCurrentUser, homeFor } from "@/lib/auth/server";
import { moodleUrl } from "@/lib/auth/uniid/config";
import { launchUrl, newPassport, signPassport } from "@/lib/auth/uniid/launch-token";
import { manualLoginEnabled } from "@/lib/auth/uniid/settings";
import { taltechSignInEnabled } from "@/lib/auth/taltech";
import { getDb } from "@/lib/db/db";
import { ManualForm } from "./ManualForm";

export const metadata: Metadata = { title: "Sign in with a Moodle token" };

const FORM_TTL_MS = 15 * 60 * 1000;

export default async function ManualLoginPage({ searchParams }: PageProps<"/login/manual">) {
  if (!taltechSignInEnabled()) redirect("/login");
  const params = await searchParams;
  const invite = typeof params.invite === "string" && /^[\w-]{20,100}$/.test(params.invite) ? params.invite : "";
  const next = safeNext(params.next) ?? "";
  const user = await getCurrentUser();
  if (user && !invite) redirect(next || homeFor(user));
  if (!manualLoginEnabled(getDb())) {
    return (
      <AuthFrame>
        <div className="rounded-[var(--panel-radius)] border border-rule bg-surface p-6">
          <CircleAlert className="size-5 text-warn" aria-hidden />
          <h1 className="mt-3 text-xl font-semibold">Manual sign-in is turned off</h1>
          <p className="mt-1 text-[0.8125rem] text-ink-2">Use the normal Uni-ID sign-in, or ask an admin to enable this fallback.</p>
          <Link href="/login" className="mt-4 inline-block text-[0.8125rem] font-medium text-accent hover:underline">
            Back to sign in
          </Link>
        </div>
      </AuthFrame>
    );
  }
  const passport = newPassport();
  // eslint-disable-next-line react-hooks/purity -- a fresh expiry per request is the point (dynamic page).
  const expiresAt = Date.now() + FORM_TTL_MS;
  const url = launchUrl(moodleUrl(), passport);
  return (
    <AuthFrame>
      <div className="rounded-[var(--panel-radius)] border border-rule bg-surface p-6">
        <h1 className="text-xl font-semibold tracking-[-0.01em]">Sign in with a Moodle token link</h1>
        <p className="mt-1 text-[0.8125rem] text-ink-2">
          A fallback for when the normal Uni-ID sign-in can&apos;t get through. You sign in to Moodle yourself, and hand
          ROSGrader the key Moodle gives its mobile app.
        </p>
        <ol className="mt-4 grid list-decimal gap-2 pl-5 text-[0.8125rem]">
          <li>
            <a href={url} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 font-medium text-accent hover:underline">
              Open this Moodle link <ArrowUpRight className="size-3.5" aria-hidden />
            </a>{" "}
            and sign in with Uni-ID if Moodle asks.
          </li>
          <li>Your browser then tries to open the Moodle app. Cancel that prompt (you don&apos;t need the app).</li>
          <li>
            Copy the link that starts with <code className="font-mono text-xs">moodlemobile://token=</code>: in Chrome or Edge press
            F12 → <em>Console</em> (&ldquo;Failed to launch &lsquo;moodlemobile://…&rsquo;&rdquo;); in any browser, F12 →{" "}
            <em>Network</em> → <code className="font-mono text-xs">launch.php</code> → response header <em>Location</em>.
          </li>
          <li>Paste it below within 15 minutes. It works like a password for your Moodle account: paste it only here.</li>
        </ol>
        <div className="mt-4 border-t border-rule pt-4">
          <ManualForm hidden={{ passport, expiresAt: String(expiresAt), signature: signPassport(passport, expiresAt), invite, next }} />
        </div>
        <Link href={`/login${invite ? `?invite=${encodeURIComponent(invite)}` : ""}`} className="mt-4 inline-block text-[0.8125rem] font-medium text-accent hover:underline">
          Back to the normal sign-in
        </Link>
      </div>
    </AuthFrame>
  );
}
