import { beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/lib/db/db";
import { memoryDb, testEnv } from "@/test/helpers";
import { pairDistances, priorGradings } from "@/lib/allocation/rotation";
import { addGraderLink } from "./links";
import { parseResponsesSheet } from "./parse";
import { applyResponses, planResponses, responsesFingerprint, UPLOAD_REF } from "./plan";
import { SYNTHETIC_SUBMISSIONS, syntheticResponsesSheet } from "./testing/fixture";
import { responsesWorld } from "./testing/world";

describe("imported sheet gradings count for rotation (graded this student before)", () => {
  let db: Db;
  let w: ReturnType<typeof responsesWorld>;

  beforeEach(() => {
    testEnv();
    db = memoryDb();
    w = responsesWorld(db);
    const rows = [...SYNTHETIC_SUBMISSIONS, { ...SYNTHETIC_SUBMISSIONS[1], at: "20/03/2026 10:00:00", email: "someone.else@example.test", graderCode: "777777" }];
    const parsed = parseResponsesSheet(syntheticResponsesSheet(rows));
    const source = { kind: "upload" as const, ref: UPLOAD_REF };
    applyResponses(db, w.admin, w.t1.id, parsed, source, { fingerprint: responsesFingerprint(planResponses(db, w.admin, w.t1.id, parsed, source)) });
  });

  it("matched users and pending graders count on later tasks — every grader of the student, latest or earlier", () => {
    const prior = priorGradings(db, w.t2.id, [w.s1.id, w.s2.id]);
    expect(prior.get(w.s1.id)?.map((p) => [p.by, p.by === "user" ? p.graderId : p.pendingGraderId, p.imported, p.points])).toEqual([
      ["user", w.alpha.id, "responses_sheet", 72.5],
      ["pending", w.helper.id, "responses_sheet", 90],
    ]);
    expect(prior.get(w.s2.id)?.map((p) => (p.by === "user" ? p.graderId : null))).toEqual([w.bravo.id]); // the label-only grader is not counted
    expect(pairDistances(prior).get(w.s1.id)?.get(w.alpha.id)).toBe(1);
  });

  it("never on the same or an earlier task", () => {
    expect(priorGradings(db, w.t1.id, [w.s1.id]).get(w.s1.id)).toBeUndefined();
  });

  it("rows attributed through a sheet-email link count too", () => {
    addGraderLink(db, w.admin, { email: "someone.else@example.test", target: { kind: "user", userId: w.charlie.id } }, w.now);
    const rows = [...SYNTHETIC_SUBMISSIONS, { ...SYNTHETIC_SUBMISSIONS[1], at: "20/03/2026 10:00:00", email: "someone.else@example.test", graderCode: "777777" }];
    const parsed = parseResponsesSheet(syntheticResponsesSheet(rows));
    const source = { kind: "upload" as const, ref: UPLOAD_REF };
    applyResponses(db, w.admin, w.t1.id, parsed, source, { fingerprint: responsesFingerprint(planResponses(db, w.admin, w.t1.id, parsed, source)) });
    expect(priorGradings(db, w.t2.id, [w.s2.id]).get(w.s2.id)?.map((p) => (p.by === "user" ? p.graderId : null))).toEqual(expect.arrayContaining([w.charlie.id, w.bravo.id]));
  });
});
