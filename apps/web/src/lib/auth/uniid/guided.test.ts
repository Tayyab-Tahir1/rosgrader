import { beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/lib/db/db";
import { auditLog } from "@/lib/db/schema";
import { memoryDb, testEnv } from "@/test/helpers";
import { auditGuidedStep, parseGuidedAction } from "./guided";
import type { GuidedStepView } from "./view";

const step = (over: Partial<GuidedStepView> = {}): GuidedStepView => ({
  id: 3,
  title: "Verify •••",
  headings: ["Confirm it's you", "We sent a code to •••"],
  actions: ["Text •••"],
  controls: [{ handle: 0, label: "Text •••", kind: "button" }],
  screenshot: "AAAA",
  ...over,
});

describe("auditGuidedStep", () => {
  let db: Db;
  beforeEach(() => {
    testEnv();
    db = memoryDb();
  });

  it("records login.guided_step with the masked title and headings only", () => {
    auditGuidedStep(db, step());
    const [entry] = db.select().from(auditLog).all();
    expect(entry).toMatchObject({ action: "login.guided_step", actorId: null, target: "step:3" });
    expect(entry.meta).toEqual({ title: "Verify •••", headings: ["Confirm it's you", "We sent a code to •••"] });
    expect(JSON.stringify(entry)).not.toContain("AAAA");
  });
});

describe("parseGuidedAction", () => {
  it("accepts a click and a fill, trimming nothing the user typed", () => {
    expect(parseGuidedAction({ step: 2, handle: 1 })).toEqual({ step: 2, handle: 1 });
    expect(parseGuidedAction({ step: 2, handle: 0, value: " 12 34 " })).toEqual({ step: 2, handle: 0, value: " 12 34 " });
  });

  it.each([
    [{}],
    [{ step: "2", handle: 1 }],
    [{ step: 2, handle: 1.5 }],
    [{ step: 2, handle: -1 }],
    [{ step: 2, handle: 1, value: 5 }],
    [{ step: 2, handle: 1, value: "x".repeat(201) }],
    [{ step: 2, handle: 99999 }],
    [{ step: 2, handle: 1, selector: "#anything" }],
  ])("rejects %j", (body) => {
    expect(parseGuidedAction(body as Record<string, unknown>)).toBeNull();
  });
});
