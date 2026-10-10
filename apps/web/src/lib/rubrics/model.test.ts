import { describe, expect, it } from "vitest";
import { DEMO_RUBRIC } from "./demo";
import { hasErrors, lintRubric } from "./lint";
import { gridRowKey, normKey, optionSchema, parseRubric, POINTS_LIMIT, type Rubric, rubricSchema, unitsOf, withDerivedKeys } from "./model";
import { scoreRubric, validateAnswers } from "./scoring";
import { nextDraft, publish, RubricInvalidError, RubricLockedError, statusAfterGrade } from "./versioning";

const clone = (r: Rubric): Rubric => structuredClone(r);

function fullAnswers(): Record<string, string | string[]> {
  const answers: Record<string, string | string[]> = {};
  for (const u of unitsOf(DEMO_RUBRIC)) {
    if (u.options.length === 0) answers[u.key] = "ok";
    else if (u.kind === "multi_choice") answers[u.key] = [];
    else answers[u.key] = u.options[0].label;
  }
  return answers;
}

describe("option points bounds", () => {
  it("accept exactly ±POINTS_LIMIT and reject anything past it or non-finite", () => {
    const option = (points: number) => optionSchema.safeParse({ id: "o", label: "Yes", points }).success;
    expect(POINTS_LIMIT).toBe(1000);
    expect([POINTS_LIMIT, -POINTS_LIMIT, 0, 0.5].map(option)).toEqual([true, true, true, true]);
    expect([POINTS_LIMIT + 0.5, -POINTS_LIMIT - 0.5, Infinity, NaN].map(option)).toEqual([false, false, false, false]);
  });
});

describe("rubric model", () => {
  it("the demo rubric satisfies the schema", () => {
    expect(() => parseRubric(DEMO_RUBRIC)).not.toThrow();
  });

  it("rejects unknown item types and non-hex media ids", () => {
    const bad = clone(DEMO_RUBRIC) as unknown as { sections: { items: { type: string }[] }[] };
    bad.sections[0].items[0].type = "slider";
    expect(rubricSchema.safeParse(bad).success).toBe(false);
    const badMedia = clone(DEMO_RUBRIC);
    const block = badMedia.sections[2].items[1];
    block.media = [{ id: "m", kind: "image", mediaId: "../../etc/passwd", alt: "x" }];
    expect(rubricSchema.safeParse(badMedia).success).toBe(false);
  });

  it("keys grid rows like the checker's row_key and normalises whitespace like row_key_norm", () => {
    expect(gridRowKey("Criterion 2. The script  \"random_walker.py\"", "Creates a node called \"walker\"")).toBe(
      "Criterion 2. The script  \"random_walker.py\" [Creates a node called \"walker\"]",
    );
    expect(normKey("  Criterion 2.\tThe  script \n x ")).toBe("Criterion 2. The script x");
    const r = withDerivedKeys({
      sections: [
        {
          id: "s",
          title: "S",
          items: [
            { id: "g", type: "grid", title: "Crit  1", columns: [{ id: "y", label: "Yes" }], rows: [{ id: "r", label: "Row  A", key: "", keyNorm: "", required: true, points: {} }] },
            { id: "t", type: "short_text", title: "Code  of grader", key: "", keyNorm: "", required: true },
            { id: "b", type: "text_block", title: "Read me" },
          ],
        },
      ],
    });
    const units = unitsOf(r);
    expect(units.map((u) => [u.key, u.keyNorm])).toEqual([
      ["Crit  1 [Row  A]", "Crit 1 [Row A]"],
      ["Code  of grader", "Code of grader"],
    ]);
  });

  it("lists every answerable unit in sheet order with option points", () => {
    const units = unitsOf(DEMO_RUBRIC);
    expect(units).toHaveLength(12);
    const spacing = units.find((u) => u.row === "Wheel spacing is 0.35 m");
    expect(spacing?.options).toEqual([
      { label: "Yes", points: 3 },
      { label: "No", points: 0 },
    ]);
    expect(units.filter((u) => u.kind === "grid_row")).toHaveLength(5);
  });
});

describe("scoreRubric", () => {
  it("adds option points and applies penalties", () => {
    const answers = fullAnswers();
    const folder = unitsOf(DEMO_RUBRIC).find((u) => u.row?.startsWith("The package folder"))!;
    answers[folder.key] = "No";
    const joints = unitsOf(DEMO_RUBRIC).find((u) => u.kind === "single_choice")!;
    answers[joints.key] = "2-3 mistakes";
    const score = scoreRubric(DEMO_RUBRIC, answers);
    // spacing + diameter = 6; folder penalty −3; joints −2
    expect(score.points).toBe(1);
    expect(score.lines.find((l) => l.key === folder.key)?.points).toBe(-3);
  });

  it("interpolated penalties land between the extremes", () => {
    const answers = fullAnswers();
    const folder = unitsOf(DEMO_RUBRIC).find((u) => u.row?.startsWith("The package folder"))!;
    answers[folder.key] = "Almost, with slight error";
    expect(scoreRubric(DEMO_RUBRIC, answers).points).toBe(6 - 1.5);
  });

  it("sums every selected multi-choice option", () => {
    const answers = fullAnswers();
    const extras = unitsOf(DEMO_RUBRIC).find((u) => u.kind === "multi_choice")!;
    answers[extras.key] = ["Caster wheel", "Coloured materials"];
    expect(scoreRubric(DEMO_RUBRIC, answers).points).toBe(7.5);
  });

  it("reports the achievable range", () => {
    const s = scoreRubric(DEMO_RUBRIC, {});
    expect(s.max).toBe(6 + 2.5);
    expect(s.min).toBe(-3 - 2 - 2 - 4 - 2);
    expect(s.points).toBe(0);
  });

  it("scores unknown labels as zero", () => {
    const joints = unitsOf(DEMO_RUBRIC).find((u) => u.kind === "single_choice")!;
    expect(scoreRubric(DEMO_RUBRIC, { [joints.key]: "Maybe" }).points).toBe(0);
  });
});

describe("validateAnswers", () => {
  it("lists every missing required unit", () => {
    const v = validateAnswers(DEMO_RUBRIC, {});
    expect(v.ok).toBe(false);
    expect(v.missing).toHaveLength(unitsOf(DEMO_RUBRIC).filter((u) => u.required).length);
    expect(v.missing.map((m) => m.key)).not.toContain(unitsOf(DEMO_RUBRIC).find((u) => u.kind === "multi_choice")!.key);
  });

  it("treats blank text and empty selections as unanswered", () => {
    const answers = fullAnswers();
    const comment = unitsOf(DEMO_RUBRIC).find((u) => u.role === "student_comment")!;
    answers[comment.key] = "   ";
    const v = validateAnswers(DEMO_RUBRIC, answers);
    expect(v.missing.map((m) => m.key)).toEqual([comment.key]);
  });

  it("passes when everything required is answered", () => {
    expect(validateAnswers(DEMO_RUBRIC, fullAnswers())).toEqual({ ok: true, missing: [], invalid: [] });
  });

  it("S44: a Student dropdown takes one of its options or any six-digit code, nothing else", () => {
    const r = clone(DEMO_RUBRIC);
    for (const sec of r.sections)
      for (const [n, item] of sec.items.entries())
        if ("role" in item && item.role === "student_code") sec.items[n] = { ...item, type: "dropdown", options: [{ id: "s0", label: "910001", points: 0 }] } as typeof item;
    const sheet = withDerivedKeys(r);
    const key = unitsOf(sheet).find((u) => u.role === "student_code")!.key;
    const answers = fullAnswers();
    expect(validateAnswers(sheet, { ...answers, [key]: "910001" }).ok).toBe(true);
    expect(validateAnswers(sheet, { ...answers, [key]: "999998" }).ok).toBe(true);
    for (const bad of ["99999", "Jane Doe", "999998IASM"]) expect(validateAnswers(sheet, { ...answers, [key]: bad }).invalid, bad).toEqual([{ key, reason: "unknown_option" }]);
  });

  it("flags answers that are not the rubric's own options", () => {
    const answers = fullAnswers();
    const joints = unitsOf(DEMO_RUBRIC).find((u) => u.kind === "single_choice")!;
    answers[joints.key] = "Maybe";
    answers[unitsOf(DEMO_RUBRIC).find((u) => u.kind === "dropdown")!.key] = ["None", "On one wheel"];
    answers["Not a question"] = "Yes";
    const v = validateAnswers(DEMO_RUBRIC, answers);
    expect(v.ok).toBe(false);
    expect(v.invalid.map((i) => i.reason).sort()).toEqual(["not_multiple", "unknown_key", "unknown_option"]);
  });
});

describe("lintRubric", () => {
  it("accepts the demo rubric without errors", () => {
    expect(hasErrors(lintRubric(DEMO_RUBRIC))).toBe(false);
  });

  it("finds duplicate keys, empty options and missing required items", () => {
    const r = withDerivedKeys({
      sections: [
        {
          id: "s",
          title: "S",
          items: [
            { id: "a", type: "single_choice", title: "Same", key: "", keyNorm: "", required: false, options: [] },
            { id: "b", type: "dropdown", title: "Same ", key: "", keyNorm: "", required: false, options: [{ id: "o", label: "", points: 0 }] },
          ],
        },
        { id: "e", title: "Empty", items: [] },
      ],
    });
    const codes = lintRubric(r).map((i) => `${i.level}:${i.code}`);
    expect(codes).toEqual(
      expect.arrayContaining(["error:duplicate_key", "error:empty_options", "error:empty_label", "warning:no_required", "warning:empty_section"]),
    );
  });

  it("warns about media without alt text or content", () => {
    const r = clone(DEMO_RUBRIC);
    r.sections[2].items[1].media = [{ id: "m", kind: "image", mediaId: null, alt: "" }];
    const codes = lintRubric(r).map((i) => i.code);
    expect(codes).toContain("missing_alt");
    expect(codes).toContain("missing_media");
  });
});

describe("versioning", () => {
  const draft = (): Rubric => ({ ...clone(DEMO_RUBRIC), status: "draft" });

  it("publishing freezes the content", () => {
    const published = publish(draft());
    expect(published.status).toBe("published");
    expect(() => publish(published)).toThrow(RubricLockedError);
  });

  it("refuses to publish a sheet with errors", () => {
    const r = draft();
    r.sections = [{ id: "s", title: "S", items: [] }];
    expect(() => publish(r)).toThrow(RubricInvalidError);
  });

  it("a graded version becomes frozen; drafts cannot be graded", () => {
    expect(statusAfterGrade("published")).toBe("frozen");
    expect(statusAfterGrade("frozen")).toBe("frozen");
    expect(() => statusAfterGrade("draft")).toThrow(RubricInvalidError);
  });

  it("edit creates version n+1 as a draft copy without touching n", () => {
    const v1 = publish(draft());
    const v2 = nextDraft(v1);
    expect(v2.version).toBe(2);
    expect(v2.status).toBe("draft");
    v2.sections[0].title = "Changed";
    expect(v1.sections[0].title).toBe("Who is grading");
    expect(nextDraft(v1, 5).version).toBe(6);
  });
});
