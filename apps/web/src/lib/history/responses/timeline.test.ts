import { beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/lib/db/db";
import { memoryDb, testEnv } from "@/test/helpers";
import { describeEvent, studentTimeline } from "@/lib/allocation/timeline";
import { parseResponsesSheet } from "./parse";
import { applyResponses, planResponses, responsesFingerprint } from "./plan";
import { syntheticResponsesSheet } from "./testing/fixture";
import { responsesWorld } from "./testing/world";

describe("the admin timeline shows imported sheet gradings", () => {
  let db: Db;
  let w: ReturnType<typeof responsesWorld>;

  beforeEach(() => {
    testEnv();
    db = memoryDb();
    w = responsesWorld(db);
    const parsed = parseResponsesSheet(syntheticResponsesSheet());
    const source = { kind: "upload" as const, ref: "e".repeat(64) };
    applyResponses(db, w.admin, w.t1.id, parsed, source, { fingerprint: responsesFingerprint(planResponses(db, w.admin, w.t1.id, parsed, source)) });
  });

  it("labels them “Imported (responses sheet)”, marks earlier gradings", () => {
    const t1 = studentTimeline(db, w.admin, w.s1.id).tasks.find((t) => t.taskId === w.t1.id)!;
    const lines = t1.events.filter((e) => e.kind === "sheet_grading").map(describeEvent);
    expect(lines).toEqual(["Imported (responses sheet): 72.5 by Grader Alpha — earlier grading", "Imported (responses sheet): 90 by Outside Helper"]);
  });
});
