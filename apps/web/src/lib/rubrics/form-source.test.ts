import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FormParseError } from "@/lib/google/form-parser";
import { isE2eSeamEnabled } from "@/lib/env/e2e-seam";
import { fakeFormFetch, formFetcher } from "./form-source";

const ROOT = path.resolve(process.cwd(), "../..");
const task2 = JSON.parse(readFileSync(path.join(ROOT, "fixtures/forms/task-2.json"), "utf8"));
const LINK = `https://docs.google.com/forms/d/e/${task2.formId}/viewform`;
const E2E = { NODE_ENV: "development", ROSGRADER_E2E: "1", E2E_FAKE_FORMS: "1" };

describe("the e2e form seam", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("is on only in development or test with ROSGRADER_E2E=1 (an allowlist)", () => {
    expect(isE2eSeamEnabled({ NODE_ENV: "development", ROSGRADER_E2E: "1" })).toBe(true);
    expect(isE2eSeamEnabled({ NODE_ENV: "test", ROSGRADER_E2E: "1" })).toBe(true);
    for (const NODE_ENV of ["production", "Production", " production", "staging", " development", undefined]) {
      expect(isE2eSeamEnabled({ NODE_ENV, ROSGRADER_E2E: "1" })).toBe(false);
    }
    expect(isE2eSeamEnabled({ NODE_ENV: "development" })).toBe(false);
    expect(isE2eSeamEnabled({ NODE_ENV: "development", ROSGRADER_E2E: "true" })).toBe(false);
  });

  it("production ignores E2E_FAKE_FORMS and fetches the real form (here: a stubbed network)", async () => {
    const real = vi.fn(async () => new Response("<html>Sign in</html>"));
    vi.stubGlobal("fetch", real);
    await expect(formFetcher({ ...E2E, NODE_ENV: "production" })(LINK)).rejects.toThrow(/public structure/);
    expect(real).toHaveBeenCalledOnce();
  });

  it("serves the synthetic fixture with the same URL checks as the real fetch", async () => {
    const real = vi.fn();
    vi.stubGlobal("fetch", real);
    const fetchForm = formFetcher(E2E);
    expect((await fetchForm(LINK)).formId).toBe(task2.formId);
    await expect(fetchForm(`http://docs.google.com/forms/d/e/${task2.formId}/viewform`)).rejects.toBeInstanceOf(FormParseError);
    await expect(fetchForm("https://evil.example.test/forms/d/e/x/viewform")).rejects.toThrow(/Unsupported form URL host/);
    await expect(fetchForm("https://docs.google.com/forms/d/e/1FAIpQLSunknownSyntheticForm000/viewform")).rejects.toThrow(/HTTP 404/);
    expect(real).not.toHaveBeenCalled();
  });

  it("an override file in the e2e data dir stands in for a changed form", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "rg-forms-"));
    try {
      mkdirSync(path.join(dir, "fake-forms"));
      const changed = structuredClone(task2.fbPublicLoadData);
      changed[1][8] = "Changed title";
      writeFileSync(path.join(dir, "fake-forms", `${task2.formId}.json`), JSON.stringify({ fbPublicLoadData: changed }));
      const res = await fakeFormFetch({ ...E2E, E2E_DATA_DIR: dir })(LINK);
      expect(await res.text()).toContain("Changed title");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
