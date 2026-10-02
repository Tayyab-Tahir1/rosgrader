import { describe, expect, it } from "vitest";
import { MASK, maskPageText, maskText, pageSignature } from "../src/pagetext";

describe("maskText", () => {
  it("masks emails, phone-like strings and digit runs of three or more", () => {
    expect(maskText("Mail a.b@taltech.ee now", 80)).toBe(`Mail ${MASK} now`);
    expect(maskText("Call +372 5555 1234 or (555) 123-4567", 80)).toBe(`Call ${MASK} or ${MASK}`);
    expect(maskText("Enter code 482913", 80)).toBe(`Enter code ${MASK}`);
    expect(maskText("Step 2 of 12", 80)).toBe("Step 2 of 12");
  });

  it("collapses whitespace and masks before cutting, so a cut never exposes part of a secret", () => {
    expect(maskText("  Verify\n  your   identity ", 80)).toBe("Verify your identity");
    const cut = maskText(`${"x".repeat(35)} 123456789`, 40);
    expect(cut).not.toMatch(/\d/);
    expect(cut.length).toBeLessThanOrEqual(40);
  });
});

describe("maskText with allDigits (titles and headings)", () => {
  it("masks one- and two-digit runs too", () => {
    expect(maskText("47", 80, true)).toBe(MASK);
    expect(maskText("Step 2 of 12", 80, true)).toBe(`Step ${MASK} of ${MASK}`);
    expect(maskText("Approve sign in 7", 80, true)).toBe(`Approve sign in ${MASK}`);
  });

  it("maskPageText applies it to the title and headings, not to control labels", () => {
    const page = maskPageText({ title: "Sign in 3", headings: ["Approve sign in", "47"], actions: ["Step 2 of 12"], inputs: [] });
    expect(page.title).toBe(`Sign in ${MASK}`);
    expect(page.headings).toEqual(["Approve sign in", MASK]);
    expect(page.actions).toEqual(["Step 2 of 12"]);
  });
});

describe("maskPageText", () => {
  it("limits headings to 3 and actions to 8, drops empties and repeats, masks every field", () => {
    const text = maskPageText({
      title: "Sign in 123456",
      headings: ["One", "One", "", "Two a@b.ee", "Three", "Four"],
      actions: Array.from({ length: 12 }, (_, i) => `Button ${i}`),
      inputs: [{ id: "i0116", type: "email" }],
    });
    expect(text.title).toBe(`Sign in ${MASK}`);
    expect(text.headings).toEqual(["One", `Two ${MASK}`, "Three"]);
    expect(text.actions).toHaveLength(8);
    expect(text.inputs).toEqual([{ id: "i0116", type: "email" }]);
  });

  it("gives the same signature for the same page and a different one when a heading changes", () => {
    const base = { title: "t", headings: ["a"], actions: ["b"], inputs: [] };
    expect(pageSignature(maskPageText(base))).toBe(pageSignature(maskPageText({ ...base })));
    expect(pageSignature(maskPageText(base))).not.toBe(pageSignature(maskPageText({ ...base, headings: ["c"] })));
  });
});
