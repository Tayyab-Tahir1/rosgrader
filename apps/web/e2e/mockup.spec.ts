import { expect, test } from "@playwright/test";

const ROUTES = [
  "/mockup",
  "/mockup/login",
  "/mockup/login?state=mfa-number",
  "/mockup/login?state=push-wait",
  "/mockup/login?state=totp",
  "/mockup/queue",
  "/mockup/review",
  "/mockup/review?confirm=1",
  "/mockup/overview",
  "/mockup/overview?as=grader",
  "/mockup/users",
  "/mockup/users?invite=link",
  "/about",
];

for (const route of ROUTES) {
  test(`renders ${route} without console errors`, async ({ page }) => {
    const errors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });
    page.on("pageerror", (err) => errors.push(String(err)));
    await page.goto(route);
    await page.waitForLoadState("networkidle");
    await expect(page.locator("h1").first()).toBeVisible();
    expect(errors).toEqual([]);
  });
}

test("queue supports j/k and Enter", async ({ page }) => {
  await page.goto("/mockup/queue");
  const rows = page.getByTestId("queue-row");
  await expect(rows.first()).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("j");
  await page.keyboard.press("j");
  await expect(rows.nth(2)).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("k");
  await expect(rows.nth(1)).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/mockup\/review\?student=/);
});

test("evidence links jump to the file and line", async ({ page }) => {
  await page.goto("/mockup/review");
  await page.getByRole("button", { name: "position_calculator.py:41" }).click();
  await expect(page.locator('[data-line="41"]')).toHaveClass(/bg-fail-bg/);
});

test("role toggle switches the navigation", async ({ page }) => {
  await page.goto("/mockup/overview?as=admin");
  await expect(page.getByRole("navigation", { name: "Admin navigation" })).toBeVisible();
  await page.getByRole("group", { name: "View mockup as" }).getByRole("link", { name: "grader" }).click();
  await expect(page.getByRole("navigation", { name: "Grader navigation" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Admins only" })).toBeVisible();
});

test("theme toggle switches to dark and back", async ({ page }) => {
  await page.goto("/mockup/queue");
  await page.getByRole("button", { name: "Switch to dark theme" }).click();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await page.getByRole("button", { name: "Switch to light theme" }).click();
  await expect(page.locator("html")).not.toHaveClass(/dark/);
});

test("pages carry a nonce CSP and the security headers", async ({ page }) => {
  const response = await page.goto("/login");
  const headers = response!.headers();
  expect(headers["content-security-policy"]).toMatch(/script-src 'self' 'nonce-[^']+' 'strict-dynamic'/);
  expect(headers["x-content-type-options"]).toBe("nosniff");
  expect(headers["x-frame-options"]).toBe("DENY");
  expect(headers["permissions-policy"]).toContain("camera=()");
  expect((await page.request.get("/about")).headers()["referrer-policy"]).toBe("strict-origin-when-cross-origin");
});
