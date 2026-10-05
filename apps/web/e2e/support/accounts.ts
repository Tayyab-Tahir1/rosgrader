import { type Browser, expect, type Page } from "@playwright/test";
import { eq } from "drizzle-orm";
import { totpCode } from "@/lib/auth/totp/totp";
import { mailOutbox } from "@/lib/db/schema";
import { newContext } from "./contexts";
import { e2eDb } from "./seed";

/** S33 password sign-in for the specs: accept an invite, sign in with a password (+ code), read the captured mail. */

/** A password every spec may use: long enough for the policy, unrelated to any synthetic email or name. */
export const E2E_PASSWORD = "violet harbour lantern 42";

/** The `nth` captured mail to `to` (of one template, when given): its subject and plain-text body (dev transport only). */
export async function capturedMail(to: string, nth = 0, template?: string): Promise<{ subject: string; text: string }> {
  let found: { subject: string; text: string } | undefined;
  await expect
    .poll(
      () => {
        const rows = e2eDb().select().from(mailOutbox).where(eq(mailOutbox.toAddress, to)).orderBy(mailOutbox.id).all().filter((r) => !template || r.template === template);
        const row = rows[nth];
        if (row?.status === "sent" && row.devMessage) found = JSON.parse(row.devMessage);
        return Boolean(found);
      },
      { timeout: 20_000 },
    )
    .toBe(true);
  return found!;
}

/** How many mails of a template went to `to` so far (any status). */
export function mailCount(to: string, template: string): number {
  return e2eDb().select().from(mailOutbox).where(eq(mailOutbox.toAddress, to)).all().filter((r) => r.template === template).length;
}

/** The server-relative path of the first `/invite/…` or `/password/…` link in a mail body. */
function pathIn(text: string, kind: "invite" | "password"): string {
  const match = text.match(new RegExp(`https?://\\S+(/${kind}/[\\w-]+)`));
  if (!match) throw new Error(`no /${kind}/ link in the mail`);
  return match[1];
}

export async function inviteLinkFromMail(email: string, nth = 0): Promise<string> {
  return pathIn((await capturedMail(email, nth, "invite")).text, "invite");
}

export async function passwordLinkFromMail(email: string, nth = 0): Promise<string> {
  return pathIn((await capturedMail(email, nth, "password_link")).text, "password");
}

const STEP_MS = 30_000;
const usedSteps = new Map<string, number>();

/**
 * A code for an authenticator key as the page shows it ("ABCD EFGH …") that the server will take: never a step this
 * run already used (the server refuses a reused step). When the current step is used, the next one's code (the server
 * accepts ±1 step); it sleeps only within 3 s of a step boundary, or when both steps are used.
 */
export async function totpFromKey(key: string): Promise<string> {
  const secret = key.replace(/\s/g, "").toUpperCase();
  for (;;) {
    const now = Date.now();
    const step = Math.floor(now / STEP_MS);
    const left = (step + 1) * STEP_MS - now;
    const used = usedSteps.get(secret) ?? -1;
    if (left >= 3_000) {
      const pick = used < step ? step : used < step + 1 ? step + 1 : null;
      if (pick !== null) {
        usedSteps.set(secret, pick);
        return totpCode(secret, new Date(pick * STEP_MS));
      }
    }
    await new Promise((resolve) => setTimeout(resolve, left + 250));
  }
}

/** A new browser context (its own client address) signed in through the dev sign-in as the bootstrap admin. */
export async function devAdmin(browser: Browser): Promise<Page> {
  const page = await (await newContext(browser)).newPage();
  await page.goto("/login");
  await page.getByRole("button", { name: /Admin Bootstrap/ }).click();
  await expect(page).toHaveURL(/\/admin\/overview$/);
  return page;
}

/** Open an invite link, fill the accept form and land on /welcome. */
export async function acceptInvite(page: Page, link: string, { name, password = E2E_PASSWORD }: { name: string; password?: string }): Promise<void> {
  await page.goto(link);
  await page.getByLabel("Full name").fill(name);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByLabel("Confirm password").fill(password);
  await page.getByRole("button", { name: "Create account and sign in" }).click();
  await expect(page).toHaveURL(/\/welcome$/);
}

/** /welcome → "Skip for now" → the person's home. */
export async function skipWelcome(page: Page): Promise<void> {
  await page.getByTestId("welcome-continue").click();
  await expect(page).not.toHaveURL(/\/welcome/);
}

/** Sign in on /login with email (or username) + password, and the authenticator code when `key` is given. */
export async function passwordSignIn(page: Page, email: string, password = E2E_PASSWORD, key?: string): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("form", { name: "Sign in" }).getByRole("button", { name: "Sign in" }).click();
  if (key) {
    const code = page.getByLabel("6-digit code from your authenticator app");
    await expect(code).toBeFocused();
    await code.fill(await totpFromKey(key));
    await page.getByRole("button", { name: "Verify" }).click();
  }
  await expect(page).not.toHaveURL(/\/login/);
}

/** Admin → Users → Invite with an email (both modes need one). Returns the one-time link (copy mode) or null (emailed). */
export async function inviteByEmail(admin: Page, opts: { email: string; role?: "Grader" | "Admin"; mode?: "email" | "link"; pendingName?: string }): Promise<string | null> {
  await admin.goto("/admin/users");
  await admin.getByRole("button", { name: "Invite" }).click();
  await admin.getByRole("radio", { name: new RegExp(opts.role ?? "Grader") }).check();
  if (opts.mode === "link") await admin.getByRole("radio", { name: /send the link myself/ }).check();
  await admin.getByLabel(/Their email/).fill(opts.email);
  if (opts.pendingName) await admin.getByLabel(/This person is/).selectOption({ label: opts.pendingName });
  const role = (opts.role ?? "Grader").toLowerCase();
  if (opts.mode === "link") {
    await admin.getByRole("button", { name: `Create ${role} invite link` }).click();
    const link = await admin.getByTestId("invite-link").inputValue();
    await admin.keyboard.press("Escape");
    return `/invite/${link.split("/invite/")[1]}`;
  }
  await admin.getByRole("button", { name: `Send ${role} invitation` }).click();
  await expect(admin.getByTestId("invite-emailed")).toContainText(opts.email);
  await admin.keyboard.press("Escape");
  return null;
}
