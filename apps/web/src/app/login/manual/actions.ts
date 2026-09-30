"use server";

import { redirect } from "next/navigation";
import { safeNext } from "@/lib/auth/redirect";
import { moodleUrl } from "@/lib/auth/uniid/config";
import { finishUniIdLogin } from "@/lib/auth/uniid/finish";
import { verifyManualLink } from "@/lib/auth/uniid/manual";
import { MoodleIdentityError, resolveMoodleIdentity } from "@/lib/auth/uniid/moodle-identity";
import { manualLoginEnabled } from "@/lib/auth/uniid/settings";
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
};

/** Manual fallback: verify the pasted `moodlemobile://token=…` link, then the same gate as the relay sign-in. */
export async function manualLogin(_prev: ManualLoginState, formData: FormData): Promise<ManualLoginState> {
  if (!manualLoginEnabled(getDb())) return { error: "Manual sign-in is turned off on this server." };
  const wwwroot = moodleUrl();
  const checked = verifyManualLink(
    {
      pasted: String(formData.get("link") ?? ""),
      passport: String(formData.get("passport") ?? ""),
      expiresAt: Number(formData.get("expiresAt")),
      signature: String(formData.get("signature") ?? ""),
    },
    wwwroot,
  );
  if (!checked.ok) return { error: ERRORS[checked.error] };
  let resolved;
  try {
    resolved = await resolveMoodleIdentity(checked.token.token, { baseUrl: wwwroot });
  } catch (error) {
    return { error: error instanceof MoodleIdentityError && error.code === "invalid_token" ? ERRORS.invalid_token : ERRORS.identity };
  }
  const invite = String(formData.get("invite") ?? "") || null;
  const outcome = await finishUniIdLogin(resolved, invite, safeNext(formData.get("next")));
  redirect(outcome.redirect);
}
