import { z } from "zod";
import { DomainError } from "@/lib/auth/types";
import type { MoodleClient } from "@/lib/moodle/client";
import type { AssignmentInfo, PublishPort } from "./types";

const num = z.union([z.number(), z.string().regex(/^-?\d+(\.\d+)?$/).transform(Number)]);

const assignmentsRaw = z.looseObject({
  courses: z.array(
    z.looseObject({
      id: num,
      assignments: z.array(
        z.looseObject({
          id: num,
          /** Maximum grade; a negative number is a scale id; 0 = not graded. */
          grade: num.nullish(),
          markingworkflow: z.union([z.number(), z.boolean(), z.string()]).nullish(),
        }),
      ),
    }),
  ),
});

export function assignmentInfo(raw: unknown, courseMoodleId: number, assignId: number): AssignmentInfo {
  const parsed = assignmentsRaw.parse(raw);
  const course = parsed.courses.find((c) => c.id === courseMoodleId);
  const a = course?.assignments.find((x) => x.id === assignId);
  if (!a) throw new DomainError("assignment_not_found", "Moodle doesn't list this assignment in the course (was it removed?).");
  const grade = a.grade ?? 0;
  const wf = a.markingworkflow;
  return {
    assignId,
    maxGrade: grade > 0 ? grade : null,
    kind: grade > 0 ? "points" : grade < 0 ? "scale" : "none",
    markingWorkflow: wf === true || wf === 1 || wf === "1",
  };
}

/** The publish port over a MoodleClient and the acting admin's own token. */
export function moodlePort(client: MoodleClient, token: string): PublishPort {
  return {
    async assignment(courseMoodleId, assignId) {
      const raw = await client.callWs("mod_assign_get_assignments", { courseids: [courseMoodleId] }, token, z.unknown());
      return assignmentInfo(raw, courseMoodleId, assignId);
    },
    saveGrade: (call) =>
      client.saveGrade(
        { assignId: call.assignId, userId: call.userId, grade: call.grade, feedback: call.feedback, workflowState: call.workflowState, courseId: call.courseMoodleId },
        token,
      ),
  };
}
