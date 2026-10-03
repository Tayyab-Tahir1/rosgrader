import { type Browser, expect, type Page, test } from "@playwright/test";
import { eq } from "drizzle-orm";
import type { DemoCourse } from "@/lib/allocation/testing/demo-course";
import { mailOutbox } from "@/lib/db/schema";
import { closeContexts, newContext } from "./support/contexts";
import { e2eDb, seedCourse } from "./support/seed";

/** Emailed invites end to end (dev transport: the outbox keeps the rendered mail), resend, reminders. */
test.describe.configure({ mode: "serial" });
test.afterEach(closeContexts);

async function signInAs(browser: Browser, email: string): Promise<Page> {
  const page = await (await newContext(browser)).newPage();
  await page.goto("/login");
  await page.getByLabel("Or type any email").fill(email);
  await page.getByRole("region", { name: "Development sign-in" }).getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/);
  return page;
}

/** The `nth` captured mail to `to` (of one template, when given): its plain-text body (dev transport only). */
async function capturedMail(to: string, nth = 0, template?: string): Promise<{ subject: string; text: string }> {
  let found: { subject: string; text: string } | undefined;
  await expect
    .poll(
      () => {
        // graders also get notification mails (S20) from earlier specs: look at one template when asked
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

const linkIn = (text: string) => text.match(/https?:\/\/\S+\/invite\/[\w-]+/)![0];

async function sendInvitation(admin: Page, role: "Grader" | "Admin", email: string) {
  await admin.goto("/admin/users");
  await admin.getByRole("button", { name: "Invite" }).click();
  await admin.getByRole("radio", { name: new RegExp(role) }).check();
  await expect(admin.getByRole("radio", { name: /Email the invitation/ })).toBeChecked();
  await admin.getByLabel(/Their TalTech email/).fill(email);
  await admin.getByRole("button", { name: /Send .* invitation/ }).click();
  await expect(admin.getByTestId("invite-emailed")).toContainText(email);
}

async function redeem(browser: Browser, link: string, email: string): Promise<Page> {
  const page = await (await newContext(browser)).newPage();
  await page.goto(link);
  await page.getByRole("link", { name: /Continue to sign in/ }).click();
  await page.getByLabel("Or type any email").fill(email);
  await page.getByRole("region", { name: "Development sign-in" }).getByRole("button", { name: "Sign in", exact: true }).click();
  return page;
}

test("emailed invite: queued, delivered to the bound address, redeemed by that address only", async ({ browser }) => {
  const admin = await signInAs(browser, "admin.bootstrap@example.test");
  const errors: string[] = [];
  admin.on("pageerror", (e) => errors.push(String(e)));
  const email = "emailed.grader@example.test";
  await sendInvitation(admin, "Grader", email);
  await admin.keyboard.press("Escape");

  // the mail went out through the outbox
  const mail = await capturedMail(email);
  expect(mail.subject).toContain("invited");
  const link = linkIn(mail.text);
  expect(mail.text).toContain("do not reply");
  await admin.goto("/admin/outbox");
  const row = admin.getByTestId("outbox-row").filter({ hasText: email });
  await expect(row).toContainText("Invitation");
  await expect(row).toContainText("Sent");
  await expect(admin.getByTestId("outbox-summary")).toContainText("Dev mode");

  // a different TalTech identity cannot use the link …
  const wrong = await redeem(browser, link, "someone.else@example.test");
  await expect(wrong).toHaveURL(/\/not-invited\?reason=email_mismatch/);
  // … the invited one can
  const grader = await redeem(browser, link, email);
  await expect(grader).toHaveURL(/\/queue$/);
  await expect(grader.getByRole("navigation", { name: "Grader navigation" })).toBeVisible();
  expect(errors).toEqual([]);
});

test("resend: a new mail with a new link; the previous link stops working", async ({ browser }) => {
  const admin = await signInAs(browser, "admin.bootstrap@example.test");
  const email = "resent.grader@example.test";
  await sendInvitation(admin, "Grader", email);
  await admin.keyboard.press("Escape");
  const first = linkIn((await capturedMail(email, 0)).text);

  await admin.goto("/admin/users");
  const invite = admin.getByTestId("invite-row").filter({ hasText: email });
  await invite.getByRole("button", { name: "Resend" }).click();
  await expect(admin.getByTestId("invite-resent")).toBeVisible();
  const second = linkIn((await capturedMail(email, 1)).text);
  expect(second).not.toBe(first);

  const stale = await (await newContext(browser)).newPage();
  await stale.goto(first);
  await expect(stale.getByText("This invitation was withdrawn")).toBeVisible();
  const fresh = await redeem(browser, second, email);
  await expect(fresh).toHaveURL(/\/queue$/);
});

test("emailing requires an address; 'I'll send the link myself' keeps the copy-link flow", async ({ browser }) => {
  const admin = await signInAs(browser, "admin.bootstrap@example.test");
  await admin.goto("/admin/users");
  await admin.getByRole("button", { name: "Invite" }).click();
  await expect(admin.getByLabel(/Their TalTech email/)).toHaveAttribute("required", "");
  await admin.getByRole("radio", { name: /send the link myself/ }).check();
  await expect(admin.getByLabel(/Their TalTech email/)).not.toHaveAttribute("required", "");
  await admin.getByRole("button", { name: "Create grader invite link" }).click();
  await expect(admin.getByTestId("invite-link")).toHaveValue(/\/invite\/[\w-]{43}$/);
});

test("safe mode: mail to anyone outside the allowlist is suppressed and shown, with no token", async ({ browser }) => {
  const admin = await signInAs(browser, "admin.bootstrap@example.test");
  const email = "real.student@example.test"; // not in ROSGRADER_SAFE_MAIL_TO
  await sendInvitation(admin, "Grader", email);
  await admin.keyboard.press("Escape");
  await admin.goto("/admin/outbox");
  const row = admin.getByTestId("outbox-row").filter({ hasText: email });
  await expect(row).toContainText("Suppressed — safe mode", { timeout: 20_000 });
  await expect(admin.getByTestId("outbox-safe-note")).toBeVisible();
  await row.getByText("What would have been sent").click();
  const shown = row.getByTestId("suppressed-message");
  await expect(shown).toContainText("invited");
  await expect(shown).toContainText("[token hidden]");
  await expect(shown).not.toContainText(/\/invite\/[A-Za-z0-9_-]{20,}/);
  // never sent: no Retry offered
  await expect(row.getByRole("button", { name: "Retry" })).toHaveCount(0);
  const stored = e2eDb().select().from(mailOutbox).where(eq(mailOutbox.toAddress, email)).get()!;
  expect(stored.status).toBe("suppressed");
  expect(stored.devMessage).not.toMatch(/\/invite\/[A-Za-z0-9_-]{20,}/);
});

test.describe("reminders and notifications", () => {
  let demo: DemoCourse;
  test.beforeAll(() => {
    demo = seedCourse();
  });

  test("Remind graders mails graders with students left; opting out in the profile skips them", async ({ browser }) => {
    const grader = await signInAs(browser, "grader.alpha@example.test");
    await grader.goto("/profile");
    const box = grader.getByLabel(/Grading-deadline reminders/);
    await expect(box).toBeChecked();
    await box.uncheck();
    await grader.getByRole("button", { name: "Save", exact: true }).click();
    await expect(grader.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();

    const admin = await signInAs(browser, "admin.bootstrap@example.test");
    await admin.goto(`/admin/tasks/${demo.tasks.t2.id}/allocation`);
    await admin.getByRole("button", { name: "Remind graders" }).click();
    await expect(admin.getByTestId("remind-result")).toContainText("opted out");
    const bravo = await capturedMail("grader.bravo@example.test", 0, "grading_reminder");
    expect(bravo.subject).toMatch(/left to grade for Task 2/);
    const rows = e2eDb().select().from(mailOutbox).where(eq(mailOutbox.toAddress, "grader.alpha@example.test")).all();
    expect(rows.filter((r) => r.template === "grading_reminder")).toHaveLength(0);
  });
});
