import { type Browser, expect, type Page, test } from "@playwright/test";
import { and, eq, like } from "drizzle-orm";
import { notifications, users } from "@/lib/db/schema";
import type { TextSize } from "@/lib/db/appearance-values";
import { closeContexts, newContext } from "./support/contexts";
import { e2eDb, seedCourse } from "./support/seed";

/**
 * S22: the top bar on a phone — 320, 375 and 390 px wide, at every text size — never scrolls the page sideways, and
 * the notifications count and the account menu stay on screen and usable. Synthetic data only.
 */
test.describe.configure({ mode: "serial" });
test.afterEach(closeContexts);

const ADMIN = "admin.bootstrap@example.test";
const DEDUPE = "e2e-shell-narrow-";
const adminRow = () => e2eDb().select().from(users).where(eq(users.email, ADMIN)).get()!;

test.beforeAll(() => {
  seedCourse();
  const db = e2eDb();
  const { id } = adminRow();
  // over 99 unread: the widest badge ("99+")
  const at = new Date();
  for (let i = 0; i < 120; i++) {
    db.insert(notifications)
      .values({ userId: id, kind: "assigned", payload: { title: "Assigned", body: "A synthetic notification", link: "/queue" }, dedupeKey: `${DEDUPE}${i}`, createdAt: at })
      .onConflictDoNothing()
      .run();
  }
});
test.afterAll(() => {
  const db = e2eDb();
  const { id } = adminRow();
  db.delete(notifications).where(and(eq(notifications.userId, id), like(notifications.dedupeKey, `${DEDUPE}%`))).run();
  db.update(users).set({ textSize: "m" }).where(eq(users.id, id)).run();
});

async function signIn(browser: Browser, width: number): Promise<Page> {
  const ctx = await newContext(browser, { viewport: { width, height: 740 } });
  const page = await ctx.newPage();
  await page.goto("/login");
  await page.getByLabel("Or type any email").fill(ADMIN);
  await page.getByRole("region", { name: "Development sign-in" }).getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/);
  return page;
}

/**
 * How far the page scrolls sideways and how far the top bar's own controls reach past the right edge, in px (0 =
 * fits); the visible bar controls that stick out are named, so a failure says which one.
 */
const overflow = (page: Page) =>
  page.evaluate(() => {
    const html = document.documentElement;
    const width = html.clientWidth;
    const header = document.querySelector("header")!;
    // what the bar shows (screen-reader-only text is a 1 px box)
    const shown = [header, ...header.querySelectorAll("*")].filter((e) => e.getBoundingClientRect().width > 1);
    const past = shown.filter((e) => e.getBoundingClientRect().right > width + 0.5);
    const outermost = past.filter((e) => !past.includes(e.parentElement!));
    const right = Math.max(...shown.map((e) => e.getBoundingClientRect().right));
    const name = (e: Element) => e.getAttribute("aria-label") ?? e.getAttribute("data-testid") ?? `${e.tagName.toLowerCase()} “${(e.textContent ?? "").trim().slice(0, 30)}”`;
    return { page: html.scrollWidth - width, header: Math.max(0, Math.ceil(right - width - 0.5)), sticksOut: outermost.map(name) };
  });

for (const size of ["s", "m", "l"] as TextSize[]) {
  test(`the top bar fits 320, 375 and 390 px with text size ${size.toUpperCase()}`, async ({ browser }) => {
    e2eDb().update(users).set({ textSize: size }).where(eq(users.email, ADMIN)).run();
    for (const width of [320, 375, 390]) {
      const page = await signIn(browser, width);
      await expect(page.locator("html")).toHaveAttribute("data-text", size);
      // the landing page: its progress matrix is wider than a phone, but the bar itself must fit
      expect((await overflow(page)).header, `${width} px, ${size}: the bar`).toBe(0);
      // a plain page: nothing scrolls sideways at all
      await page.goto("/profile");
      await expect(page.locator("html")).toHaveAttribute("data-text", size);
      expect(await overflow(page), `${width} px, ${size}: /profile`).toEqual({ page: 0, header: 0, sticksOut: [] });

      const bell = page.getByTestId("notifications-bell");
      // at least the 120 seeded here (earlier specs may have left the admin more)
      await expect(bell).toHaveAccessibleName(/^Notifications, [1-9]\d{2,} unread$/);
      await expect(bell.getByTestId("unread-count")).toHaveText("99+");
      for (const control of [bell, page.getByRole("button", { name: /^Account menu for/ })]) {
        await expect(control).toBeInViewport({ ratio: 1 });
      }
      await page.getByRole("button", { name: /^Account menu for/ }).click();
      await expect(page.getByRole("menu")).toBeInViewport();
      // the role badge left the bar at this width; the menu shows it
      await expect(page.getByRole("menu").locator("[data-role=admin]")).toBeVisible();
      await page.keyboard.press("Escape");
      await page.context().close();
    }
  });
}
