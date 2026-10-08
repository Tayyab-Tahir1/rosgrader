import { type Browser, expect, type Page, test } from "@playwright/test";
import { and, eq } from "drizzle-orm";
import type { DemoCourse } from "@/lib/allocation/testing/demo-course";
import { allocations } from "@/lib/db/schema";
import { closeContexts, newContext } from "./support/contexts";
import { e2eDb, prepareReview, seedCourse } from "./support/seed";

/**
 * S36 review workspace: resizable panes (kept across reloads), screenshots full screen with zoom, and file
 * responses the browser can keep (versioned URL, ETag → 304).
 */
test.describe.configure({ mode: "serial" });
test.afterEach(closeContexts);

let demo: DemoCourse;
test.beforeAll(() => {
  demo = seedCourse();
  prepareReview(demo);
});

async function openStudent(browser: Browser): Promise<Page> {
  const page = await (await newContext(browser, { viewport: { width: 1440, height: 900 } })).newPage();
  await page.goto("/login");
  await page.getByLabel("Or type any email").fill("grader.bravo@example.test");
  await page.getByRole("region", { name: "Development sign-in" }).getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/);
  const bravo = demo.graders.find((g) => g.email === "grader.bravo@example.test")!;
  const alloc = e2eDb()
    .select()
    .from(allocations)
    .where(and(eq(allocations.taskId, demo.tasks.t2.id), eq(allocations.graderId, bravo.id)))
    .get()!;
  await page.goto(`/review/${demo.tasks.t2.id}/${alloc.studentId}`);
  await expect(page.getByRole("tree", { name: "Submission files" })).toBeVisible({ timeout: 45_000 });
  return page;
}

const width = (page: Page, label: string) => page.getByRole("complementary", { name: label }).evaluate((el) => Math.round(el.getBoundingClientRect().width));

test("the panes resize by dragging or with the keyboard, keep their width after a reload, and reset on double-click", async ({ browser }) => {
  const page = await openStudent(browser);
  const files = page.getByTestId("resize-files");
  const before = await width(page, "Files");
  const box = (await files.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + 200);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 120, box.y + 200, { steps: 6 });
  await page.mouse.up();
  await expect.poll(() => width(page, "Files")).toBe(before + 120);

  const sheet = page.getByTestId("resize-sheet");
  const sheetBefore = await width(page, "Report and grading sheet");
  await sheet.focus();
  await page.keyboard.press("ArrowLeft");
  await expect.poll(() => width(page, "Report and grading sheet")).toBe(sheetBefore + 16);

  await page.reload();
  await expect(page.getByRole("tree", { name: "Submission files" })).toBeVisible();
  expect(await width(page, "Files")).toBe(before + 120);
  expect(await width(page, "Report and grading sheet")).toBe(sheetBefore + 16);

  await page.getByTestId("resize-files").dblclick();
  await expect.poll(() => width(page, "Files")).toBe(before);
});

test("a screenshot opens full screen: zoom, next / previous, Escape; the gallery shows a fading-in preview", async ({ browser }) => {
  const page = await openStudent(browser);
  await page.getByRole("tab", { name: /Screenshots/ }).click();
  const thumbs = page.getByTestId("screenshot-open");
  await expect(thumbs).toHaveCount(2);
  await expect(thumbs.first().locator("img")).toHaveAttribute("data-loaded", "true");
  expect(await thumbs.first().locator("img").getAttribute("src")).toMatch(/[?&]v=[^&]+.*&w=1200|[?&]w=1200/);

  await thumbs.first().click();
  const box = page.getByTestId("image-lightbox");
  await expect(box).toBeVisible();
  await expect(box.getByTestId("lightbox-position")).toHaveText("1 / 2");
  await box.getByRole("button", { name: "Zoom in" }).click();
  await expect(box.getByTestId("lightbox-zoom")).toHaveText("140%");
  await box.getByTestId("lightbox-stage").dblclick();
  await expect(box.getByTestId("lightbox-zoom")).toHaveText("100%");
  await page.keyboard.press("ArrowRight");
  await expect(box.getByTestId("lightbox-position")).toHaveText("2 / 2");
  // the original replaces the preview once it has loaded
  await expect(box.getByTestId("lightbox-image")).toHaveAttribute("data-full", "true");
  await page.keyboard.press("Escape");
  await expect(box).toBeHidden();
});

test("file responses carry an ETag: a versioned URL may be kept, and a repeat answers 304 without the bytes", async ({ browser }) => {
  const page = await openStudent(browser);
  await page.getByRole("tab", { name: /Screenshots/ }).click();
  const src = (await page.getByTestId("screenshot-open").first().locator("img").getAttribute("src"))!;
  const full = new URL(src, page.url());
  full.searchParams.delete("w");
  const first = await page.request.get(full.toString());
  expect(first.status()).toBe(200);
  expect(first.headers()["cache-control"]).toBe("private, max-age=600");
  const etag = first.headers()["etag"];
  expect(etag).toMatch(/^"[\w-]+"$/);
  const again = await page.request.get(full.toString(), { headers: { "if-none-match": etag } });
  expect(again.status()).toBe(304);
  // an old or missing version is checked again each time
  full.searchParams.set("v", "an-older-version");
  expect((await page.request.get(full.toString())).headers()["cache-control"]).toBe("private, no-cache");
  // only the listed preview widths
  full.searchParams.set("w", "333");
  expect((await page.request.get(full.toString())).status()).toBe(400);
});
