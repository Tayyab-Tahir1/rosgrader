import { expect, test } from "@playwright/test";

test("grading sheet demo: needs-you filter, keyboard answers, submit gated, then view mode", async ({ page }) => {
  const errors: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });
  await page.goto("/mockup/grading-sheet?as=grader&layout=full");
  const sheet = page.getByTestId("grading-sheet");
  const submit = sheet.getByTestId("sheet-submit");
  await expect(sheet.getByRole("tab", { name: /Needs you/ })).toHaveAttribute("aria-selected", "true");
  await expect(submit).toBeDisabled();
  await expect(sheet.getByTestId("sheet-progress")).toContainText("3 left");

  // Keyboard: n jumps to the first row needing input, a digit answers it.
  await sheet.getByRole("tab", { name: /Needs you/ }).focus();
  await page.keyboard.press("n");
  const diameter = sheet.getByRole("radiogroup", { name: "Wheel diameter is 0.10 m" });
  await expect(diameter.getByRole("radio", { name: /Yes/ })).toBeFocused();
  await page.keyboard.press("1");
  await expect(diameter.getByRole("radio", { name: /Yes/ })).toBeChecked();
  await expect(sheet.getByTestId("sheet-progress")).toContainText("2 left");

  await sheet.getByRole("combobox", { name: "Visual markers on wheels" }).selectOption("On one wheel");
  await sheet.getByRole("textbox", { name: /Comments to the student/ }).fill("Spacing is 0.30 m instead of 0.35 m.");
  await expect(submit).toBeEnabled();

  // Edited auto answer: shows what the checker said, undo restores it.
  await sheet.getByRole("tab", { name: /Auto — verify/ }).click();
  await sheet.getByRole("radiogroup", { name: "Wheel spacing is 0.35 m" }).getByText("Yes").click();
  await expect(sheet.getByTestId("edited-note")).toContainText("auto said No");
  await expect(sheet.getByRole("tab", { name: /Edited/ })).toContainText("1");
  await sheet.getByRole("button", { name: /Undo/ }).click();
  await expect(sheet.getByTestId("edited-note")).toHaveCount(0);

  await submit.click();
  await expect(sheet).toHaveAttribute("data-mode", "view");
  await expect(sheet.getByTestId("submitted-info")).toContainText("Submitted by Grader Alpha");
  await expect(sheet.getByRole("tablist")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("image zooms in a lightbox and the video exposes controls", async ({ page }) => {
  await page.goto("/mockup/grading-sheet?as=grader&mode=view");
  await page.getByRole("button", { name: /Zoom image/ }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Reference: spacing 0.35 m");
  await expect(dialog.getByRole("img")).toHaveAttribute("alt", /wheel spacing 0.35 m/);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("sheet-video")).toHaveAttribute("controls", "");
  await expect(page.getByTestId("sheet-video")).toHaveAttribute("preload", "metadata");
});

test("builder demo: add an item, reorder it by keyboard, lint blocks publishing", async ({ page }) => {
  await page.goto("/mockup/rubric-builder?as=admin");
  await expect(page.getByText("Ready to publish")).toBeVisible();
  const section = page.getByTestId("section-editor").first();
  await section.getByRole("button", { name: "Add item" }).click();
  await page.getByRole("menuitem", { name: "Dropdown" }).click();
  const items = section.getByTestId("item-editor");
  await expect(items).toHaveCount(3);
  await expect(items.nth(2)).toHaveAttribute("aria-label", /Dropdown/);
  // Alt+↑ from the new item's question (the keyboard path; the move buttons are unit-tested). A click here waited for
  // the button to be "stable" and timed out on loaded CI runners.
  await items.nth(2).getByLabel("Question", { exact: true }).press("Alt+ArrowUp");
  await expect(items.nth(1)).toHaveAttribute("aria-label", /Dropdown/);

  // Two options with the same label → error, Publish disabled until fixed.
  await items.nth(1).getByLabel("Option 2 label").fill("Option 1");
  await expect(page.getByTestId("lint-issues")).toContainText("two options with the same label");
  await expect(page.getByTestId("publish")).toBeDisabled();
  await items.nth(1).getByLabel("Option 2 label").fill("Option 2");
  await expect(page.getByTestId("publish")).toBeEnabled();
  await expect(page.getByTestId("save-state")).toContainText(/Saved/);

  // The live preview shows the new question.
  const preview = page.getByRole("complementary", { name: "Preview as grader" });
  // Enter on the focused tab, not a click: on CI the click's "stable" wait stalled here too (see the Alt+↑ note above)
  await preview.getByRole("tab", { name: /All/ }).press("Enter");
  await expect(preview.getByText("New question")).toBeVisible();
});
