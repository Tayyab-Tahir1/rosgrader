import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  extractLoadData,
  FormNotPublicError,
  FormParseError,
  fetchForm,
  normalizeFormUrl,
  normKey,
  parseForm,
  type Rubric,
} from "./form-parser";

const ROOT = path.resolve(process.cwd(), "../..");

interface FormFixture {
  formId: string;
  viewformUrl: string;
  fbPublicLoadData: unknown;
}
const fixture = (name: string): FormFixture =>
  JSON.parse(readFileSync(path.join(ROOT, "fixtures/forms", `${name}.json`), "utf8"));
const rubricOf = (name: string): Rubric => parseForm(fixture(name).fbPublicLoadData);
const gridRows = (r: Rubric) => r.items.filter((i) => i.kind === "grid").reduce((n, i) => n + i.rows.length, 0);

describe("parseForm on the real form structures", () => {
  it.each([
    ["task-1", 6, 0],
    ["task-2", 11, 29],
    ["task-3.1", 17, 23],
    ["task-3.2", 9, 11],
  ] as const)("%s → %i items, %i grid rows", (name, items, grid) => {
    const rubric = rubricOf(name);
    expect(rubric.items).toHaveLength(items);
    expect(gridRows(rubric)).toBe(grid);
    expect(rubric.warnings).toEqual([]);
    expect(rubric.formId).toBe(fixture(name).formId);
  });

  it("exposes grid rows/options and builds rowKeys exactly like Sheets headers", () => {
    const r = rubricOf("task-2");
    const crit2 = r.items.find((i) => i.title.startsWith("Criterion 2."))!;
    expect(crit2.kind).toBe("grid");
    expect(crit2.rows).toHaveLength(11);
    expect(crit2.options).toEqual(["Yes", "No"]);
    expect(crit2.units[0].rowKey).toBe('Criterion 2. The script  "random_walker.py" [Creates a node called "walker"]');
    expect(crit2.units[0]).toMatchObject({ row: 'Creates a node called "walker"', required: true, options: ["Yes", "No"] });

    const crit1 = r.items.find((i) => i.title.startsWith("Criterion 1."))!;
    expect(crit1.options).toEqual(["Yes", "Almost, with slight error", "No"]);
  });

  it("handles choice items, images, 'other' options and non-answerable items", () => {
    const r = rubricOf("task-2");
    const shot = r.items.find((i) => i.title.startsWith("Criterion 5."))!;
    expect(shot).toMatchObject({ kind: "multiple_choice", answerable: true, allowOther: true });
    expect(shot.options).toEqual(["Shows the correct graph", "Has any issue (doesn't exist or is incorrect)"]);
    expect(shot.units).toHaveLength(1);
    expect(shot.units[0].rowKey).toBe(shot.title);
    expect(shot.optionImages["Shows the correct graph"]).toMatchObject({ width: 260, height: 64 });

    const r31 = rubricOf("task-3.1");
    const kinds = new Set(r31.items.map((i) => i.kind));
    expect(kinds).toEqual(new Set(["short_text", "section", "grid", "text", "image", "multiple_choice", "paragraph"]));
    const img = r31.items.find((i) => i.kind === "image")!;
    expect(img.answerable).toBe(false);
    expect(img.units).toEqual([]);
    expect(img.images[0]).toMatchObject({ width: 740, height: 424 });
    const support = r31.items.find((i) => i.kind === "multiple_choice" && i.title === "Criterion 6. Support height")!;
    expect(support.images).toHaveLength(1);
  });

  it("handles dropdowns (Task 3.2 grader / student number)", () => {
    const r = rubricOf("task-3.2");
    const [grader, studentNo] = r.items;
    expect(grader).toMatchObject({ kind: "dropdown", title: "Grader", required: true });
    expect(grader.options).toHaveLength(8);
    expect(studentNo).toMatchObject({ kind: "dropdown", title: "Student number" });
    expect(studentNo.units[0].rowKey).toBe("Student number");
  });

  it("splits sections at type-8 items and keeps a flat unit list in form order", () => {
    const r = rubricOf("task-2");
    expect(r.units).toHaveLength(2 + 29 + 1 + 2); // 2 codes + grid rows + screenshot choice + 2 comments
    expect(r.units[0].rowKey).toBe("Code of the student grading (your student code)");
    expect(r.units.at(-1)!.required).toBe(false);
    expect(new Set(r.items.map((i) => i.section)).size).toBeGreaterThan(1);
  });

  it("uses the same row keys as the checker's golden reports (whitespace-normalised)", () => {
    for (const [form, golden] of [
      ["task-1", "task-1-good"],
      ["task-2", "task-2-good"],
      ["task-3.1", "task-3.1-good"],
      ["task-3.2", "task-3.2-good"],
    ] as const) {
      const keys = new Set(rubricOf(form).units.map((u) => normKey(u.rowKey)));
      const report = JSON.parse(
        readFileSync(path.join(ROOT, "services/checker/tests/golden", `${golden}.json`), "utf8"),
      ) as Record<string, unknown>;
      for (const rowKey of Object.keys(report)) expect(keys, `${form}: ${rowKey}`).toContain(normKey(rowKey));
    }
  });
});

describe("parseForm on hand-built item types the fixtures do not contain", () => {
  const wrap = (items: unknown[]) => [null, ["Desc", items, null, null, null, null, null, null, "Synthetic"], null, "File title"];

  it("parses checkbox, linear scale, checkbox grid, date and time; flags unsupported types", () => {
    const rubric = parseForm(
      wrap([
        [11, "Pick many", null, 4, [[110, [["A"], ["B"], ["Other", null, null, null, 0], ["", null, null, null, 1]], 1]]],
        [12, "Rate it", null, 5, [[120, [["1"], ["2"], ["3"], ["4"], ["5"]], 1, ["Bad", "Great"]]]],
        [13, "Tick per row", null, 7, [
          [130, [["X"], ["Y"]], 1, ["row one"], null, null, null, null, null, null, null, [1]],
          [131, [["X"], ["Y"]], 0, ["row two"], null, null, null, null, null, null, null, [1]],
        ]],
        [14, "When", null, 9, [[140, null, 0]]],
        [15, "At", null, 10, [[150, null, 0]]],
        [16, "Upload", null, 13, [[160, null, 0]]],
      ]),
    );
    const by = (t: string) => rubric.items.find((i) => i.title === t)!;
    expect(by("Pick many")).toMatchObject({ kind: "checkbox", options: ["A", "B", "Other"], allowOther: true });
    expect(by("Rate it").scale).toEqual({ min: 1, max: 5, lowLabel: "Bad", highLabel: "Great" });
    expect(by("Tick per row").kind).toBe("checkbox_grid");
    expect(by("Tick per row").units.map((u) => [u.rowKey, u.required])).toEqual([
      ["Tick per row [row one]", true],
      ["Tick per row [row two]", false],
    ]);
    expect(by("When")).toMatchObject({ kind: "date", answerable: true });
    expect(by("At")).toMatchObject({ kind: "time", answerable: true });
    expect(by("Upload")).toMatchObject({ kind: "unsupported", answerable: false });
    expect(rubric.warnings).toEqual([expect.stringContaining("unsupported type 13")]);
    expect(rubric.title).toBe("Synthetic");
    expect(rubric.description).toBe("Desc");
  });

  it("warns about duplicate answer keys", () => {
    const rubric = parseForm(wrap([
      [1, "Same", null, 0, [[10, null, 1]]],
      [2, "Same", null, 1, [[20, null, 1]]],
    ]));
    expect(rubric.warnings).toEqual(['Duplicate answer key: "Same"']);
  });

  it("rejects payloads that are not a form", () => {
    expect(() => parseForm(null)).toThrow(FormParseError);
    expect(() => parseForm({ a: 1 })).toThrow(FormParseError);
    expect(() => parseForm([null, "nope"])).toThrow(FormParseError);
    expect(() => parseForm([null, [null]])).toThrow(FormParseError);
  });

  it("skips malformed items instead of crashing", () => {
    const r = parseForm(wrap([null, "x", [], [1, "ok", null, 0, [[5, null, 1]]]]));
    expect(r.items.map((i) => i.title)).toEqual(["ok"]);
  });
});

describe("URLs and fetching", () => {
  const ID = "1FAIpQLSefT60tmjK1V2TDMQZQs9gLnFhjEnezUXK8j5EmTiy0ja-lQg";
  const html = (data: unknown) => `<html><script>var x=1;</script><script nonce="a">var FB_PUBLIC_LOAD_DATA_ = ${JSON.stringify(data)};</script></html>`;

  it("normalises viewform, prettyform wrapper and short URLs", () => {
    const want = `https://docs.google.com/forms/d/e/${ID}/viewform`;
    expect(normalizeFormUrl(want)).toBe(want);
    expect(normalizeFormUrl(`${want}?usp=sf_link`)).toBe(want);
    expect(normalizeFormUrl(`https://docs.google.com/forms/u/0/d/e/${ID}/viewform`)).toBe(want);
    expect(normalizeFormUrl(`https://pretty.example.test/form/vf/${ID}`)).toBe(want);
    expect(normalizeFormUrl("https://forms.gle/abc123")).toBe("https://forms.gle/abc123");
  });

  it("refuses anything else so we never fetch arbitrary hosts", () => {
    expect(() => normalizeFormUrl("http://docs.google.com/forms/d/e/x/viewform")).toThrow(/https/);
    expect(() => normalizeFormUrl("https://evil.example.test/forms/d/e/abc/viewform")).toThrow(/host/);
    expect(() => normalizeFormUrl("https://docs.google.com/forms/d/1abc/edit")).toThrow(/published/);
    expect(() => normalizeFormUrl("not a url")).toThrow(FormParseError);
  });

  it("fetchForm downloads viewform HTML and parses it", async () => {
    const data = fixture("task-3.2").fbPublicLoadData;
    const seen: string[] = [];
    const rubric = await fetchForm(`https://pretty.example.test/form/vf/${ID}`, async (url) => {
      seen.push(url);
      return new Response(html(data));
    });
    expect(seen).toEqual([`https://docs.google.com/forms/d/e/${ID}/viewform`]);
    expect(rubric.items).toHaveLength(9);
  });

  it("reports sign-in walls and bad responses", async () => {
    await expect(fetchForm(`https://docs.google.com/forms/d/e/${ID}/viewform`, async () => new Response("<html>Sign in</html>"))).rejects.toBeInstanceOf(
      FormNotPublicError,
    );
    await expect(
      fetchForm(`https://docs.google.com/forms/d/e/${ID}/viewform`, async () => new Response("x", { status: 404 })),
    ).rejects.toThrow(/HTTP 404/);
    expect(() => extractLoadData("<script>FB_PUBLIC_LOAD_DATA_ = [oops;</script>")).toThrow(/valid JSON/);
  });

  describe("redirects are followed by hand, every hop checked before it is requested", () => {
    const URL0 = `https://docs.google.com/forms/d/e/${ID}/viewform`;
    const redirect = (location: string, status = 302) => new Response("moved", { status, headers: { location } });
    const page = () => new Response(html(fixture("task-3.2").fbPublicLoadData));

    it("never requests a redirect target outside Google Forms (http, loopback, ports, userinfo)", async () => {
      for (const target of ["http://127.0.0.1/admin", "https://127.0.0.1/x", "https://docs.google.com:8443/forms/d/e/x/viewform", "https://user:pw@docs.google.com/forms", "https://internal.example.test/"]) {
        const seen: string[] = [];
        await expect(
          fetchForm(URL0, async (url) => {
            seen.push(url);
            return redirect(target);
          }),
        ).rejects.toBeInstanceOf(FormParseError);
        expect(seen).toEqual([URL0]);
      }
    });

    it("a redirect to the Google sign-in page is “not public”", async () => {
      await expect(fetchForm(URL0, async () => redirect("https://accounts.google.com/ServiceLogin?continue=x"))).rejects.toBeInstanceOf(FormNotPublicError);
    });

    it("follows forms.gle → docs.google.com (relative locations too) and refuses more than 5 hops", async () => {
      const seen: string[] = [];
      const form = await fetchForm("https://forms.gle/AbCdEf123", async (url) => {
        seen.push(url);
        if (url.startsWith("https://forms.gle/")) return redirect(URL0);
        if (url === URL0) return redirect(`/forms/d/e/${ID}/viewform?usp=send_form`, 301);
        return page();
      });
      expect(seen).toEqual(["https://forms.gle/AbCdEf123", URL0, `${URL0}?usp=send_form`]);
      expect(form.formId).toBeTruthy();
      let n = 0;
      await expect(fetchForm(URL0, async () => redirect(`${URL0}?hop=${++n}`))).rejects.toThrow(/Too many redirects/);
      expect(n).toBe(6);
    });

    it("checks the final host before the status, so an internal status never becomes a message", async () => {
      const outside = Object.defineProperty(new Response("x", { status: 500 }), "url", { value: "https://intranet.example.test/" });
      await expect(fetchForm(URL0, async () => outside)).rejects.toBeInstanceOf(FormNotPublicError);
      await expect(fetchForm(URL0, async () => outside)).rejects.not.toThrow(/500/);
    });

    it("normalises forms.gle links: no port or userinfo, rebuilt as https://forms.gle/<path>", () => {
      expect(normalizeFormUrl("https://forms.gle/AbCdEf123?x=1#y")).toBe("https://forms.gle/AbCdEf123");
      expect(() => normalizeFormUrl("https://forms.gle:444/AbCdEf123")).toThrow(FormParseError);
      expect(() => normalizeFormUrl("https://me@forms.gle/AbCdEf123")).toThrow(FormParseError);
    });
  });

  it("gives up on a stalled or oversized response, and reports network errors as a form error", async () => {
    const url = `https://docs.google.com/forms/d/e/${ID}/viewform`;
    const stalled = (_: string, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal?.reason)));
    await expect(fetchForm(url, stalled, { timeoutMs: 20 })).rejects.toThrow(/did not answer in time/);
    await expect(fetchForm(url, async () => new Response("x".repeat(64), { headers: { "content-length": "64" } }), { maxBytes: 32 })).rejects.toThrow(/too large/);
    await expect(fetchForm(url, async () => new Response("x".repeat(64)), { maxBytes: 32 })).rejects.toThrow(/too large/);
    await expect(
      fetchForm(url, async () => {
        throw new TypeError("fetch failed");
      }),
    ).rejects.toThrow(FormParseError);
  });
});
