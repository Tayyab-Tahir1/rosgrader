import type { CheckCounts } from "@/components/status/CheckMeter";
import { STUDENTS } from "./people";

export type QueueState = "to-do" | "in-progress" | "graded";

export interface QueueRow {
  studentId: string;
  name: string;
  code: string;
  submittedAt: string;
  late?: string;
  extension?: string;
  checks: CheckCounts | null;
  gradedBefore?: string;
  state: QueueState;
  points?: number;
}

const s = (i: number) => STUDENTS[i];

/** Grader Alpha's Task 2 queue. */
export const QUEUE: QueueRow[] = [
  { studentId: s(6).id, name: s(6).name, code: s(6).code, submittedAt: "18 Sep 11:42", checks: { pass: 9, fail: 2, needsHuman: 3 }, gradedBefore: "Task 1", state: "in-progress" },
  { studentId: s(0).id, name: s(0).name, code: s(0).code, submittedAt: "17 Sep 22:05", checks: { pass: 12, fail: 0, needsHuman: 2 }, state: "to-do" },
  { studentId: s(2).id, name: s(2).name, code: s(2).code, submittedAt: "18 Sep 15:19", late: "2 h 19 min", checks: { pass: 8, fail: 3, needsHuman: 3 }, state: "to-do" },
  { studentId: s(4).id, name: s(4).name, code: s(4).code, submittedAt: "20 Sep 09:30", extension: "until 21 Sep", checks: { pass: 11, fail: 1, needsHuman: 2 }, state: "to-do" },
  { studentId: s(9).id, name: s(9).name, code: s(9).code, submittedAt: "18 Sep 12:58", checks: { pass: 13, fail: 0, needsHuman: 1 }, gradedBefore: "Task 1", state: "to-do" },
  { studentId: s(11).id, name: s(11).name, code: s(11).code, submittedAt: "16 Sep 18:41", checks: null, state: "to-do" },
  { studentId: s(13).id, name: s(13).name, code: s(13).code, submittedAt: "19 Sep 08:02", late: "19 h 2 min", checks: { pass: 5, fail: 6, needsHuman: 3 }, state: "to-do" },
  { studentId: s(15).id, name: s(15).name, code: s(15).code, submittedAt: "18 Sep 10:11", checks: { pass: 12, fail: 1, needsHuman: 1 }, state: "graded", points: 9.5 },
  { studentId: s(17).id, name: s(17).name, code: s(17).code, submittedAt: "17 Sep 20:37", checks: { pass: 14, fail: 0, needsHuman: 0 }, state: "graded", points: 10 },
  { studentId: s(19).id, name: s(19).name, code: s(19).code, submittedAt: "18 Sep 12:59", checks: { pass: 10, fail: 2, needsHuman: 2 }, gradedBefore: "Task 1", state: "graded", points: 8 },
];
