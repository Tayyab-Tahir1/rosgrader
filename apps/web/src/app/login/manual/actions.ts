"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { safeNext } from "@/lib/auth/redirect";
import { moodleUrl } from "@/lib/auth/uniid/config";
import { finishUniIdLogin } from "@/lib/auth/uniid/finish";
import { clientKey, manualLimiter } from "@/lib/auth/uniid/client-limit";
import { resolveManualToken } from "@/lib/auth/uniid/manual";
import { loginErrorMessage } from "@/lib/auth/uniid/messages";
import { resolveMoodleIdentity } from "@/lib/auth/uniid/moodle-identity";
import { manualLoginEnabled } from "@/lib/auth/uniid/settings";
import { taltechSignInEnabled } from "@/lib/auth/taltech";
import { getDb } from "@/lib/db/db";

export interface ManualLoginState {
  error?: string;
}

const ERRORS: Record<string, string> = {
  no_link: "Paste the whole link that starts with moodlemobile://token=",
  stale_form: "This page has expired. Reload it, open the new link and paste the result within 15 minutes.",
  site_mismatch: "That link was made for a different launch. Open the link on this page again and paste the new result.",
  malformed: "That doesn't look like a complete Moodle token link. Copy it again, without cutting it off.",
  invalid_token: "Moodle didn't accept that token. Open the link on this page again to get a fresh one.",
  identity: "Moodle didn't return your profile. Try again, or ask an admin.",
  wrong_service: "That token isn't from the Moodle app sign-in. Use the link on this page to get the right one.",
};

/** Manual fallback: verify the pasted `moodlemobile://token=…` link, then the same gate as the relay sign-in. */
export async function manualLogin(_prev: ManualLoginState, formData: FormData): Promise<ManualLoginState> {
  // the DB setting and ROSGRADER_MANUAL_LOGIN count only while the operator's TalTech sign-in flag is on
  if (!taltechSignInEnabled() || !manualLoginEnabled(getDb())) return { error: "Manual sign-in is turned off on this server." };
  const wait = manualLimiter().take(clientKey(await headers()));
  if (wait > 0) return { error: loginErrorMessage("rate_limited", wait) };
  const wwwroot = moodleUrl();
  const checked = await resolveManualToken(
    {
      pasted: String(formData.get("link") ?? ""),
      passport: String(formData.get("passport") ?? ""),
      expiresAt: Number(formData.get("expiresAt")),
      signature: String(formData.get("signature") ?? ""),
    },
    { wwwroot, resolve: (token) => resolveMoodleIdentity(token, { baseUrl: wwwroot }) },
  );
  if (!checked.ok) return { error: ERRORS[checked.error] };
  const invite = String(formData.get("invite") ?? "") || null;
  const outcome = await finishUniIdLogin(checked.resolved, { invite, next: safeNext(formData.get("next")) });
  if (!outcome.ok && outcome.code) return { error: loginErrorMessage(outcome.code) };
  redirect(outcome.redirect ?? "/not-invited");
}
