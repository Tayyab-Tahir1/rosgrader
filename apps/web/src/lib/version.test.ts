import { afterEach, describe, expect, it, vi } from "vitest";
import { appVersion, formatVersion } from "./version";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("appVersion", () => {
  it("reads the version and short sha baked in at build time", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_VERSION", "0.9.0");
    vi.stubEnv("NEXT_PUBLIC_GIT_SHA", "abc1234");
    expect(appVersion()).toEqual({ version: "0.9.0", sha: "abc1234" });
  });

  it("falls back to dev / empty sha when the build did not set them", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_VERSION", "");
    vi.stubEnv("NEXT_PUBLIC_GIT_SHA", "");
    expect(appVersion()).toEqual({ version: "dev", sha: "" });
  });
});

describe("formatVersion", () => {
  it("prefixes numeric versions with v and leaves dev alone", () => {
    expect(formatVersion({ version: "0.9.0", sha: "" })).toBe("v0.9.0");
    expect(formatVersion({ version: "dev", sha: "" })).toBe("dev");
  });

  it("appends the sha when asked", () => {
    expect(formatVersion({ version: "0.9.0", sha: "abc1234" }, { withSha: true })).toBe("v0.9.0 · abc1234");
    expect(formatVersion({ version: "0.9.0", sha: "" }, { withSha: true })).toBe("v0.9.0");
  });
});
