import { describe, expect, it } from "vitest";
import { taltechSignInEnabled } from "./taltech";

describe("taltechSignInEnabled", () => {
  it("is on only for ROSGRADER_TALTECH_SIGNIN=1", () => {
    expect(taltechSignInEnabled({})).toBe(false);
    expect(taltechSignInEnabled({ ROSGRADER_TALTECH_SIGNIN: "0" })).toBe(false);
    expect(taltechSignInEnabled({ ROSGRADER_TALTECH_SIGNIN: "true" })).toBe(false);
    expect(taltechSignInEnabled({ ROSGRADER_TALTECH_SIGNIN: "1" })).toBe(true);
  });
});
