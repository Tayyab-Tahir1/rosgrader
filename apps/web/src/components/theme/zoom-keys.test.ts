import { describe, expect, it } from "vitest";
import { zoomKeyDirection } from "./CodeZoomControl";

const key = (k: string, mods: Partial<{ ctrlKey: boolean; metaKey: boolean; altKey: boolean }> = { ctrlKey: true }) => ({ key: k, ctrlKey: false, metaKey: false, altKey: false, ...mods });

describe("code-viewer zoom keys", () => {
  it.each([
    ["=", 1],
    ["+", 1],
    ["-", -1],
    ["_", -1],
    ["0", 0],
  ] as const)("Ctrl/Cmd + %s → %i", (k, dir) => {
    expect(zoomKeyDirection(key(k))).toBe(dir);
    expect(zoomKeyDirection(key(k, { metaKey: true }))).toBe(dir);
  });

  it("leaves every other key (and plain or Alt-modified ones) to the browser", () => {
    expect(zoomKeyDirection(key("=", {}))).toBeNull();
    expect(zoomKeyDirection(key("=", { ctrlKey: true, altKey: true }))).toBeNull();
    expect(zoomKeyDirection(key("a"))).toBeNull();
    expect(zoomKeyDirection(key("]"))).toBeNull();
  });
});
