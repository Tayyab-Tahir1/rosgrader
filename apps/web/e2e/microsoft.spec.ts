import { type APIRequestContext, type Browser, expect, type Page, test } from "@playwright/test";
import { eq } from "drizzle-orm";
import { createInvite } from "@/lib/auth/invites";
import { auditLog, courses, moodleConnections, users } from "@/lib/db/schema";
import { FAKE_OIDC_PORT, RELAY_STACK } from "../playwright.config";
import { closeContexts, newContext } from "./support/contexts";
import { E2E_PASSWORD as PASSWORD, moodleTokenLink } from "./support/moodle-link";
import { e2eDb, seedCourse } from "./support/seed";

/**
 * Sign in with Microsoft (S14) against the loopback fake Entra (e2e/support/fake-oidc.ts), and the password-first
 * hand-off through the synthetic relay stack. Synthetic accounts only.
 */
test.describe.configure({ mode: "serial" });
test.afterEach(closeContexts);

const OIDC = `http://127.0.0.1:${FAKE_OIDC_PORT}`;
const MOODLE = `http://127.0.0.1:${RELAY_STACK.moodle}`;
const FAKE_COURSE = { moodleId: 777001, name: "Synthetic Robotics (Autumn 2026)" };

async function authorizeRequests(request: APIRequestContext): Promise<Record<string, string>[]> {
  const response = await request.get(`${OIDC}/_control/authorize-requests`);
  return ((await response.json()) as { params: Record<string, string> }[]).map((r) => r.params);
}

/** On the fake Microsoft page: sign in as `email` (the field is pre-filled when the app sent a login_hint). */
async function microsoftPage(page: Page, email?: string) {
  await expect(page.getByRole("heading", { name: "Synthetic Microsoft sign-in" })).toBeVisible();
  if (email !== undefined) await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByRole("button", { name: "Continue to ROSGrader" }).click();
}

async function devAdmin(browser: Browser) {
  const page = await (await newContext(browser)).newPage();
  await page.goto("/login");
  await page.getByRole("button", { name: /Admin Bootstrap/ }).click();
  await expect(page).toHaveURL(/\/admin\/overview$/);
  return page;
}

function adminId(): number {
  return e2eDb().select().from(users).where(eq(users.email, "admin.bootstrap@example.test")).get()!.id;
}

test("an admin signs in with Microsoft, connects Moodle with the paste flow, and sync works", async ({ page, request }) => {
  await request.post(`${OIDC}/_control/reset`);
  await page.goto("/login");
  await page.getByRole("button", { name: /Sign in with Microsoft instead/ }).click();
  await microsoftPage(page, "admin.bootstrap@example.test");
  await expect(page).toHaveURL(/\/admin\/overview$/);
  const [sent] = await authorizeRequests(request);
  expect(sent).toMatchObject({ scope: "openid profile email", response_mode: "query", prompt: "select_account", code_challenge_method: "S256" });
  expect(sent.login_hint).toBeUndefined();
  const db = e2eDb();
  expect(db.select().from(users).where(eq(users.email, "admin.bootstrap@example.test")).get()?.msOid).toMatch(/^[0-9a-f-]{36}$/);

  await page.getByRole("link", { name: "Moodle connection", exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/moodle$/);
  await expect(page.getByTestId("moodle-status")).toHaveText(/Not connected/);
  const launch = await page.getByTestId("moodle-launch-link").getAttribute("href");
  expect(launch).toMatch(new RegExp(`^${MOODLE.replace(/\./g, "\\.")}/admin/tool/mobile/launch\\.php\\?service=moodle_mobile_app&passport=[a-f0-9]{32}&urlscheme=moodlemobile$`));
  await page.getByLabel("Moodle token link").fill(await moodleTokenLink(launch!, "admin.bootstrap@example.test"));
  await page.getByRole("button", { name: "Connect Moodle" }).click();
  await expect(page).toHaveURL(/\/admin\/moodle\?connected=paste$/);
  await expect(page.getByTestId("moodle-status")).toHaveText(/Connected/);
  await expect(page.getByTestId("moodle-connection")).toContainText("admin.bootstrap@example.test · #900001");
  expect(db.select().from(moodleConnections).all()).toHaveLength(1);

  // A course the synthetic Moodle serves: sync reads it with the connected admin's access.
  db.insert(courses).values({ moodleCourseId: FAKE_COURSE.moodleId, name: FAKE_COURSE.name, createdAt: new Date() }).onConflictDoNothing().run();
  const course = db.select().from(courses).where(eq(courses.moodleCourseId, FAKE_COURSE.moodleId)).get()!;
  try {
    await page.goto("/admin/tasks");
    const row = page.getByRole("listitem").filter({ hasText: `Moodle #${FAKE_COURSE.moodleId}` });
    await row.getByRole("button", { name: "Sync now" }).click();
    await expect(page.getByText(/Synced: 1 new and 0 changed submissions/)).toBeVisible({ timeout: 30_000 });
    await page.goto("/admin/moodle");
    await expect(page.getByTestId("moodle-course-access")).toContainText("Your access");
  } finally {
    // Leave the shared e2e database as other specs expect it: no connected Moodle access, this course archived.
    db.update(courses).set({ status: "archived" }).where(eq(courses.id, course.id)).run();
  }
  await page.getByRole("button", { name: "Disconnect" }).click();
  await expect(page.getByTestId("moodle-status")).toHaveText(/Not connected/);
  expect(db.select().from(moodleConnections).all()).toHaveLength(0);
});

test("a grader invited by email signs in with Microsoft and sees the queue without any Moodle access", async ({ page }) => {
  const demo = seedCourse();
  const db = e2eDb();
  const { link } = createInvite(db, { id: adminId(), role: "admin" }, { role: "grader", boundEmail: "ms.grader@example.test" });
  // The link is built with this test process's base URL; open the same invite on the e2e server.
  await page.goto(`/invite/${link.split("/invite/")[1]}`);
  await page.getByRole("link", { name: /Continue to sign in/ }).click();
  await expect(page).toHaveURL(/\/login\?invite=/);
  await page.getByRole("button", { name: /Sign in with Microsoft instead/ }).click();
  await microsoftPage(page, "ms.grader@example.test");
  await expect(page).toHaveURL(/\/queue$/);
  await expect(page.getByRole("navigation", { name: "Grader navigation" })).toBeVisible();
  const grader = db.select().from(users).where(eq(users.email, "ms.grader@example.test")).get()!;
  expect(grader).toMatchObject({ role: "grader", moodleUserId: null, encMoodleToken: null });
  await page.goto(`/queue/${demo.tasks.t1.id}`);
  await expect(page.getByTestId("moodle-waiting")).toHaveText(/Moodle sync is paused until an admin reconnects/);
  await expect(page.getByText(/sign in again/i)).toHaveCount(0);
});

const CROSS_SITE = [
  { "sec-fetch-mode": "navigate", "sec-fetch-dest": "iframe" },
  { "sec-fetch-mode": "no-cors", "sec-fetch-dest": "image" },
  { "sec-fetch-mode": "no-cors", "sec-fetch-dest": "script" },
  { "sec-fetch-mode": "cors", "sec-fetch-dest": "empty" },
];

test("cross-site iframes, images and fetches get 400 without draining the limiter: a real navigation still reaches Microsoft", async ({ request }) => {
  // 25 > the limiter's 20 per window: if any of these took a token (the gate after take()), the navigation below would be rate-limited.
  for (let i = 0; i < 25; i++) {
    for (const path of ["/login/microsoft", "/login/microsoft/callback?code=x&state=y"]) {
      const response = await request.get(path, { headers: { ...CROSS_SITE[i % CROSS_SITE.length], "sec-fetch-site": "cross-site" }, maxRedirects: 0 });
      expect(response.status()).toBe(400);
      expect(response.headers()["set-cookie"]).toBeUndefined();
    }
  }
  const navigation = await request.get("/login/microsoft", { headers: { "sec-fetch-mode": "navigate", "sec-fetch-dest": "document", "sec-fetch-site": "none" }, maxRedirects: 0 });
  expect(navigation.status()).toBe(303);
  expect(navigation.headers()["location"]).toMatch(new RegExp(`^${OIDC.replace(/\./g, "\\.")}/`));
});

test("an admin sets a user's TalTech username (UPN) in Admin → Users; their next Microsoft sign-in links by it", async ({ page, browser }) => {
  const db = e2eDb();
  db.insert(users).values({ role: "grader", email: "upn.target.mail@example.test", username: "upn-target-legacy", fullName: "UPN Target", createdAt: new Date() }).onConflictDoNothing().run();
  const target = db.select().from(users).where(eq(users.email, "upn.target.mail@example.test")).get()!;
  const admin = await devAdmin(browser);
  await admin.goto("/admin/users");
  // Another admin's row has no control: an admin sets their own TalTech username.
  db.insert(users).values({ role: "admin", email: "upn.other.admin@example.test", username: "upn-other-admin", fullName: "UPN Other Admin", adminSince: new Date(), createdAt: new Date() }).onConflictDoNothing().run();
  await admin.goto("/admin/users");
  await expect(admin.getByRole("row", { name: /UPN Other Admin/ }).getByTestId("upn-form")).toHaveCount(0);
  // Your own row: linked by the first test here, so it says so; unlinked it would offer the form.
  await expect(admin.getByTestId("user-row-admin.bootstrap@example.test").getByTestId("ms-linked")).toBeVisible();
  // S33: the name is set when the account is created (here by the first test's Microsoft sign-in) and never by a later
  // sign-in: the dev sign-in above ("Admin Bootstrap") leaves it as it was
  expect(db.select().from(users).where(eq(users.email, "admin.bootstrap@example.test")).get()?.fullName).toBe("admin bootstrap");
  await admin.getByLabel("TalTech username (UPN) for UPN Target", { exact: true }).fill("UPN.Target@example.test");
  await admin.getByLabel("Confirm TalTech username (UPN) for UPN Target").fill("upn.target@example.test");
  await admin.getByRole("row", { name: /UPN Target/ }).getByRole("button", { name: "Set UPN" }).click();
  await expect(admin.getByLabel("TalTech username (UPN) for UPN Target", { exact: true })).toHaveValue("upn.target@example.test");
  expect(db.select().from(auditLog).where(eq(auditLog.action, "user.username_set")).all().at(-1)?.meta).toEqual({ from: "upn-target-legacy", to: "upn.target@example.test" });

  await page.goto("/login");
  await page.getByRole("button", { name: /Sign in with Microsoft instead/ }).click();
  await microsoftPage(page, "upn.target@example.test");
  await expect(page).toHaveURL(/\/queue$/);
  expect(db.select().from(users).where(eq(users.id, target.id)).get()?.msOid).toMatch(/^[0-9a-f-]{36}$/);
  await admin.reload();
  await expect(admin.getByLabel("TalTech username (UPN) for UPN Target", { exact: true })).toHaveCount(0);
  // The extra admin would change other specs' admin counts (governance): deactivate it again.
  db.update(users).set({ active: false, role: "grader", adminSince: null }).where(eq(users.email, "upn.other.admin@example.test")).run();
});

test("an account nobody invited is refused with the generic copy, and only an audit entry is kept", async ({ page }) => {
  const before = e2eDb().select().from(users).all().length;
  await page.goto("/login");
  await page.getByRole("button", { name: /Sign in with Microsoft instead/ }).click();
  await microsoftPage(page, "ms.stranger@example.test");
  await expect(page).toHaveURL(/\/not-invited\?reason=not_invited$/);
  await expect(page.getByRole("heading", { name: "You're signed in, but not invited" })).toBeVisible();
  const db = e2eDb();
  expect(db.select().from(users).all()).toHaveLength(before);
  const refused = db.select().from(auditLog).where(eq(auditLog.target, "email:ms.stranger@example.test")).all();
  expect(refused.map((a) => [a.action, a.meta])).toEqual([["login.microsoft", expect.objectContaining({ result: "refused", reason: "not_invited" })]]);
});

test("password sign-in that ends on a passkey page hands over to Microsoft with login_hint and returns signed in, on next", async ({ page, browser, request }) => {
  const admin = await devAdmin(browser);
  await admin.goto("/admin/users");
  await admin.getByRole("button", { name: "Invite" }).click();
  await admin.getByRole("radio", { name: /send the link myself/ }).check();
  await admin.getByLabel(/Their email/).fill("relay.passkey@example.test");
  await admin.getByRole("button", { name: "Create grader invite link" }).click();
  const invite = (await admin.getByTestId("invite-link").inputValue()).split("/invite/")[1];
  await request.post(`${OIDC}/_control/reset`);

  await page.goto(`/login?invite=${invite}&next=/profile`);
  await page.getByLabel("Uni-ID email").fill("relay.passkey@example.test");
  await page.getByRole("form", { name: "Sign in with your TalTech account" }).getByLabel("Password").fill(PASSWORD);
  await page.getByRole("form", { name: "Sign in with your TalTech account" }).getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByText("Microsoft needs you to finish one more step yourself. Taking you to Microsoft…")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("handoff-countdown")).toBeVisible();
  expect(await page.content()).not.toContain(PASSWORD);
  // The countdown submits by itself: Microsoft's page opens with the account pre-filled.
  await expect(page.getByRole("heading", { name: "Synthetic Microsoft sign-in" })).toBeVisible({ timeout: 10_000 });
  await expect(page.getByLabel("Email", { exact: true })).toHaveValue("relay.passkey@example.test");
  const [sent] = await authorizeRequests(request);
  expect(sent.login_hint).toBe("relay.passkey@example.test");
  expect(sent.prompt).toBeUndefined();
  await microsoftPage(page);
  await expect(page).toHaveURL(/\/profile$/);
  await expect(page.getByRole("navigation", { name: "Grader navigation" })).toBeVisible();
  // The relay attempt was cancelled, and the hand-off is in the audit log.
  expect(await (await page.request.get("/login/relay")).json()).toEqual({ state: "idle" });
  expect(e2eDb().select().from(auditLog).where(eq(auditLog.action, "login.handoff")).all().at(-1)?.meta).toEqual({ trigger: "needs_browser" });
});

test("with the guided step off (the default with Microsoft configured), an unknown Microsoft page hands over to Microsoft", async ({ page, browser, request }) => {
  const admin = await devAdmin(browser);
  await admin.goto("/admin/users");
  await admin.getByRole("button", { name: "Invite" }).click();
  await admin.getByRole("radio", { name: /send the link myself/ }).check();
  await admin.getByLabel(/Their email/).fill("relay.guided@example.test");
  await admin.getByRole("button", { name: "Create grader invite link" }).click();
  const invite = (await admin.getByTestId("invite-link").inputValue()).split("/invite/")[1];
  await request.post(`${OIDC}/_control/reset`);

  await page.goto(`/login?invite=${invite}`);
  await page.getByLabel("Uni-ID email").fill("relay.guided@example.test");
  await page.getByRole("form", { name: "Sign in with your TalTech account" }).getByLabel("Password").fill(PASSWORD);
  await page.getByRole("form", { name: "Sign in with your TalTech account" }).getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByTestId("handoff")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("guided-screenshot")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Synthetic Microsoft sign-in" })).toBeVisible({ timeout: 10_000 });
  await expect(page.getByLabel("Email", { exact: true })).toHaveValue("relay.guided@example.test");
});

test("with password sign-in turned off, only the Microsoft button shows", async ({ page, browser }) => {
  const admin = await devAdmin(browser);
  await admin.goto("/admin/settings");
  const password = admin.getByTestId("signin-password");
  await expect(admin.getByTestId("signin-password-status")).toHaveText("on");
  await expect(admin.getByTestId("signin-guided-status")).toHaveText("off");
  // Manual token sign-in is a separate switch, shown here with its state.
  await expect(admin.getByTestId("signin-manual-status")).toHaveText("off");
  try {
    await password.getByRole("button", { name: "Turn off" }).click();
    await expect(admin.getByTestId("signin-password-status")).toHaveText("off");
    await page.goto("/login");
    await expect(page.getByRole("button", { name: "Sign in with Microsoft", exact: true })).toBeVisible();
    await expect(page.getByLabel("Uni-ID email")).toHaveCount(0);
    // S33: the password form for ROSGrader accounts stays; the TalTech one (relayed to Microsoft) is gone
    await expect(page.getByRole("region", { name: "TalTech sign-in (emergency)" }).getByLabel("Password")).toHaveCount(0);
    // The relay refuses password attempts on the server too.
    const refused = await page.request.post("/login/relay", { data: { email: "admin.bootstrap@example.test", password: PASSWORD }, headers: { origin: new URL(page.url()).origin } });
    expect(refused.status()).toBe(403);
    expect((await refused.json()).code).toBe("password_disabled");
  } finally {
    await admin.goto("/admin/settings");
    if ((await admin.getByTestId("signin-password-status").textContent()) === "off") {
      await admin.getByTestId("signin-password").getByRole("button", { name: "Turn on" }).click();
    }
    await expect(admin.getByTestId("signin-password-status")).toHaveText("on");
  }
});
