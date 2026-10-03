// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { codeMetrics } from "@/lib/db/appearance-values";
import { appearanceScript, TEXT_SCRIPT } from "./text-script";

const html = () => document.documentElement;
const run = (script: string) => new Function(script)();
const clearCookies = () => {
  for (const c of document.cookie.split(";")) {
    const name = c.split("=")[0]?.trim();
    if (name) document.cookie = `${name}=; max-age=0; path=/`;
  }
};

beforeEach(() => {
  localStorage.clear();
  clearCookies();
  html().removeAttribute("data-text");
  html().removeAttribute("data-code-zoom");
  html().removeAttribute("style");
});
afterEach(() => localStorage.clear());

describe("TEXT_SCRIPT (pre-paint, before the user is known)", () => {
  it.each([
    ["s", "100", "s", "100", "20px"],
    ["m", "125", "m", "125", "25px"],
    ["l", "150", "l", "150", "30px"],
    ["l", "160", "l", "160", "32px"],
  ])("localStorage %s/%s → data-text=%s, zoom %s, line %s", (text, zoom, wantText, wantZoom, line) => {
    localStorage.setItem("rg-text", text);
    localStorage.setItem("rg-code-zoom", zoom);
    run(TEXT_SCRIPT);
    expect(html().dataset.text).toBe(wantText);
    expect(html().dataset.codeZoom).toBe(wantZoom);
    expect(html().style.getPropertyValue("--code-line")).toBe(line);
  });

  it("falls back to the cookie when localStorage is empty", () => {
    document.cookie = "rg-appearance=l.140; path=/";
    run(TEXT_SCRIPT);
    expect(html().dataset.text).toBe("l");
    expect(html().dataset.codeZoom).toBe("140");
    expect(html().style.getPropertyValue("--code-line")).toBe("28px");
  });

  it("ignores junk and leaves the defaults", () => {
    localStorage.setItem("rg-text", '"><img src=x>');
    localStorage.setItem("rg-code-zoom", "9999");
    run(TEXT_SCRIPT);
    expect(html().dataset.text).toBe("m");
    expect(html().dataset.codeZoom).toBe("100");
  });

  it.each([
    ["999", null],
    ["10", null],
    [null, "rg-appearance=x.999"],
  ])("ignores an out-of-range zoom (storage %s, cookie %s)", (zoom, cookie) => {
    if (zoom) {
      localStorage.setItem("rg-text", "l");
      localStorage.setItem("rg-code-zoom", zoom);
    }
    if (cookie) document.cookie = `${cookie}; path=/`;
    run(TEXT_SCRIPT);
    expect(html().dataset.codeZoom).toBe("100");
    expect(html().style.getPropertyValue("--code-line")).toBe("20px");
    if (cookie) expect(html().dataset.text).toBe("m");
  });

  it("an off-preset zoom gets the same row height and font as the viewers compute", () => {
    localStorage.setItem("rg-text", "m");
    localStorage.setItem("rg-code-zoom", "117");
    run(TEXT_SCRIPT);
    expect(html().style.getPropertyValue("--code-line")).toBe(`${codeMetrics(117).linePx}px`);
    expect(html().style.getPropertyValue("--code-font")).toBe(`${codeMetrics(117).fontPx}px`);
  });

  it("sets nothing harmful when there is no saved choice", () => {
    run(TEXT_SCRIPT);
    expect(html().dataset.text).toBe("m");
    expect(html().style.getPropertyValue("--code-font")).toBe("12.48px");
  });
});

describe("appearanceScript (signed-in shell: the saved values win)", () => {
  it.each([
    ["s", 90, "18px"],
    ["m", 100, "20px"],
    ["l", 125, "25px"],
  ] as const)("%s / %i applies and is mirrored to localStorage and the cookie", (textSize, codeZoom, line) => {
    localStorage.setItem("rg-text", "m");
    run(appearanceScript({ textSize, codeZoom }));
    expect(html().dataset.text).toBe(textSize);
    expect(html().dataset.codeZoom).toBe(String(codeZoom));
    expect(html().style.getPropertyValue("--code-line")).toBe(line);
    expect(localStorage.getItem("rg-text")).toBe(textSize);
    expect(localStorage.getItem("rg-code-zoom")).toBe(String(codeZoom));
    expect(document.cookie).toContain(`rg-appearance=${textSize}.${codeZoom}`);
  });

  it("re-validates its input: an invalid value becomes the default and cannot break out of the script", () => {
    const script = appearanceScript({ textSize: '");alert(1);("' as never, codeZoom: "1;alert(1)" as never });
    expect(script).not.toContain("alert");
    run(script);
    expect(html().dataset.text).toBe("m");
    expect(html().dataset.codeZoom).toBe("100");
  });
});
