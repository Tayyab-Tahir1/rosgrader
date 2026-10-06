import { type Browser, expect, type Page, test } from "@playwright/test";
import { and, desc, eq } from "drizzle-orm";
import type { DemoCourse } from "@/lib/allocation/testing/demo-course";
import { distributionRuns, mailOutbox, users } from "@/lib/db/schema";
import { enqueueMail } from "@/lib/mail/outbox";
import { setEmailPref } from "@/lib/notify/prefs";
import { closeContexts, newContext } from "./support/contexts";
import { e2eDb, seedCourse } from "./support/seed";

/**
 * S20 notifications end to end (dev transport, safe mode with grader.bravo/charlie allowlisted): Distribute → the
 * grader's bell and /notifications plus one outbox row each; a Profile switch stops that kind of email; the outbox
 * refreshes itself until a queued mail is sent.
 */
test.describe.configure({ mode: "serial" });
test.afterEach(closeContexts);

const ALPHA = "grader.alpha@example.test";
const BRAVO = "grader.bravo@example.test";
const CHARLIE = "grader.charlie@example.test";

async function signIn(browser: Browser, email: string): Promise<Page> {
  const page = await (await newContext(browser)).newPage();
  await page.goto("/login");
  await page.getByLabel("Or type any email").fill(email);
  await page.getByRole("region", { name: "Development sign-in" }).getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/);
  return page;
}

async function distributeTask31(admin: Page, demo: DemoCourse): Promise<number> {
  await admin.goto(`/admin/tasks/${demo.tasks.t31.id}/allocation`);
  await admin.getByTestId("action-distribute").click();
  const preview = admin.getByTestId("distribution-preview");
  await preview.getByRole("button", { name: /Apply · assign/ }).click();
  await expect(preview).toBeHidden();
  return e2eDb().select().from(distributionRuns).where(eq(distributionRuns.taskId, demo.tasks.t31.id)).orderBy(desc(distributionRuns.id)).get()!.id;
}

const userId = (email: string) => e2eDb().select({ id: users.id }).from(users).where(eq(users.email, email)).get()!.id;
const assignedMail = (runId: number, email: string) =>
  e2eDb()
    .select()
    .from(mailOutbox)
    .where(and(eq(mailOutbox.dedupeKey, `assigned:run:${runId}:${userId(email)}`), eq(mailOutbox.template, "students_assigned")))
    .get();

test("Distribute: the grader's bell and notifications page show the new students; one outbox row per grader", async ({ browser }) => {
  const demo = seedCourse();
  const admin = await signIn(browser, "admin.bootstrap@example.test");
  const errors: string[] = [];
  admin.on("pageerror", (e) => errors.push(String(e)));
  const runId = await distributeTask31(admin, demo);

  // safe mode: alpha is not allowlisted (kept as suppressed), bravo is (queued for the dev transport)
  expect(assignedMail(runId, ALPHA)?.status).toBe("suppressed");
  expect(["queued", "sending", "sent"]).toContain(assignedMail(runId, BRAVO)?.status);
  await admin.goto("/admin/outbox");
  await expect(admin.getByTestId("outbox-row").filter({ hasText: ALPHA }).filter({ hasText: "Students assigned" }).first()).toBeVisible();

  const grader = await signIn(browser, ALPHA);
  const bell = grader.getByTestId("notifications-bell");
  await expect(bell).toHaveAttribute("aria-label", /Notifications, \d+ unread/);
  await bell.click();
  await expect(grader).toHaveURL(/\/notifications$/);
  const item = grader.getByTestId("notification").filter({ hasText: /new students? in Task 3\.1/ }).first();
  await expect(item).toHaveAttribute("data-unread", "true");
  // grouped by period, today's group open (S34)
  await expect(grader.getByTestId("notification-group").first()).toHaveAttribute("open", "");
  await expect(grader.getByTestId("notification-group").first().locator("summary")).toContainText("Today");
  // a click on one opens its page and marks that one read (S34)
  const unread = Number((await grader.getByTestId("notifications-bell").getAttribute("aria-label"))?.match(/(\d+) unread/)?.[1]);
  await item.getByRole("link").click();
  await expect(grader).toHaveURL(/\/queue\//);
  await expect(grader.getByTestId("notifications-bell")).toHaveAttribute("aria-label", unread > 1 ? `Notifications, ${unread - 1} unread` : "Notifications");
  await grader.goto("/notifications");
  await expect(item).not.toHaveAttribute("data-unread", "true");
  if (unread > 1) await grader.getByRole("button", { name: "Mark all read" }).click();
  await expect(grader.getByTestId("notification").first()).not.toHaveAttribute("data-unread", "true");
  await expect(grader.getByTestId("notifications-bell")).toHaveAttribute("aria-label", "Notifications");
  // the queue shows the grade-by date (due date + 7 days by default)
  await grader.goto(`/queue/${demo.tasks.t31.id}`);
  await expect(grader.getByTestId("grade-by")).toContainText("grade by");
  expect(errors).toEqual([]);
});

test("Profile: switching 'Students assigned to me' off means no email for that kind (in-app stays)", async ({ browser }) => {
  const demo = seedCourse();
  const charlie = await signIn(browser, CHARLIE);
  await charlie.goto("/profile");
  const box = charlie.getByLabel(/Students assigned to me/);
  await expect(box).toBeChecked();
  await box.uncheck();
  await charlie.getByRole("button", { name: "Save", exact: true }).click();
  await expect(charlie.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();
  try {
    const admin = await signIn(browser, "admin.bootstrap@example.test");
    const runId = await distributeTask31(admin, demo);
    expect(assignedMail(runId, BRAVO)).toBeTruthy();
    expect(assignedMail(runId, CHARLIE)).toBeUndefined();
    await charlie.goto("/notifications");
    await expect(charlie.getByTestId("notification").filter({ hasText: /Task 3\.1/ }).first()).toBeVisible();
  } finally {
    setEmailPref(e2eDb(), userId(CHARLIE), "assigned", true);
  }
});

test("Outbox refreshes itself while mail is queued: Queued flips to Sent without a reload", async ({ browser }) => {
  // the sender ticks every 30 s; the mail is due after 6 s
  test.setTimeout(120_000);
  process.env.ROSGRADER_SECRET_KEY ??= process.env.E2E_SECRET_KEY;
  const db = e2eDb();
  // not due for a few seconds, so the page surely renders it as queued first
  const id = enqueueMail(db, CHARLIE, "grading_reminder", { taskTitle: "Task 9", courseName: "Synthetic", remaining: 2, link: "http://127.0.0.1/queue/1" }, {
    dedupeKey: `e2e.autorefresh:${Date.now()}`,
    // the suite runs in safe mode: decide as the server does, where grader.charlie is allowlisted
    env: { ...process.env, ROSGRADER_SAFE_MAIL_TO: CHARLIE },
  })!;
  expect(db.select().from(mailOutbox).where(eq(mailOutbox.id, id)).get()!.status).toBe("queued");
  db.update(mailOutbox).set({ nextAttemptAt: new Date(Date.now() + 6_000) }).where(eq(mailOutbox.id, id)).run();

  const admin = await signIn(browser, "admin.bootstrap@example.test");
  await admin.goto("/admin/outbox");
  await expect(admin.getByTestId("outbox-auto-refresh")).toBeVisible();
  const row = admin.getByTestId("outbox-row").filter({ hasText: CHARLIE }).filter({ hasText: "Grading reminder" }).first();
  await expect(row).toContainText("Queued");
  await admin.evaluate(() => ((window as unknown as { __s20Marker?: number }).__s20Marker = 1));
  await expect(row).toContainText("Sent", { timeout: 60_000 });
  expect(await admin.evaluate(() => (window as unknown as { __s20Marker?: number }).__s20Marker)).toBe(1);
});
