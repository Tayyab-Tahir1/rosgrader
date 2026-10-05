"use server";

import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { actorOf, requireAdmin } from "@/lib/auth/server";
import { clientKey, manualLimiter } from "@/lib/auth/uniid/client-limit";
import { moodleUrl } from "@/lib/auth/uniid/config";
import { resolveManualToken } from "@/lib/auth/uniid/manual";
import { loginErrorMessage } from "@/lib/auth/uniid/messages";
import { resolveMoodleIdentity } from "@/lib/auth/uniid/moodle-identity";
import { getDb } from "@/lib/db/db";
import { parseTallinnDateEnd } from "@/lib/format";
import { DomainError } from "@/lib/auth/types";
import { disconnectMoodle, saveConnection, setTokenValidUntil } from "@/lib/moodle/access/connections";
import { connectErrorMessage } from "@/lib/moodle/access/messages";

export interface PasteState {
  error?: string;
}

const PASTE_ERRORS: Record<string, string> = {
  no_link: "Paste the whole link that starts with moodlemobile://token=",
  stale_form: "This page has expired. Reload it, open the new link and paste the result within 15 minutes.",
  site_mismatch: "That link was made for a different launch. Open the link on this page again and paste the new result.",
  malformed: "That doesn't look like a complete Moodle token link. Copy it again, without cutting it off.",
  invalid_token: "Moodle didn't accept that token. Open the link on this page again to get a fresh one.",
  identity: "Moodle didn't return your profile. Try again in a minute.",
  wrong_service: "That token isn't from the Moodle app sign-in. Use the link on this page to get the right one.",
};

/** Paste-a-link: the same signed passport and checks as the manual sign-in, then the same-person connection. */
export async function connectByPasteAction(_prev: PasteState, formData: FormData): Promise<PasteState> {
  const admin = await requireAdmin();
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
  if (!checked.ok) return { error: PASTE_ERRORS[checked.error] };
  const saved = saveConnection(getDb(), admin.id, checked.resolved, "paste");
  if (!saved.ok) return { error: connectErrorMessage(saved.reason, admin) };
  revalidatePath("/", "layout");
  redirect(`/admin/moodle?connected=paste${saved.sameToken ? "&same=1" : ""}`);
}

export async function disconnectAction(): Promise<void> {
  const admin = await requireAdmin();
  disconnectMoodle(getDb(), actorOf(admin));
  revalidatePath("/", "layout");
  redirect("/admin/moodle?disconnected=1");
}

export interface ValidUntilState {
  error?: string;
  saved?: boolean;
}

/** The expiry date Moodle shows for this admin's key (Preferences → Security keys); empty goes back to the estimate. */
export async function setValidUntilAction(_prev: ValidUntilState, formData: FormData): Promise<ValidUntilState> {
  const admin = await requireAdmin();
  const raw = formData.get("intent") === "estimate" ? "" : String(formData.get("validUntil") ?? "").trim();
  // the end of that day in Tallinn: Moodle shows the date the key stops working
  const validUntil = raw ? parseTallinnDateEnd(raw) : null;
  if (raw && !validUntil) return { error: "Enter the date as Moodle shows it." };
  try {
    setTokenValidUntil(getDb(), actorOf(admin), validUntil);
  } catch (error) {
    if (error instanceof DomainError) return { error: error.message };
    throw error;
  }
  revalidatePath("/", "layout");
  return { saved: true };
}
