import { rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { type Browser, expect, type Page, test } from "@playwright/test";
import { seedCourse } from "./support/seed";
import { closeContexts, newContext } from "./support/contexts";

/** S13: Admin → Storage, the cleanup, the 80 % disk warning, and the installable app's public files. */
test.describe.configure({ mode: "serial" });

const DISK = path.join(process.env.E2E_DATA_DIR!, "e2e-disk.json");

test.beforeAll(() => {
  seedCourse();
});
test.afterEach(async () => {
  rmSync(DISK, { force: true });
  await closeContexts();
});

async function signIn(browser: Browser, email: string): Promise<Page> {
  const page = await (await newContext(browser)).newPage();
  await page.goto("/login");
  await page.getByLabel("Or type any email").fill(email);
  await page.getByRole("region", { name: "Development sign-in" }).getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/);
  return page;
}

test("admins see disk use per category, run the cleanup and get its result", async ({ browser }) => {
  writeFileSync(DISK, JSON.stringify({ usedPercent: 42 })); // the real disk of the test machine may be fuller
  const admin = await signIn(browser, "admin.bootstrap@example.test");
  await admin.goto("/admin/storage");
  await expect(admin.getByRole("heading", { name: "Storage", level: 1 })).toBeVisible();
  for (const key of ["submissions", "media", "reports", "database", "backups", "temp"]) await expect(admin.getByTestId(`usage-${key}`)).toBeVisible();
  await expect(admin.getByTestId("disk-warning")).toHaveCount(0);
  await admin.getByTestId("run-cleanup").click();
  await expect(admin.getByText("Cleanup finished.")).toBeVisible();
  await expect(admin.getByTestId("cleanup-run").first()).toContainText("manual");
  await expect(admin.getByTestId("cleanup-freed").first()).toBeVisible();
  await expect(admin.getByRole("link", { name: /Storage/ })).toBeVisible();
});

test("from 80 % disk use admins get a warning on every page; graders never do and cannot open Storage", async ({ browser }) => {
  writeFileSync(DISK, JSON.stringify({ usedPercent: 86 }));
  const admin = await signIn(browser, "admin.bootstrap@example.test");
  await admin.goto("/admin/storage");
  await expect(admin.getByTestId("disk-warning")).toContainText("86% full");
  await admin.goto("/admin/overview");
  await expect(admin.getByTestId("disk-banner")).toContainText("86% full");

  const grader = await signIn(browser, "grader.alpha@example.test");
  await grader.goto("/queue");
  await expect(grader.getByTestId("disk-banner")).toHaveCount(0);
  await grader.goto("/admin/storage");
  await expect(grader.getByRole("heading", { name: "Storage", level: 1 })).toHaveCount(0);
});

test("the manifest and the service worker load signed out; other files still need a session", async ({ request }) => {
  const manifest = await request.get("/manifest.webmanifest", { maxRedirects: 0 });
  expect(manifest.status()).toBe(200);
  expect((await manifest.json()) as Record<string, unknown>).toMatchObject({ name: "ROSGrader", display: "standalone", start_url: "/queue" });
  const sw = await request.get("/sw.js", { maxRedirects: 0 });
  expect(sw.status()).toBe(200);
  expect(sw.headers()["cache-control"]).toContain("no-cache");
  expect((await request.get("/icons/icon-192.png", { maxRedirects: 0 })).status()).toBe(200);
  const gated = await request.get("/admin/x.png", { maxRedirects: 0 });
  expect(gated.status()).toBe(307);
  expect(gated.headers().location).toMatch(/\/login\?next=/);
});

test("signing out lands on the login page, which empties the service worker's cache", async ({ browser }) => {
  const admin = await signIn(browser, "admin.bootstrap@example.test");
  // something in the worker's cache, as after browsing (the dev server's assets are not content-hashed)
  await admin.evaluate(async () => (await caches.open("rosgrader-static-v1")).put("/icons/icon-192.png", new Response("x")));
  expect(await admin.evaluate(async () => (await caches.keys()).length)).toBeGreaterThan(0);
  await admin.goto("/logout");
  await admin.getByRole("button", { name: /sign out/i }).click();
  await expect(admin).toHaveURL(/\/login\?signedout=1$/, { timeout: 5_000 });
  // no Clear-Site-Data (it can hold the redirect back in a real browser); InstallHint empties the worker's cache
  const res = await admin.request.get("/login?signedout=1", { maxRedirects: 0 });
  expect(res.headers()["clear-site-data"]).toBeUndefined();
  await expect.poll(() => admin.evaluate(async () => (await caches.keys()).length)).toBe(0);
  await admin.goto("/admin/storage");
  await expect(admin).toHaveURL(/\/login\?next=/);
});
