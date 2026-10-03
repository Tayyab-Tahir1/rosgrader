import { describe, expect, it } from "vitest";
import { isE2eSeamEnabled } from "./e2e-seam";

describe("isE2eSeamEnabled", () => {
  it("is on only in development or test with ROSGRADER_E2E=1 (an allowlist)", () => {
    expect(isE2eSeamEnabled({ NODE_ENV: "development", ROSGRADER_E2E: "1" })).toBe(true);
    expect(isE2eSeamEnabled({ NODE_ENV: "test", ROSGRADER_E2E: "1" })).toBe(true);
    for (const NODE_ENV of ["production", "Production", " production", "staging", " development", "", undefined]) {
      expect(isE2eSeamEnabled({ NODE_ENV, ROSGRADER_E2E: "1" })).toBe(false);
    }
    for (const ROSGRADER_E2E of [undefined, "", "true", "0", " 1", "1 "]) {
      expect(isE2eSeamEnabled({ NODE_ENV: "development", ROSGRADER_E2E })).toBe(false);
    }
  });
});
