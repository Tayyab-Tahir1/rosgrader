import type { MoodleClient } from "./client";
import { MoodleTransportError } from "./errors";
import type { EnrolledUser, MoodleAssignment, MoodleSubmission } from "./schemas";

/** Everything Moodle knows about one course, fetched up front so the DB write can be a single transaction. */
export interface CourseSnapshot {
  moodleCourseId: number;
  /** When the fetch started; snapshots older than the last applied one are never written. */
  fetchedAt: Date;
  courseName: string | null;
  users: EnrolledUser[];
  assignments: MoodleAssignment[];
  submissions: Map<number, MoodleSubmission[]>;
  /** assignId → (moodle userId → extension due date, unix seconds) */
  extensions: Map<number, Map<number, number>>;
}

export async function fetchCourseSnapshot(
  moodle: MoodleClient,
  moodleCourseId: number,
  token: string,
  fetchedAt: Date = new Date(),
): Promise<CourseSnapshot> {
  const [users, assignResp] = await Promise.all([
    moodle.getEnrolledUsers(moodleCourseId, token),
    moodle.getAssignments(moodleCourseId, token),
  ]);
  const course = assignResp.courses.find((c) => c.id === moodleCourseId);
  // A course missing from the answer means "not visible to this token", not "no assignments": never let that
  // look like every assignment was deleted.
  if (!course) throw new MoodleTransportError(`Course ${moodleCourseId} is not visible to this Moodle token`);
  const assignments = course.assignments;
  const submissions = new Map<number, MoodleSubmission[]>();
  const extensions = new Map<number, Map<number, number>>();
  if (assignments.length > 0) {
    const ids = assignments.map((a) => a.id);
    const [subResp, flagResp] = await Promise.all([moodle.getSubmissions(ids, token), moodle.getUserFlags(ids, token)]);
    for (const a of subResp.assignments) submissions.set(a.assignmentid, a.submissions);
    for (const a of flagResp.assignments) {
      const perUser = new Map<number, number>();
      for (const f of a.userflags) if (f.extensionduedate > 0) perUser.set(f.userid, f.extensionduedate);
      extensions.set(a.assignmentid, perUser);
    }
  }
  return {
    moodleCourseId,
    fetchedAt,
    courseName: course.fullname ?? null,
    users,
    assignments,
    submissions,
    extensions,
  };
}
