import { type Browser, expect, type Page, test } from "@playwright/test";
import { and, eq } from "drizzle-orm";
import type { DemoCourse } from "@/lib/allocation/testing/demo-course";
import { allocations, submissions, users } from "@/lib/db/schema";
import { closeContexts, newContext } from "./support/contexts";
import { e2eDb, gradeForScreens, prepareReview, seedCourse } from "./support/seed";

/**
 * Copy review on a synthetic course where Students 01, 09 and 17 hold the same archive (a group of three; the fake
 * checker reports the matched line ranges): pop-up on opening, notice bar, highlighted sections with a popover, the
 * compare view (dialog and page), the sheet's header chip, the list chips and the access refusals.
 */
test.describe.configure({ mode: "serial" });

let demo: DemoCourse;
test.beforeAll(() => {
  demo = seedCourse();
  prepareReview(demo, []); // Students 01, 09 and 17 hold the same archive (every 8th student gets the 'good' one)
});
test.afterEach(closeContexts);

const ALPHA = "grader.alpha@example.test";
const BRAVO = "grader.bravo@example.test";
const ADMIN = "admin.bootstrap@example.test";

async function signIn(browser: Browser, email: string): Promise<Page> {
  const page = await (await newContext(browser)).newPage();
  await page.goto("/login");
  await page.getByLabel("Or type any email").fill(email);
  await page.getByRole("region", { name: "Development sign-in" }).getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/);
  return page;
}

const t2 = () => demo.tasks.t2.id;
const s01 = () => demo.students[0];

/** Alpha opens Student 01: the analysis runs and the pop-up appears. */
async function openGroupStudent(browser: Browser): Promise<Page> {
  const page = await signIn(browser, ALPHA);
  await page.goto(`/review/${t2()}/${s01().id}`);
  await expect(page.getByTestId("report-checks")).toBeVisible({ timeout: 45_000 });
  return page;
}

/** Open the copied file through the pop-up's "Show first match". */
async function openCopiedFile(page: Page) {
  // every test signs in with a fresh browser context, so the pop-up always shows first
  await page.getByTestId("copy-popup").getByTestId("copy-popup-first").click();
  await expect(page.getByTestId("copy-popup")).toBeHidden();
  await expect(page.getByTestId("copy-notice")).toBeVisible();
}

test("opening a student in a group shows the pop-up once, naming the students and files", async ({ browser }) => {
  const page = await openGroupStudent(browser);
  const popup = page.getByTestId("copy-popup");
  await expect(popup).toContainText("Possible copying with 2 students in 1 file");
  await popup.getByRole("button", { name: "Dismiss" }).click();
  await expect(popup).toBeHidden();
  await page.reload();
  await expect(page.getByTestId("report-checks")).toBeVisible();
  await expect(popup).toBeHidden(); // same session, same result: not again
});

test("the pop-up's Show first match opens the file with a notice bar and highlighted sections", async ({ browser }) => {
  const page = await openGroupStudent(browser);
  await page.getByTestId("copy-popup").getByTestId("copy-popup-first").click();
  const notice = page.getByTestId("copy-notice");
  await expect(notice).toContainText("Possible copying: this file matches 2 students");
  await expect(page.getByTestId("copy-notice-peers")).toContainText("91 %");
  await expect(page.getByTestId("copy-notice-peers")).toContainText(demo.students[8].fullName);
  await expect(page.getByTestId("copy-notice-peers")).toContainText(demo.students[16].fullName);
  // the class body (lines 14–32) is highlighted, the imports are not
  await expect(page.locator('[data-line="20"][data-copied]')).toHaveCount(1);
  await expect(page.locator('[data-line="3"][data-copied]')).toHaveCount(0);
  await expect(page.getByTestId("copy-marker")).toHaveCount(2);
  await expect(page.getByTestId("tree-copy-mark")).toContainText("2");
});

test("hovering a copied line lists both students, with their file and lines", async ({ browser }) => {
  const page = await openGroupStudent(browser);
  await openCopiedFile(page);
  await page.locator('[data-line="20"]').hover();
  const popover = page.getByTestId("section-popover");
  await expect(popover).toBeVisible();
  await expect(popover.getByTestId("section-peer")).toHaveCount(2);
  await expect(popover).toContainText(demo.students[8].fullName);
  await expect(popover).toContainText(demo.students[16].fullName);
  await expect(popover).toContainText("random_walker.py:14–32");
  await expect(popover.getByRole("button", { name: "Compare this section" })).toBeVisible();
  await expect(popover.getByRole("button", { name: "Compare all" })).toBeVisible();
});

test("Compare this section opens three columns, highlighted per student, scrolled to the range", async ({ browser }) => {
  const page = await openGroupStudent(browser);
  await openCopiedFile(page);
  await page.locator('[data-line="30"]').hover();
  await page.getByTestId("compare-section").click();
  const dialog = page.getByTestId("compare-dialog");
  await expect(dialog).toBeVisible();
  const columns = dialog.getByTestId("compare-column");
  await expect(columns).toHaveCount(3);
  // this student's lines carry both peers; each peer's column carries its own colour
  await expect(columns.nth(0).locator('[data-line="20"][data-match="0,1"]')).toHaveCount(1);
  await expect(columns.nth(1).locator('[data-line="20"][data-match="0"]')).toHaveCount(1);
  await expect(columns.nth(2).locator('[data-line="20"][data-match="1"]')).toHaveCount(1);
  await expect(columns.nth(0).locator('[data-line="3"]')).not.toHaveAttribute("data-match", /.+/);
  // opened on the section: its first lines are in view and the top of the file has scrolled away
  for (const column of [0, 1, 2]) {
    await expect(columns.nth(column).locator('[data-line="16"]')).toBeInViewport();
    await expect(columns.nth(column).locator('[data-line="2"]')).not.toBeInViewport();
  }
  await expect(dialog.getByTestId("compare-section-state")).toContainText("Section 1 of 2");
  await dialog.getByTestId("compare-next").click();
  await expect(dialog.getByTestId("compare-section-state")).toContainText("Section 2 of 2");
  await dialog.getByTestId("compare-prev").click();
  await expect(dialog.getByTestId("compare-section-state")).toContainText("Section 1 of 2");
  await page.keyboard.press("]");
  await expect(dialog.getByTestId("compare-section-state")).toContainText("Section 2 of 2");
  // scrolling one column moves the others to the same section
  await columns.nth(1).locator(".overflow-auto").evaluate((el) => (el.scrollTop = 0));
  await expect(columns.nth(2).locator('[data-line="2"]')).toBeInViewport();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});

test("Compare all and the header chip open the same view; peers can be toggled and the file switched", async ({ browser }) => {
  const page = await openGroupStudent(browser);
  await expect(page.getByTestId("copy-popup")).toBeVisible();
  await page.getByTestId("copy-popup").getByTestId("copy-popup-compare").click();
  const dialog = page.getByTestId("compare-dialog");
  await expect(dialog.getByTestId("compare-column")).toHaveCount(3);
  await expect(dialog.getByTestId("compare-file")).toHaveValue(/random_walker\.py$/);
  const toggles = dialog.getByTestId("compare-peer-toggle");
  await expect(toggles).toHaveCount(2);
  await toggles.nth(1).click();
  await expect(dialog.getByTestId("compare-column")).toHaveCount(2);
  await toggles.nth(0).click(); // the last peer cannot be removed
  await expect(dialog.getByTestId("compare-column")).toHaveCount(2);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  const chip = page.getByTestId("copy-chip");
  await expect(chip).toContainText("Possible copying (2 students)");
  await chip.click();
  await expect(page.getByTestId("compare-dialog").getByTestId("compare-column")).toHaveCount(3);
});

test("] and [ step between copied sections of the file, wrapping around, and open the section's popover", async ({ browser }) => {
  const page = await openGroupStudent(browser);
  await openCopiedFile(page); // "Show first match" is already on the first section (lines 14–32)
  await page.locator("body").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("]");
  await expect(page.getByTestId("section-popover")).toContainText("Lines 35–40");
  await page.keyboard.press("]");
  await expect(page.getByTestId("section-popover")).toContainText("Lines 14–32");
  await page.keyboard.press("[");
  await expect(page.getByTestId("section-popover")).toContainText("Lines 35–40");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("section-popover")).toBeHidden();
});

test("the queue shows 'Copy group of 3' with the members; the full compare page works", async ({ browser }) => {
  const page = await signIn(browser, ALPHA);
  await page.goto(`/queue/${t2()}`);
  const chip = page.locator(`[data-testid=queue-row][data-student="${s01().fullName}"]`).getByTestId("copy-group-chip");
  await expect(chip).toHaveText("Copy group of 3");
  await expect(chip).toHaveAttribute("title", new RegExp(`${demo.students[8].fullName}.*${demo.students[16].fullName}|${demo.students[16].fullName}.*${demo.students[8].fullName}`));
  const peers = [demo.students[8].id, demo.students[16].id].join(",");
  await page.goto(`/review/${t2()}/${s01().id}/compare?peers=${peers}&file=random_walker.py`);
  await expect(page.getByTestId("compare-column")).toHaveCount(3);
  await expect(page.getByTestId("compare-column").first().locator('[data-line="20"][data-match="0,1"]')).toHaveCount(1);
});

test("admins see the group on the similarity page and compare all from there", async ({ browser }) => {
  const page = await signIn(browser, ADMIN);
  await page.goto(`/admin/similarity/${t2()}?view=groups`);
  const group = page.getByTestId("copy-group").filter({ hasText: s01().fullName });
  await expect(group.getByTestId("copy-group-chip")).toHaveText("Copy group of 3");
  await expect(group).toContainText(demo.students[8].fullName);
  await expect(group).toContainText(demo.students[16].fullName);
  await group.getByTestId("group-compare-all").click();
  await expect(page.getByTestId("compare-column")).toHaveCount(3);
});

test("a grader who does not hold the student is refused on the compare page and the API", async ({ browser }) => {
  const db = e2eDb();
  const alpha = db.select().from(users).where(eq(users.email, ALPHA)).get()!;
  expect(db.select().from(allocations).where(and(eq(allocations.taskId, t2()), eq(allocations.studentId, s01().id), eq(allocations.graderId, alpha.id))).get()).toBeTruthy();
  const page = await signIn(browser, BRAVO);
  const peers = [demo.students[8].id, demo.students[16].id].join(",");
  await page.goto(`/review/${t2()}/${s01().id}/compare?peers=${peers}&file=random_walker.py`);
  await expect(page.getByText("This student is not allocated to you")).toBeVisible();
  await expect(page.getByTestId("compare-column")).toHaveCount(0);
  const api = await page.request.get(`/review/${t2()}/${s01().id}/peer?peers=${peers}&file=random_walker.py`);
  expect(api.status()).toBe(403);
});

test("the API refuses peers and files outside the student's flagged matches, and path traversal", async ({ browser }) => {
  const page = await signIn(browser, ALPHA);
  await page.goto(`/review/${t2()}/${s01().id}`);
  await expect(page.getByTestId("report-checks")).toBeVisible({ timeout: 45_000 });
  const base = `/review/${t2()}/${s01().id}/peer`;
  const ok = await page.request.get(`${base}?peers=${demo.students[8].id},${demo.students[16].id}&file=random_walker.py`);
  expect(ok.status()).toBe(200);
  const body = (await ok.json()) as { peers: { name: string; regions: unknown[] }[] };
  expect(body.peers).toHaveLength(2);
  expect(body.peers[0].regions.length).toBeGreaterThan(0);
  const notAMatch = await page.request.get(`${base}?peers=${demo.students[3].id}&file=random_walker.py`);
  expect(notAMatch.status()).toBe(403);
  for (const file of ["../../etc/passwd", "ias0220_912345/../package.xml", "package.xml", "/etc/passwd"]) {
    const res = await page.request.get(`${base}?peers=${demo.students[8].id}&file=${encodeURIComponent(file)}`);
    expect(res.status(), file).toBe(403);
  }
  expect((await page.request.get(`${base}?peers=${[1, 2, 3, 4].join(",")}&file=random_walker.py`)).status()).toBeGreaterThanOrEqual(400);
  expect((await page.request.get(`${base}?peers=x&file=random_walker.py`)).status()).toBe(400);
});

test("with the keyboard alone: ] to a section, Enter into its popover, Enter on Compare this section", async ({ browser }) => {
  const page = await openGroupStudent(browser);
  await openCopiedFile(page);
  await page.locator("body").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("]");
  await expect(page.getByTestId("section-popover")).toContainText("Lines 35–40");
  await page.keyboard.press("Enter"); // on the marker: moves into the popover
  await expect(page.getByTestId("compare-section")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("compare-dialog").getByTestId("compare-column")).toHaveCount(3);
  await expect(page.getByTestId("compare-section-state")).toContainText("Section 2 of 2");
});

test("the reviewer's list shows 'Copy group of 3' on a submitted grade of a student in the group", async ({ browser }) => {
  gradeForScreens(demo, 0); // Student 01's grader submits: the grade waits in the review list
  const page = await signIn(browser, ADMIN);
  await page.goto(`/admin/review?tab=to_review&task=${t2()}`);
  const row = page.getByTestId("review-row").filter({ hasText: s01().fullName });
  const chip = row.getByTestId("copy-group-chip");
  await expect(chip).toHaveText("Copy group of 3");
  await expect(chip).toHaveAttribute("title", new RegExp(demo.students[8].fullName));
  // every chip on the list belongs to the one group; rows of students outside it have none
  for (const text of await page.getByTestId("copy-group-chip").allTextContents()) expect(text).toBe("Copy group of 3");
  const rows = await page.getByTestId("review-row").count();
  expect(await page.getByTestId("copy-group-chip").count()).toBeLessThanOrEqual(rows);
});

test("a peer who resubmits drops out of the notice, the compare view and the group until re-analysis", async ({ browser }) => {
  const db = e2eDb();
  const peer = demo.students[8];
  const sub = db.select().from(submissions).where(and(eq(submissions.taskId, t2()), eq(submissions.studentId, peer.id))).get()!;
  db.update(submissions).set({ versionHash: `${sub.versionHash}-resubmitted` }).where(eq(submissions.id, sub.id)).run();
  const page = await signIn(browser, ALPHA);
  await page.goto(`/review/${t2()}/${s01().id}?view=1`);
  await expect(page.getByTestId("report-checks")).toBeVisible({ timeout: 45_000 });
  await expect(page.getByTestId("copy-stale")).toContainText(`Peer resubmitted — re-analyse to compare: ${peer.fullName}`);
  const api = await page.request.get(`/review/${t2()}/${s01().id}/peer?peers=${peer.id}&file=random_walker.py`);
  expect(api.status()).toBe(400);
  expect(((await api.json()) as { error: string }).error).toContain("Peer resubmitted — re-analyse to compare");
  const still = await page.request.get(`/review/${t2()}/${s01().id}/peer?peers=${demo.students[16].id}&file=random_walker.py`);
  expect(still.status()).toBe(200);
  await page.goto(`/queue/${t2()}`);
  await expect(page.locator(`[data-testid=queue-row][data-student="${s01().fullName}"]`).getByTestId("copy-group-chip")).toHaveText("Copy group of 2");
});
