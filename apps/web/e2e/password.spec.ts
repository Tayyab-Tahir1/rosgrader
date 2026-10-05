import { type Browser, expect, type Page, test } from "@playwright/test";
import { eq } from "drizzle-orm";
import { SESSION_COOKIE } from "@/lib/auth/cookie";
import { createSession } from "@/lib/auth/session";
import { invites, moodleConnections, users } from "@/lib/db/schema";
import {
  acceptInvite,
  devAdmin,
  E2E_PASSWORD,
  inviteByEmail,
  inviteLinkFromMail,
  passwordLinkFromMail,
  passwordSignIn,
  skipWelcome,
  totpFromKey,
} from "./support/accounts";
import { closeContexts, newContext } from "./support/contexts";
import { connectMoodle, disconnectMoodle, e2eDb } from "./support/seed";
import { BASE_URL } from "./support/servers";

/**
 * S33: people sign in with email + password, optionally with an authenticator code; invites and password links are
 * emailed (the dev transport keeps them readable: MAIL_DEV_KEEP_TOKENS=1). This run mirrors production: the TalTech
 * sign-in flag is off. Every address here is in ROSGRADER_SAFE_MAIL_TO (e2e/support/servers.ts PASSWORD_SPEC_MAIL).
 */
test.describe.configure({ mode: "serial" });
test.afterEach(closeContexts);

const NEW_PERSON = "new.person@gmail.example.test";
let twoStepKey = "";

async function fresh(browser: Browser): Promise<Page> {
  return (await newContext(browser)).newPage();
}

async function signOut(page: Page): Promise<void> {
  await page.getByRole("button", { name: /Account menu/ }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login\?signedout=1$/);
}

const userRow = (admin: Page, email: string) => admin.getByTestId(`user-row-${email}`);

test("the sign-in page offers email + password and Forgot password, and no TalTech sign-in", async ({ page }) => {
  await page.goto("/login");
  await expect(page.getByRole("form", { name: "Sign in" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Forgot password?" })).toHaveAttribute("href", "/login/forgot");
  await expect(page.getByText("Never set a password? Use Forgot password to get a link.")).toBeVisible();
  await expect(page.getByLabel("Uni-ID email")).toHaveCount(0);
  await expect(page.getByText("TalTech sign-in (emergency)")).toHaveCount(0);
  // a wrong password: one generic answer, the email stays, the password never comes back
  await page.getByLabel("Email", { exact: true }).fill("nobody@example.test");
  await page.getByLabel("Password", { exact: true }).fill("not the password at all");
  await page.getByRole("form", { name: "Sign in" }).getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("main").getByRole("alert")).toHaveText("Email or password is wrong.");
  await expect(page.getByLabel("Email", { exact: true })).toHaveValue("nobody@example.test");
  expect(await page.content()).not.toContain("not the password at all");
});

test("with the flag off, the relay refuses a person's sign-in (only Moodle connection uses it)", async ({ page }) => {
  await page.goto("/login");
  const origin = new URL(page.url()).origin;
  const refused = await page.request.post("/login/relay", { data: { email: "admin.bootstrap@example.test", password: "x".repeat(12) }, headers: { origin } });
  expect(refused.status()).toBe(404);
  expect(await refused.json()).toEqual({ error: "disabled" });
  expect((await page.request.get("/login/microsoft", { maxRedirects: 0, headers: { "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" } })).headers()["location"]).toBe("/login");
  await page.goto("/login/manual");
  await expect(page).toHaveURL(/\/login$/);
});

test("emailed invite → create password → set up two-step → sign out → sign in with password and code", async ({ browser }) => {
  // two-step codes may wait for the next 30-second step
  test.setTimeout(120_000);
  const admin = await devAdmin(browser);
  await inviteByEmail(admin, { email: NEW_PERSON });
  const link = await inviteLinkFromMail(NEW_PERSON);

  const page = await fresh(browser);
  await page.goto(link);
  await expect(page.getByText("Admin Bootstrap invited you to ROSGrader as")).toBeVisible();
  await expect(page.getByLabel("Your sign-in email")).toHaveValue(NEW_PERSON);
  await expect(page.getByRole("main")).not.toContainText("TalTech");
  // two different passwords never leave the page
  await page.getByLabel("Full name").fill("New Person");
  await page.getByLabel("Password", { exact: true }).fill(E2E_PASSWORD);
  await page.getByLabel("Confirm password", { exact: true }).fill(`${E2E_PASSWORD}x`);
  await page.getByRole("button", { name: "Create account and sign in" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "don't match" })).toBeVisible();
  await acceptInvite(page, link, { name: "New Person" });

  // /welcome: the optional authenticator, set up right away (no password asked within minutes of creating it)
  await expect(page.getByRole("heading", { name: "Protect your account with an authenticator app (optional)" })).toBeVisible();
  await page.getByRole("button", { name: "Set up" }).click();
  await expect(page.getByRole("img", { name: /QR code/ })).toBeVisible();
  twoStepKey = (await page.getByTestId("twostep-secret").textContent())!.trim();
  expect(twoStepKey).toMatch(/^[A-Z2-7]{4}( [A-Z2-7]{1,4})+$/);
  const code = page.getByLabel("6-digit code from your authenticator app");
  await code.fill("000000");
  await page.getByRole("button", { name: "Turn on two-step" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "That code didn't work" })).toBeVisible();
  await code.fill(await totpFromKey(twoStepKey));
  await page.getByRole("button", { name: "Turn on two-step" }).click();
  await expect(page.getByTestId("twostep-done")).toBeVisible();
  await page.getByTestId("welcome-continue").click();
  await expect(page).toHaveURL(/\/queue$/);
  // the typed name is the name the app shows
  await expect(page.getByRole("button", { name: "Account menu for New Person, Grader" })).toBeVisible();

  await signOut(page);
  await page.getByLabel("Email", { exact: true }).fill(NEW_PERSON);
  await page.getByLabel("Password", { exact: true }).fill(E2E_PASSWORD);
  await page.getByRole("form", { name: "Sign in" }).getByRole("button", { name: "Sign in" }).click();
  const step = page.getByLabel("6-digit code from your authenticator app");
  await expect(step).toBeFocused();
  await step.fill("000000");
  await page.getByRole("button", { name: "Verify" }).click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText("That code didn't work");
  await step.fill(await totpFromKey(twoStepKey));
  await page.getByRole("button", { name: "Verify" }).click();
  await expect(page).toHaveURL(/\/queue$/);

  await admin.goto("/admin/users");
  await expect(userRow(admin, NEW_PERSON)).toContainText("New Person");
  await expect(userRow(admin, NEW_PERSON).getByTestId("signin-status")).toContainText("Password ✓");
  await expect(userRow(admin, NEW_PERSON).getByTestId("signin-status")).toContainText("Two-step on");
});

test("Profile: change the name; it shows in the shell and in Admin → Users", async ({ browser }) => {
  test.setTimeout(120_000);
  const page = await fresh(browser);
  await passwordSignIn(page, NEW_PERSON, E2E_PASSWORD, twoStepKey);
  await page.goto("/profile");
  await page.getByLabel("Your name").fill("Newly Named Person");
  await page.getByRole("button", { name: "Save name" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Name saved." })).toBeVisible();
  await expect(page.getByRole("button", { name: "Account menu for Newly Named Person, Grader" })).toBeVisible();
  const admin = await devAdmin(browser);
  await admin.goto("/admin/users");
  await expect(userRow(admin, NEW_PERSON)).toContainText("Newly Named Person");
});

test("an admin resets a grader's two-step and emails them a password link (never shown on the page)", async ({ browser }) => {
  const admin = await devAdmin(browser);
  await admin.goto("/admin/users");
  const row = userRow(admin, NEW_PERSON);
  await row.getByRole("button", { name: "Reset two-step" }).click();
  await expect(admin.getByRole("status").filter({ hasText: "Two-step reset" })).toBeVisible();
  await expect(userRow(admin, NEW_PERSON).getByTestId("signin-status")).toContainText("Two-step off");
  await expect(userRow(admin, NEW_PERSON).getByRole("button", { name: "Reset two-step" })).toHaveCount(0);

  await userRow(admin, NEW_PERSON).getByRole("button", { name: "Send password link" }).click();
  await expect(admin.getByRole("status").filter({ hasText: "Password link emailed" })).toBeVisible();
  expect(await admin.content()).not.toMatch(/\/password\/[\w-]{20,}/);
  expect(await passwordLinkFromMail(NEW_PERSON)).toMatch(/^\/password\/[\w-]{20,100}$/);

  // without two-step, the password alone signs in
  const page = await fresh(browser);
  await passwordSignIn(page, NEW_PERSON);
  await expect(page).toHaveURL(/\/queue$/);
});

test("Forgot password: the same answer for anyone; the emailed link sets a new password", async ({ browser }) => {
  const email = "forgot.person@example.test";
  const admin = await devAdmin(browser);
  const link = (await inviteByEmail(admin, { email, mode: "link" }))!;
  const joiner = await fresh(browser);
  await acceptInvite(joiner, link, { name: "Forgot Person" });

  const page = await fresh(browser);
  await page.goto("/login");
  await page.getByRole("link", { name: "Forgot password?" }).click();
  await expect(page).toHaveURL(/\/login\/forgot$/);
  await page.getByLabel("Email", { exact: true }).fill("nobody.here@example.test");
  await page.getByRole("button", { name: "Email me a link" }).click();
  const answer = "If an account with that email exists, we've sent a link. It works for 1 hour.";
  await expect(page.getByTestId("forgot-sent")).toHaveText(answer);
  await page.goto("/login/forgot");
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByRole("button", { name: "Email me a link" }).click();
  await expect(page.getByTestId("forgot-sent")).toHaveText(answer);

  const reset = await passwordLinkFromMail(email);
  await page.goto(reset);
  await expect(page.getByRole("heading", { name: "Choose a new password" })).toBeVisible();
  await expect(page.getByLabel("Your sign-in email")).toHaveValue(email);
  await expect(page.getByLabel("Your name")).toHaveCount(0);
  const next = "another quiet meadow 77";
  await page.getByLabel("New password", { exact: true }).fill(next);
  await page.getByLabel("Confirm password", { exact: true }).fill(next);
  await page.getByRole("button", { name: "Save new password" }).click();
  await expect(page).toHaveURL(/\/queue$/);

  // single use, and the old session on the other browser ended
  await page.goto(reset);
  await expect(page.getByRole("heading", { name: "This link can't be used" })).toBeVisible();
  await joiner.goto("/queue");
  await expect(joiner).toHaveURL(/\/login/);
  await passwordSignIn(joiner, email, next);
});

test("Profile → Change password signs out the other sessions", async ({ browser }) => {
  const email = "change.person@example.test";
  const admin = await devAdmin(browser);
  const link = (await inviteByEmail(admin, { email, mode: "link" }))!;
  const here = await fresh(browser);
  await acceptInvite(here, link, { name: "Change Person" });
  await skipWelcome(here);
  const elsewhere = await fresh(browser);
  await passwordSignIn(elsewhere, email);

  await here.goto("/profile#security");
  const form = here.getByRole("form", { name: "Change password" });
  await form.getByLabel("Current password").fill(E2E_PASSWORD);
  await form.getByLabel("New password", { exact: true }).fill("a brand new phrase 31");
  await form.getByLabel("Confirm password", { exact: true }).fill("a brand new phrase 31");
  await form.getByRole("button", { name: "Change password" }).click();
  await expect(here.getByRole("status").filter({ hasText: "Password saved" })).toBeVisible();
  await here.goto("/queue");
  await expect(here).toHaveURL(/\/queue$/);
  await elsewhere.goto("/queue");
  await expect(elsewhere).toHaveURL(/\/login/);
  await passwordSignIn(elsewhere, email, "a brand new phrase 31");
});

test("a signed-in user without a password sees the banner, gets a set-up link, and creates one in Profile", async ({ browser }) => {
  const email = "nopass.grader@example.test";
  const admin = await devAdmin(browser);
  const link = (await inviteByEmail(admin, { email, mode: "link" }))!;
  // joined before S33 (dev sign-in stands in for Uni-ID): an account with no password
  const dev = await fresh(browser);
  await dev.goto(`/login?invite=${link.split("/invite/")[1]}`);
  await dev.getByLabel("Or type any email").fill(email);
  await dev.getByRole("region", { name: "Development sign-in" }).getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(dev).toHaveURL(/\/queue$/);
  // dev sessions never show the banner (screenshots stay as they were)
  await expect(dev.getByTestId("password-banner")).toHaveCount(0);

  await admin.goto("/admin/users");
  await expect(userRow(admin, email).getByTestId("signin-status")).toContainText("Password —");
  await expect(admin.getByTestId("move-passwords")).toContainText("no password yet");
  await userRow(admin, email).getByRole("button", { name: "Send password link" }).click();
  expect(await passwordLinkFromMail(email)).toMatch(/^\/password\//);

  // the same account signed in the old way (a Uni-ID session)
  const db = e2eDb();
  const user = db.select().from(users).where(eq(users.email, email)).get()!;
  const { token } = createSession(db, user.id, { authMethod: "uniid" });
  const context = await newContext(browser);
  await context.addCookies([{ name: SESSION_COOKIE, value: token, url: BASE_URL }]);
  const page = await context.newPage();
  await page.goto("/queue");
  const banner = page.getByTestId("password-banner");
  await expect(banner).toContainText("Sign-in now uses email and password.");
  await banner.getByRole("link").click();
  await expect(page).toHaveURL(/\/profile#security$/);
  const form = page.getByRole("form", { name: "Create password" });
  await expect(form.getByLabel("Current password")).toHaveCount(0);
  await form.getByLabel("New password", { exact: true }).fill(E2E_PASSWORD);
  await form.getByLabel("Confirm password", { exact: true }).fill(E2E_PASSWORD);
  await form.getByRole("button", { name: "Create password" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Password created." })).toBeVisible();
  await page.goto("/queue");
  await expect(page.getByTestId("password-banner")).toHaveCount(0);
  await passwordSignIn(await fresh(browser), email);
});

test("invites: delete a revoked one, then clear revoked & expired", async ({ browser }) => {
  const admin = await devAdmin(browser);
  await inviteByEmail(admin, { email: "revoked.invite@example.test", mode: "link" });
  await inviteByEmail(admin, { email: "expired.invite@example.test", mode: "link" });
  await inviteByEmail(admin, { email: "revoked.two@example.test", mode: "link" });
  e2eDb().update(invites).set({ expiresAt: new Date(Date.now() - 60_000) }).where(eq(invites.boundEmail, "expired.invite@example.test")).run();
  await admin.goto("/admin/users");
  for (const email of ["revoked.invite@example.test", "revoked.two@example.test"]) {
    await admin.getByTestId("invite-row").filter({ hasText: email }).getByRole("button", { name: "Revoke" }).click();
    await expect(admin.getByTestId("invite-row").filter({ hasText: email })).toContainText("Revoked");
  }
  // a pending invite can't be deleted: no Delete button
  await inviteByEmail(admin, { email: "still.pending@example.test", mode: "link" });
  await admin.goto("/admin/users");
  await expect(admin.getByTestId("invite-row").filter({ hasText: "still.pending@example.test" }).getByRole("button", { name: "Delete" })).toHaveCount(0);

  await admin.getByTestId("invite-row").filter({ hasText: "revoked.invite@example.test" }).getByRole("button", { name: "Delete" }).click();
  await expect(admin.getByTestId("invite-row").filter({ hasText: "revoked.invite@example.test" })).toHaveCount(0);
  await expect(admin.getByTestId("invite-row").filter({ hasText: "revoked.two@example.test" })).toBeVisible();

  await admin.getByRole("button", { name: /Clear revoked & expired \(\d+\)/ }).click();
  await expect(admin.getByTestId("invite-row").filter({ hasText: /Revoked|Expired/ })).toHaveCount(0);
  await expect(admin.getByTestId("invite-row").filter({ hasText: "still.pending@example.test" })).toBeVisible();
  await expect(admin.getByRole("button", { name: /Clear revoked & expired/ })).toHaveCount(0);
});

test("an invite opened while signed in asks to sign out first; then the form appears", async ({ browser }) => {
  const admin = await devAdmin(browser);
  const link = (await inviteByEmail(admin, { email: "signed.in.case@example.test", mode: "link" }))!;
  await admin.goto(link);
  await expect(admin.getByTestId("invite-signed-in")).toContainText("You're signed in as admin.bootstrap@example.test. Sign out first to accept this invitation.");
  await expect(admin.getByRole("form", { name: "Accept the invitation" })).toHaveCount(0);
  await admin.getByRole("button", { name: "Sign out" }).click();
  await expect(admin.getByRole("form", { name: "Accept the invitation" })).toBeVisible();
  await expect(admin).toHaveURL(new RegExp(`${link}$`));
});

test("a Gmail-invited admin connects Moodle through the relay (no Moodle account bound yet); a grader can't", async ({ browser }) => {
  const email = "gmail.admin@gmail.example.test";
  const admin = await devAdmin(browser);
  const link = (await inviteByEmail(admin, { email, role: "Admin", mode: "link" }))!;
  const page = await fresh(browser);
  await acceptInvite(page, link, { name: "Gmail Admin" });
  await skipWelcome(page);
  try {
    await page.goto("/admin/moodle");
    await expect(page.getByTestId("moodle-status")).toHaveText(/Not connected/);
    // their Moodle (Uni-ID) account has nothing to do with their sign-in email: the first one connected is bound
    const form = page.getByRole("form", { name: "Sign in with your TalTech account" });
    await page.getByLabel("Uni-ID email").fill("relay.totp@example.test");
    await form.getByLabel("Password").fill("Synthetic-E2E-pass!");
    await form.getByRole("button", { name: "Sign in" }).click();
    const code = page.getByLabel("Verification code", { exact: true });
    await expect(code).toBeVisible({ timeout: 30_000 });
    await code.fill("246810");
    await page.getByRole("button", { name: "Verify" }).click();
    await expect(page).toHaveURL(/\/admin\/moodle\?connected=relay/, { timeout: 30_000 });
    await expect(page.getByTestId("moodle-status")).toHaveText(/Connected/);
    await expect(page.getByTestId("moodle-connection")).toContainText("relay.totp");
    await expect(page.getByTestId("moodle-health")).toContainText("Gmail Admin");
  } finally {
    // other specs expect no connected Moodle access
    const user = e2eDb().select().from(users).where(eq(users.email, email)).get();
    if (user) disconnectMoodle([user.id]);
  }

  const grader = await fresh(browser);
  await passwordSignIn(grader, NEW_PERSON);
  const refused = await grader.request.post("/login/relay", {
    data: { email: "relay.totp@example.test", password: "Synthetic-E2E-pass!", purpose: "connect" },
    headers: { origin: new URL(grader.url()).origin },
  });
  expect(refused.status()).toBe(403);
});

test("Move to passwords: Email set-up links, and Resend them for invites with the old instructions", async ({ browser }) => {
  const admin = await devAdmin(browser);
  // someone who joined before S33 (dev sign-in stands in for Uni-ID): no password
  const joined = (await inviteByEmail(admin, { email: "bulk.nopass@example.test", mode: "link" }))!;
  const dev = await fresh(browser);
  await dev.goto(`/login?invite=${joined.split("/invite/")[1]}`);
  await dev.getByLabel("Or type any email").fill("bulk.nopass@example.test");
  await dev.getByRole("region", { name: "Development sign-in" }).getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(dev).toHaveURL(/\/queue$/);
  await inviteByEmail(admin, { email: "old.style@example.test", mode: "link" });
  // as if sent before S33: the old Uni-ID wording
  e2eDb().update(invites).set({ instructions: null }).where(eq(invites.boundEmail, "old.style@example.test")).run();
  await admin.goto("/admin/users");
  const card = admin.getByTestId("move-passwords");
  await expect(card).toContainText("1 pending invite was sent with the old instructions.");
  await card.getByRole("button", { name: "Resend them" }).click();
  await expect(admin.getByRole("status").filter({ hasText: "1 pending invitation(s) sent again with the new instructions" })).toBeVisible();
  await expect(admin.getByTestId("move-passwords")).not.toContainText("old instructions");

  // everyone active without a password (the admin excluded) gets a link: one click
  await expect(admin.getByTestId("move-passwords")).toContainText("no password yet");
  await admin.getByTestId("move-passwords").getByRole("button", { name: "Email set-up links" }).click();
  await expect(admin.getByRole("status").filter({ hasText: /Set-up links emailed to \d+ (person|people)\./ })).toBeVisible();
});

test("Moodle connection: the key's expiry (set and back to the estimate), the same-key notice, and sync stopped", async ({ browser }) => {
  const db = e2eDb();
  const adminId = db.select().from(users).where(eq(users.email, "admin.bootstrap@example.test")).get()!.id;
  connectMoodle(adminId);
  const admin = await devAdmin(browser);
  try {
    await admin.goto("/admin/moodle?connected=paste&same=1");
    await expect(admin.getByTestId("moodle-same-token")).toContainText("Moodle gave back your existing key");
    await expect(admin.getByTestId("moodle-key-expiry")).toContainText("(estimated)");
    const day = new Date(Date.now() + 40 * 86_400_000).toISOString().slice(0, 10);
    const form = admin.getByRole("form", { name: "Moodle key expiry" });
    await form.getByLabel(/Valid until/).fill(day);
    await form.getByRole("button", { name: "Save date" }).click();
    await expect(form.getByRole("status")).toHaveText("Saved.");
    await expect(admin.getByTestId("moodle-key-expiry")).toContainText("(as shown in Moodle)");
    await form.getByRole("button", { name: "Use the estimate" }).click();
    await expect(admin.getByTestId("moodle-key-expiry")).toContainText("(estimated)");

    // the only connection stops working: sync has stopped
    db.update(moodleConnections).set({ status: "expired" }).where(eq(moodleConnections.userId, adminId)).run();
    await admin.goto("/admin/overview");
    await expect(admin.getByTestId("moodle-sync-banner")).toContainText("Moodle sync has stopped");
    await admin.getByTestId("moodle-sync-banner").getByRole("link").click();
    await expect(admin).toHaveURL(/\/admin\/moodle$/);
    await expect(admin.getByTestId("moodle-sync-stopped")).toBeVisible();
    await expect(admin.getByTestId("moodle-sync-banner")).toHaveCount(0);
    await expect(admin.getByTestId("moodle-health")).toContainText("Expired — connected");
  } finally {
    disconnectMoodle([adminId]);
  }
});
