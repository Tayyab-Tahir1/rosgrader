import { describe, expect, it } from "vitest";
import { statusLabel } from "./sheet-status-label";

describe("statusLabel", () => {
  it.each([
    [{ kind: "sheet", version: 3 }, "Sheet v3"],
    [{ kind: "points_missing", version: 1 }, "Sheet v1 · points missing"],
    [{ kind: "not_loaded" }, "Not loaded"],
    [{ kind: "link_broken", reason: "Form request failed with HTTP 404" }, "Link broken: Form request failed with HTTP 404"],
  ] as const)("%o → %s", (status, text) => {
    expect(statusLabel(status)).toBe(text);
  });
});
