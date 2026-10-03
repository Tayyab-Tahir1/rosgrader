import { type Browser, type BrowserContext, expect, type Locator, type Page, test } from "@playwright/test";
import { and, eq, inArray } from "drizzle-orm";
import type { DemoCourse } from "@/lib/allocation/testing/demo-course";
import { aiKeys, allocations, users } from "@/lib/db/schema";
import { FAKE_GEMINI_KEY } from "./support/ai-constants";
import { closeContexts, newContext } from "./support/contexts";
import { e2eDb, prepareReview, seedCourse } from "./support/seed";

/**
 * S21: one-step AI key setup on the grading page (a fake Gemini-shaped key against the loopback fake provider) and the
 * per-user text size / code zoom — no flash of the wrong size, it follows the account to a new browser, and the code
 * viewers stay aligned when zoomed. Synthetic data only.
 */
test.describe.configure({ mode: "serial" });
test.afterEach(closeContexts);

const ALPHA = "grader.alpha@example.test";
const CHARLIE = "grader.charlie@example.test";
const DELTA = "grader.delta@example.test";

let demo: DemoCourse;
test.beforeAll(() => {
  demo = seedCourse();
  prepareReview(demo, []); // Students 01, 09 and 17 hold the same archive (a copy group of three)
});
// leave the shared e2e database as the other specs expect it
test.afterAll(() => {
  const db = e2eDb();
  const ids = db.select({ id: users.id }).from(users).where(inArray(users.email, [ALPHA, CHARLIE, DELTA])).all().map((u) => u.id);
  db.update(users).set({ textSize: "m", codeZoom: 100 }).where(inArray(users.id, ids)).run();
});

/**
 * Records the html size attributes at the moment the current page's main content first exists (before it can paint).
 * A client-side navigation replaces <main>, so each new one is measured again (the sign-in page has its own).
 */
const FIRST_CONTENT_PROBE = () => {
  const w = window as unknown as { __firstContent?: { text: string | null; zoom: string | null; fontSize: string } };
  let seen: Element | null = null;
  new MutationObserver(() => {
    const main = document.getElementById("main");
    if (!main || main === seen) return;
    seen = main;
    const html = document.documentElement;
    w.__firstContent = { text: html.getAttribute("data-text"), zoom: html.getAttribute("data-code-zoom"), fontSize: getComputedStyle(html).fontSize };
  }).observe(document, { childList: true, subtree: true });
};
const firstContent = (page: Page) => page.evaluate(() => (window as unknown as { __firstContent?: { text: string | null; zoom: string | null; fontSize: string } }).__firstContent);

async function signIn(browser: Browser, email: string, context?: BrowserContext): Promise<Page> {
  const ctx = context ?? (await newContext(browser));
  await ctx.addInitScript(FIRST_CONTENT_PROBE);
  const page = await ctx.newPage();
  await page.goto("/login");
  await page.getByLabel("Or type any email").fill(email);
  await page.getByRole("region", { name: "Development sign-in" }).getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/);
  return page;
}

const userRow = (email: string) => e2eDb().select().from(users).where(eq(users.email, email)).get()!;
/** Paste a key the way a grader does: the paste alone submits it. */
async function pasteKey(input: Locator, key: string) {
  await input.fill(key);
  await input.dispatchEvent("paste");
}

test("the grading page offers one-step key setup: a pasted Gemini-shaped key is tested, then saved, and the panel turns on", async ({ browser }) => {
  const charlie = demo.graders[2];
  expect(charlie.email).toBe(CHARLIE);
  const db = e2eDb();
  db.delete(aiKeys).where(eq(aiKeys.userId, charlie.id)).run();
  const mine = db.select().from(allocations).where(and(eq(allocations.taskId, demo.tasks.t2.id), eq(allocations.graderId, charlie.id))).all();
  const page = await signIn(browser, CHARLIE);
  await page.goto(`/review/${demo.tasks.t2.id}/${mine[0].studentId}`);
  await expect(page.getByTestId("report-checks")).toBeVisible({ timeout: 45_000 });

  const panel = page.getByTestId("ai-panel");
  const setup = panel.getByTestId("quick-key-setup");
  await expect(setup).toBeVisible();
  const get = setup.getByTestId("quick-key-get");
  await expect(get).toHaveAttribute("href", "https://aistudio.google.com/apikey");
  await expect(get).toHaveAttribute("target", "_blank");
  await expect(get).toHaveAttribute("rel", /noopener/);
  await expect(setup.getByRole("list", { name: "Steps" }).getByRole("listitem")).toHaveCount(3);

  // a wrong key: explained plainly, nothing saved, the field emptied
  const input = setup.getByTestId("quick-key-input");
  await pasteKey(input, "AIzaWRONG-e2e-not-a-real-key-000000000");
  await expect(setup.getByTestId("quick-key-error")).toContainText("not accepted");
  await expect(input).toHaveValue("");
  expect(db.select().from(aiKeys).where(eq(aiKeys.userId, charlie.id)).all()).toHaveLength(0);

  // an unrecognised key asks for the provider instead of guessing
  await pasteKey(input, "unknown-prefix-key-1234567890");
  await expect(setup.getByTestId("quick-key-provider")).toBeVisible();
  await expect(setup.getByTestId("quick-key-error")).toContainText("couldn't tell which provider");

  // the right key: tested against the (fake) provider and saved; the panel becomes the suggestions panel
  await pasteKey(input, FAKE_GEMINI_KEY);
  await expect(panel.getByTestId("ai-suggest")).toBeVisible({ timeout: 30_000 });
  const saved = db.select().from(aiKeys).where(eq(aiKeys.userId, charlie.id)).all();
  expect(saved.map((k) => k.provider)).toEqual(["gemini"]);
  expect(saved[0].encKey).not.toContain(FAKE_GEMINI_KEY);
  expect(await page.content()).not.toContain(FAKE_GEMINI_KEY);

  // Profile shows it as saved; the advanced form stays folded under More options
  await page.goto("/profile");
  await expect(page.getByTestId("ai-saved-key")).toContainText("Google Gemini");
  await expect(page.getByTestId("ai-add-key")).toBeHidden();
});

test("Large text applies before the content paints and follows the account to a new browser", async ({ browser }) => {
  const page = await signIn(browser, DELTA);
  await page.goto("/profile");
  expect(await firstContent(page)).toMatchObject({ text: "m", fontSize: "16px" });
  await page.getByTestId("text-size-l").click();
  await expect(page.locator("html")).toHaveAttribute("data-text", "l");
  await expect(page.getByTestId("text-size-l")).toHaveAttribute("aria-checked", "true");
  await expect.poll(() => userRow(DELTA).textSize).toBe("l");

  // a reload in the same browser: the pre-paint script has it before anything renders
  await page.reload();
  expect(await firstContent(page)).toMatchObject({ text: "l", fontSize: "18px" });

  // a brand-new browser context (nothing stored): the saved value still arrives with the first HTML
  const fresh = await newContext(browser);
  const again = await signIn(browser, DELTA, fresh);
  expect(await firstContent(again)).toMatchObject({ text: "l", fontSize: "18px" });
  await again.goto("/profile");
  expect(await firstContent(again)).toMatchObject({ text: "l", fontSize: "18px" });
  await expect(again.getByTestId("text-size-l")).toHaveAttribute("aria-checked", "true");

  // the quick toggle in the user menu changes it back
  await again.getByRole("button", { name: /Account menu/ }).click();
  await again.getByTestId("menu-text-size-m").click();
  await expect(again.locator("html")).toHaveAttribute("data-text", "m");
  await expect.poll(() => userRow(DELTA).textSize).toBe("m");
  // nothing overflows the page at Large
  await again.keyboard.press("Escape");
  await again.getByTestId("text-size-l").click();
  // with the advanced key form open too: it is the widest part of the page
  await again.getByTestId("ai-more-options").locator("summary").click();
  for (const width of [1440, 390]) {
    await again.setViewportSize({ width, height: 900 });
    expect(await pageOverflow(again), `sideways overflow at Large, ${width} px`).toEqual([]);
  }
  // the radio group is one tab stop; arrow keys move and choose
  await again.getByTestId("text-size-l").focus();
  await again.keyboard.press("ArrowLeft");
  await expect(again.locator("html")).toHaveAttribute("data-text", "m");
  await expect(again.getByTestId("text-size-m")).toBeFocused();
  await expect(again.getByTestId("text-size-l")).toHaveAttribute("tabindex", "-1");
});

/** Elements sticking out past the page's right edge (empty when the page doesn't scroll sideways). */
const pageOverflow = (page: Page) =>
  page.evaluate(() => {
    const html = document.documentElement;
    if (html.scrollWidth <= html.clientWidth) return [];
    const edge = html.clientWidth + 1;
    return [...document.querySelectorAll("body *")]
      .filter((el) => el.getBoundingClientRect().right > edge)
      .slice(0, 8)
      .map((el) => `${el.tagName.toLowerCase()}[${el.getAttribute("data-testid") ?? ""}] "${(el.textContent ?? "").trim().slice(0, 40)}" right=${Math.round(el.getBoundingClientRect().right)}`);
  });

/** The scroll box of a code viewer and the top of a line inside it, in viewport px. */
const rowTop = (scope: Locator, line: number) => scope.locator(`[data-line="${line}"]`).evaluate((el) => el.getBoundingClientRect().top);

test("at 150 % code zoom, jump-to-section centres the section and the compare view stays aligned", async ({ browser }) => {
  const page = await signIn(browser, ALPHA);
  await page.goto(`/review/${demo.tasks.t2.id}/${demo.students[0].id}`);
  await expect(page.getByTestId("report-checks")).toBeVisible({ timeout: 45_000 });
  await page.getByTestId("copy-popup").getByTestId("copy-popup-first").click();
  await expect(page.getByTestId("copy-notice")).toBeVisible();

  // A+ four times: 100 → 110 → 125 → 140 → 150 %; the app text size is untouched
  const zoom = page.getByTestId("code-zoom").first();
  for (let i = 0; i < 4; i += 1) await zoom.getByTestId("code-zoom-in").click();
  await expect(zoom.getByTestId("code-zoom-reset")).toHaveText("150%");
  await expect(page.locator("html")).toHaveAttribute("data-text", "m");
  await expect.poll(() => userRow(ALPHA).codeZoom).toBe(150);
  const row = page.locator('[data-line="20"]');
  expect(await row.evaluate((el) => el.getBoundingClientRect().height)).toBe(30);
  expect(await row.evaluate((el) => getComputedStyle(el).fontSize)).toBe("18.72px");

  // ] jumps to the next copied section and puts its first line mid-pane, at this row height
  const box = page.locator('[aria-label^="Source of"]').first();
  await box.evaluate((el) => (el.scrollTop = 0));
  await page.keyboard.press("]");
  // the section it landed on is the one whose marker now has the focus (it steps on from the section the pop-up opened)
  const marker = page.locator("[data-marker]:focus");
  await expect(marker).toHaveCount(1);
  const first = Number(await marker.evaluate((el) => el.closest("[data-line]")!.getAttribute("data-line")));
  await expect
    .poll(async () => {
      const b = await box.boundingBox();
      return Math.abs((await rowTop(page.locator("body"), first)) - (b!.y + b!.height / 2));
    })
    .toBeLessThanOrEqual(30);

  // Ctrl + minus inside the viewer zooms the code (not the page) and keeps the section in view
  await box.focus();
  await page.keyboard.press("Control+-");
  await expect(zoom.getByTestId("code-zoom-reset")).toHaveText("140%");
  await expect(page.locator(`[data-line="${first}"]`)).toBeInViewport();
  await page.keyboard.press("Control+=");
  await expect(zoom.getByTestId("code-zoom-reset")).toHaveText("150%");

  // compare: three identical copies, so aligned columns show every line at the same height
  await page.locator('[data-line="30"]').hover();
  await page.getByTestId("compare-section").click();
  const dialog = page.getByTestId("compare-dialog");
  const columns = dialog.getByTestId("compare-column");
  await expect(columns).toHaveCount(3);
  const aligned = async (line: number) => {
    const tops = await Promise.all([0, 1, 2].map((c) => rowTop(columns.nth(c), line)));
    return Math.max(...tops) - Math.min(...tops);
  };
  await expect(columns.nth(0).locator('[data-line="16"]')).toBeInViewport();
  await expect.poll(() => aligned(16)).toBeLessThanOrEqual(1);
  expect(await columns.nth(1).locator('[data-line="16"]').evaluate((el) => el.getBoundingClientRect().height)).toBe(30);

  // scrolling a peer column moves the others with it
  await columns.nth(2).locator(".overflow-auto").evaluate((el) => (el.scrollTop = 25 * 30));
  await expect.poll(() => aligned(30)).toBeLessThanOrEqual(1);
  await expect(columns.nth(0).locator('[data-line="30"]')).toBeInViewport();

  // zooming inside the dialog keeps the columns aligned, on the same line
  await dialog.getByTestId("code-zoom").getByTestId("code-zoom-out").click();
  await expect(dialog.getByTestId("code-zoom-reset")).toHaveText("140%");
  await expect.poll(() => aligned(30)).toBeLessThanOrEqual(1);
  await expect(columns.nth(0).locator('[data-line="30"]')).toBeInViewport();
});
