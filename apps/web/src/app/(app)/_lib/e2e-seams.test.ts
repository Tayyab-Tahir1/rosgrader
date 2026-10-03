import { afterEach, describe, expect, it, vi } from "vitest";

const REAL_PUBLISH = { real: "moodle" };
const FAKE_PUBLISH = { fake: "moodle" };
const REAL_SHEET = { real: "sheet" };
vi.mock("@/lib/publish/testing/fake-port", () => ({ fakePublishPort: () => FAKE_PUBLISH }));
vi.mock("@/lib/publish/moodle-port", () => ({ moodlePort: () => REAL_PUBLISH }));
vi.mock("@/lib/moodle/client", () => ({ moodleClientFromEnv: () => ({}) }));
vi.mock("@/lib/grades/sheet-append", () => ({ sheetsPort: () => REAL_SHEET }));
vi.mock("@/lib/google/sheets", () => ({ sheetsClientFromEnv: async () => ({}) }));

const { publishPort } = await import("./publish-moodle");
const { responsesSheet } = await import("./sheets");

afterEach(() => vi.unstubAllEnvs());

/** Each seam: on only with its own flag AND isE2eSeamEnabled (development/test NODE_ENV and ROSGRADER_E2E=1). */
function env(over: Record<string, string | undefined>) {
  for (const [k, v] of Object.entries({ NODE_ENV: "development", ROSGRADER_E2E: "1", ...over })) vi.stubEnv(k, v);
}

describe("the in-memory Moodle for Publish (E2E_FAKE_MOODLE_PUBLISH)", () => {
  it("is used in the e2e run", () => {
    env({ E2E_FAKE_MOODLE_PUBLISH: "1" });
    expect(publishPort("token")).toBe(FAKE_PUBLISH);
  });

  it("is off without ROSGRADER_E2E=1, and with NODE_ENV=production", () => {
    env({ E2E_FAKE_MOODLE_PUBLISH: "1", ROSGRADER_E2E: undefined });
    expect(publishPort("token")).toBe(REAL_PUBLISH);
    env({ E2E_FAKE_MOODLE_PUBLISH: "1", NODE_ENV: "production" });
    expect(publishPort("token")).toBe(REAL_PUBLISH);
  });
});

describe("the in-memory responses sheet (E2E_FAKE_SHEETS)", () => {
  it("is used in the e2e run", async () => {
    env({ E2E_FAKE_SHEETS: "1" });
    expect(await responsesSheet()).not.toBe(REAL_SHEET);
  });

  it("is off without ROSGRADER_E2E=1, and with NODE_ENV=production", async () => {
    env({ E2E_FAKE_SHEETS: "1", ROSGRADER_E2E: undefined });
    expect(await responsesSheet()).toBe(REAL_SHEET);
    env({ E2E_FAKE_SHEETS: "1", NODE_ENV: "production" });
    expect(await responsesSheet()).toBe(REAL_SHEET);
  });
});
