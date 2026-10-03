import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Actor } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { media } from "@/lib/db/schema";
import { parseForm, type Rubric as ParsedForm } from "@/lib/google/form-parser";
import { scoreFromWeights, type WeightMap } from "@/lib/google/weights";
import { saveMedia } from "@/lib/media/store";
import { png } from "@/lib/media/test-files";
import { insertUser, memoryDb, testEnv } from "@/test/helpers";
import { downloadImage, editFormId, type FetchLike, FormsApiError, isGoogleContentUrl } from "./forms-api";
import { fetchImages, importGoogleForm, optionPoints, rubricFromGoogleForm } from "./import-google";
import { mediaOf, normKey, unitsOf } from "./model";
import { getVersion, saveImportedRubric } from "./repo";
import { scoreRubric } from "./scoring";

const ROOT = path.resolve(process.cwd(), "../..");
const formFixture = (name: string) => JSON.parse(readFileSync(path.join(ROOT, "fixtures/forms", `${name}.json`), "utf8"));
const parsed = (name: string): ParsedForm => parseForm(formFixture(name).fbPublicLoadData);
const apiFixture = (name: string) => JSON.parse(readFileSync(path.join(ROOT, "fixtures/rubrics", `forms-api-${name}.json`), "utf8"));

const gridRows = (name: string) => unitsOf(rubricFromGoogleForm(parsed(name)).rubric).filter((u) => u.kind === "grid_row");

describe("rubricFromGoogleForm on the real form structures", () => {
  it.each([
    ["task-1", 0, 5],
    ["task-2", 29, 5],
    ["task-3.1", 23, 6],
    ["task-3.2", 11, 4],
  ] as const)("%s → %i grid rows, %i other answerable units", (name, grid, other) => {
    const { rubric, warnings } = rubricFromGoogleForm(parsed(name));
    expect(gridRows(name)).toHaveLength(grid);
    expect(unitsOf(rubric).filter((u) => u.kind !== "grid_row")).toHaveLength(other);
    // Task 2's screenshot question offers a free-text "Other" answer; everything else maps 1:1.
    expect(warnings).toEqual(name === "task-2" ? [expect.stringMatching(/“Other” answer/)] : []);
    expect(rubric).toMatchObject({ status: "draft", source: "google_form", sourceRef: formFixture(name).formId });
  });

  it("keys every unit exactly like the responses-sheet header (S2 rowKey)", () => {
    for (const name of ["task-1", "task-2", "task-3.1", "task-3.2"]) {
      const form = parsed(name);
      expect(unitsOf(rubricFromGoogleForm(form).rubric).map((u) => u.key)).toEqual(form.units.map((u) => u.rowKey));
    }
  });

  it("keeps sections, section texts and required flags like the Google Form", () => {
    const { rubric } = rubricFromGoogleForm(parsed("task-3.1"));
    expect(rubric.sections.map((s) => s.title)).toEqual(["Grader and student", "Assignment 2 grading"]);
    expect(rubric.sections[1].description).toMatch(/colcon build/);
    const blocks = rubric.sections[1].items.filter((i) => i.type === "text_block");
    expect(blocks.map((b) => b.title)).toEqual(["Criterion 4. Dimensions (wheels spacing + diameter)", "Criterion 6. Support height"]);
    const form = parsed("task-3.1");
    expect(unitsOf(rubric).map((u) => u.required)).toEqual(form.units.map((u) => u.required));
  });

  it("tags identity and comment fields (short text in most forms, dropdowns in Task 3.2)", () => {
    const roles = (name: string) => unitsOf(rubricFromGoogleForm(parsed(name)).rubric).flatMap((u) => (u.role ? [[u.kind, u.role]] : []));
    expect(roles("task-2")).toEqual([
      ["short_text", "grader_code"],
      ["short_text", "student_code"],
      ["long_text", "student_comment"],
      ["long_text", "teacher_comment"],
    ]);
    expect(roles("task-3.2").slice(0, 2)).toEqual([
      ["dropdown", "grader_code"],
      ["dropdown", "student_code"],
    ]);
  });

  it("lists item images as missing until the Forms API supplies them", () => {
    const { rubric, missingImages } = rubricFromGoogleForm(parsed("task-3.1"));
    expect(missingImages.map((m) => m.itemTitle)).toEqual(["Criterion 4. Dimensions (wheels spacing + diameter)", "Criterion 6. Support height"]);
    expect(mediaOf(rubric).every((m) => m.mediaId === null && m.sourceRef?.includes("s-blob-v1-IMAGE-"))).toBe(true);
    expect(rubric.sections[1].items.find((i) => i.type === "media_block")).toBeDefined();
  });
});

describe("weights → option points", () => {
  it("uses the verified Numeric-tab semantics as the import default", () => {
    expect(optionPoints(-3, "Yes", ["Yes", "Almost, with slight error", "No"])).toBe(0);
    expect(optionPoints(-3, "Almost, with slight error", ["Yes", "Almost, with slight error", "No"])).toBe(-1.5);
    expect(optionPoints(-3, "No", ["Yes", "Almost, with slight error", "No"])).toBe(-3);
    expect(optionPoints(4, "Yes", ["Yes", "No"])).toBe(4);
    expect(optionPoints(4, "No", ["Yes", "No"])).toBe(0);
    expect(optionPoints(undefined, "Yes", ["Yes", "No"])).toBe(0);
  });

  it("native scoring of an imported sheet equals S2's Numeric-tab score", () => {
    const form = parsed("task-2");
    const weights: WeightMap = new Map();
    form.units.forEach((u, i) => {
      if (u.options.length > 1) weights.set(normKey(u.rowKey), i % 3 === 0 ? 4 : -(1 + (i % 4)));
    });
    const { rubric } = rubricFromGoogleForm(form, { weights });
    for (let seed = 0; seed < 5; seed++) {
      const answers: Record<string, string> = {};
      form.units.forEach((u, i) => {
        if (u.options.length > 0) answers[u.rowKey] = u.options[(i * 7 + seed) % u.options.length];
      });
      expect(scoreRubric(rubric, answers).points).toBeCloseTo(scoreFromWeights(weights, answers, form).points, 6);
    }
  });

  it("warns about weight columns that match no question", () => {
    const weights: WeightMap = new Map([["Not a question [x]", -2]]);
    expect(rubricFromGoogleForm(parsed("task-1"), { weights }).warnings.join(" ")).toMatch(/match no question/);
  });
});

describe("images via the Forms API", () => {
  let db: Db;
  let dir: string;
  let admin: Actor;

  beforeEach(() => {
    testEnv();
    db = memoryDb();
    dir = mkdtempSync(path.join(tmpdir(), "rg-import-"));
    admin = { id: insertUser(db, "admin").id, role: "admin" };
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const storeImage = (bytes: Uint8Array, name: string) => saveMedia(db, admin, { bytes, originalName: name }, { dir }).row.id;
  const auth = { getAccessToken: async () => "synthetic-token" };
  const task31 = formFixture("task-3.1");

  /** Fake Google: the Forms API answers with the synthetic payload, contentUris with distinct PNGs. */
  function fakeGoogle(api: unknown, calls: string[] = []): FetchLike {
    return async (url, init) => {
      calls.push(url);
      if (url.startsWith("https://forms.googleapis.com/v1/forms/")) {
        expect(new Headers(init?.headers).get("authorization")).toBe("Bearer synthetic-token");
        return Response.json(api);
      }
      const n = Number(/SYNTHETIC-[\w.-]+-(\d+)/.exec(url)?.[1] ?? 0);
      if (n > 0) return new Response(Buffer.from(png(100 + n, 50)));
      return new Response("nope", { status: 404 });
    };
  }

  const deps = (fetchImpl: FetchLike, withAuth = true) => ({
    fetchForm: async () => parsed("task-3.1"),
    formsAuth: withAuth ? auth : null,
    fetchImpl,
    storeImage,
  });
  const input = { formUrl: task31.viewformUrl, editFormId: "SYNTHETIC-EDIT-ID-TASK-3-1" };

  it("downloads every item image immediately into media storage", async () => {
    const calls: string[] = [];
    const result = await importGoogleForm(input, deps(fakeGoogle(apiFixture("task-3.1"), calls)));
    expect(result.missingImages).toEqual([]);
    expect(result.attached).toBe(2);
    expect(result.warnings).toEqual([]);
    const ids = mediaOf(result.rubric).map((m) => m.mediaId);
    expect(ids.every((id) => /^[a-f0-9]{64}$/.test(id ?? ""))).toBe(true);
    expect(db.select().from(media).all().map((m) => [m.width, m.height])).toEqual([
      [101, 50],
      [102, 50],
    ]);
    expect(calls[0]).toBe("https://forms.googleapis.com/v1/forms/SYNTHETIC-EDIT-ID-TASK-3-1");
    // The stored draft shows the images.
    const saved = saveImportedRubric(db, admin, result.rubric, { sourceRef: result.formId });
    expect(mediaOf(getVersion(db, admin, saved.versionId)).map((m) => m.mediaId)).toEqual(ids);
  });

  it("imports pictures on choice options too (Task 2 criterion 5)", async () => {
    const form = parsed("task-2");
    const before = rubricFromGoogleForm(form);
    expect(before.missingImages.map((m) => m.itemTitle)).toEqual([
      expect.stringMatching(/^Criterion 4\./),
      "Criterion 5. terminals_screenshot_task3_part1.png · Shows the correct graph",
      "Criterion 6. Bonus task: The node position_calculator:",
    ]);
    const result = await importGoogleForm(
      { formUrl: formFixture("task-2").viewformUrl, editFormId: "SYNTHETIC-EDIT-ID-TASK-2" },
      { ...deps(fakeGoogle(apiFixture("task-2"))), fetchForm: async () => form },
    );
    expect(result.missingImages).toEqual([]);
    expect(result.attached).toBe(3);
    const criterion5 = unitsOf(result.rubric).find((u) => u.title.startsWith("Criterion 5"))!;
    expect(criterion5.options[0].media?.[0].mediaId).toMatch(/^[a-f0-9]{64}$/);
  });

  it("falls back to title + order when item ids don't line up", async () => {
    const api = apiFixture("task-3.1");
    api.items = api.items.map((it: { itemId: string }, i: number) => ({ ...it, itemId: `zz${i}` }));
    const result = await importGoogleForm(input, deps(fakeGoogle(api)));
    expect(result.missingImages).toEqual([]);
  });

  it("imports without images when no service account is configured, listing them as missing", async () => {
    const result = await importGoogleForm(input, deps(fakeGoogle(apiFixture("task-3.1")), false));
    expect(result.missingImages).toHaveLength(2);
    expect(result.warnings.join(" ")).toMatch(/no Google service account/);
    expect(db.select().from(media).all()).toEqual([]);
  });

  it("lists images as missing without an edit link, on API errors and on a foreign form", async () => {
    const noEdit = await importGoogleForm({ formUrl: task31.viewformUrl }, deps(fakeGoogle(apiFixture("task-3.1"))));
    expect(noEdit.missingImages).toHaveLength(2);
    expect(noEdit.warnings.join(" ")).toMatch(/edit link/);

    const denied: FetchLike = async () => new Response("{}", { status: 403 });
    const forbidden = await importGoogleForm(input, deps(denied));
    expect(forbidden.missingImages).toHaveLength(2);
    expect(forbidden.warnings.join(" ")).toMatch(/HTTP 403 — share the form/);

    const foreign = { ...apiFixture("task-3.1"), responderUri: "https://docs.google.com/forms/d/e/SOMEONE-ELSES-FORM/viewform" };
    const mismatch = await importGoogleForm(input, deps(fakeGoogle(foreign)));
    expect(mismatch.missingImages).toHaveLength(2);
    expect(mismatch.warnings.join(" ")).toMatch(/different form/);
  });

  it("keeps an image missing when its download fails, and never fetches non-Google hosts", async () => {
    const api = apiFixture("task-3.1");
    const imageItem = api.items.find((i: { imageItem?: unknown }) => i.imageItem);
    imageItem.imageItem.image.contentUri = "https://evil.example/steal.png";
    const result = await importGoogleForm(input, deps(fakeGoogle(api)));
    expect(result.missingImages).toHaveLength(1);
    expect(result.warnings.join(" ")).toMatch(/non-Google host/);
  });

  it("reads weights when a responses sheet is given, and degrades to a warning when it can't", async () => {
    const ok = await importGoogleForm(
      { ...input, responsesSheetId: "synthetic-sheet-id" },
      { ...deps(fakeGoogle(apiFixture("task-3.1"))), readWeights: async () => new Map([[normKey(parsed("task-3.1").units[2].rowKey), -3]]) },
    );
    expect(ok.weightsApplied).toBe(true);
    expect(unitsOf(ok.rubric)[2].options.map((o) => o.points)).toEqual([0, -3]);

    const failing = await importGoogleForm(
      { ...input, responsesSheetId: "synthetic-sheet-id" },
      { ...deps(fakeGoogle(apiFixture("task-3.1"))), readWeights: async () => Promise.reject(new Error("HTTP 403")) },
    );
    expect(failing.weightsApplied).toBe(false);
    expect(failing.warnings.join(" ")).toMatch(/Weights could not be read: HTTP 403/);
  });

  it("fix 5 — refuses an import whose form id is empty (store and picture check)", async () => {
    const r = rubricFromGoogleForm(parsed("task-3.1")).rubric;
    expect(() => saveImportedRubric(db, admin, r, { sourceRef: "  " })).toThrow(/form's id could not be read/);
    const calls: string[] = [];
    const out = await fetchImages(r, "", "SYNTHETIC-EDIT-ID-TASK-3-1", { formsAuth: auth, fetchImpl: fakeGoogle(apiFixture("task-3.1"), calls), storeImage });
    expect(out.missingImages).toHaveLength(2);
    expect(out.warnings.join(" ")).toMatch(/form id is unknown/);
    expect(calls).toEqual([]);
  });

  it("re-importing the same form is a no-op", async () => {
    const first = await importGoogleForm(input, deps(fakeGoogle(apiFixture("task-3.1"))));
    const a = saveImportedRubric(db, admin, first.rubric, { sourceRef: first.formId });
    const second = await importGoogleForm(input, deps(fakeGoogle(apiFixture("task-3.1"))));
    const b = saveImportedRubric(db, admin, second.rubric, { sourceRef: second.formId });
    expect(b).toMatchObject({ rubricId: a.rubricId, versionId: a.versionId, outcome: "unchanged" });
  });
});

describe("image downloads", () => {
  it("checks every redirect hop against the Google allowlist", async () => {
    const calls: string[] = [];
    const redirecting: FetchLike = async (url) => {
      calls.push(url);
      if (url.includes("hop1")) return new Response(null, { status: 302, headers: { location: "https://lh3.googleusercontent.com/final" } });
      if (url.includes("final")) return new Response(Buffer.from(png()));
      return new Response(null, { status: 302, headers: { location: "http://169.254.169.254/latest/meta-data" } });
    };
    expect((await downloadImage("https://lh7-rt.googleusercontent.com/hop1", redirecting)).length).toBe(png().length);
    await expect(downloadImage("https://lh7-rt.googleusercontent.com/evil", redirecting)).rejects.toThrow(/non-Google host/);
    expect(calls).not.toContain("http://169.254.169.254/latest/meta-data");
  });

  it("caps the body even without a content-length", async () => {
    const endless: FetchLike = async () =>
      new Response(
        new ReadableStream({
          pull(c) {
            c.enqueue(new Uint8Array(1024 * 1024));
          },
        }),
      );
    await expect(downloadImage("https://lh7-rt.googleusercontent.com/x", endless)).rejects.toThrow(/larger than 10 MB/);
  });
});

describe("forms-api helpers", () => {
  it("accepts edit links and ids, refuses published links", () => {
    expect(editFormId("https://docs.google.com/forms/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789/edit")).toBe("1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789");
    expect(editFormId("1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789")).toBe("1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789");
    expect(() => editFormId("https://docs.google.com/forms/d/e/1FAIpQLSeJwLCetTqlYUFNcqfKUlx9H6pXVzeMGUpWY9iBSVKgm07bhw/viewform")).toThrow(FormsApiError);
    expect(() => editFormId("https://evil.example/forms/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/edit")).toThrow(FormsApiError);
  });

  it("fix 7 — only googleusercontent.com hosts, never other Google properties", () => {
    for (const bad of ["https://sites.google.com/x.png", "https://script.google.com/macros/s/x/exec", "https://docs.google.com/x", "https://www.google.com/url?q=http://evil"]) {
      expect(isGoogleContentUrl(bad), bad).toBe(false);
    }
    expect(isGoogleContentUrl("https://lh3.googleusercontent.com/x")).toBe(true);
  });

  it("only trusts Google-hosted https content URLs", () => {
    expect(isGoogleContentUrl("https://lh7-rt.googleusercontent.com/formsz/abc")).toBe(true);
    expect(isGoogleContentUrl("http://lh7-rt.googleusercontent.com/formsz/abc")).toBe(false);
    expect(isGoogleContentUrl("https://googleusercontent.com.evil.example/x")).toBe(false);
  });
});
