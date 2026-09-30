/** Synthetic people for the static mockup. Codes start with 9, emails use example.test. */
export interface MockGrader {
  id: string;
  name: string;
  initials: string;
  code: string;
}

export interface MockStudent {
  id: string;
  name: string;
  code: string;
  email: string;
}

export { COURSE_LABEL } from "@/lib/course";

export const GRADERS: MockGrader[] = [
  { id: "g-alpha", name: "Grader Alpha", initials: "GA", code: "GA" },
  { id: "g-bravo", name: "Grader Bravo", initials: "GB", code: "GB" },
  { id: "g-charlie", name: "Grader Charlie", initials: "GC", code: "GC" },
  { id: "g-delta", name: "Grader Delta", initials: "GD", code: "GD" },
  { id: "g-echo", name: "Grader Echo", initials: "GE", code: "GE" },
];

export const STUDENTS: MockStudent[] = Array.from({ length: 24 }, (_, i) => {
  const n = String(i + 1).padStart(2, "0");
  return { id: `s-${n}`, name: `Student ${n}`, code: `9001${n}`, email: `student.${n}@example.test` };
});

export interface MockTask {
  id: string;
  title: string;
  due: string;
}

export const TASKS: MockTask[] = [
  { id: "task-1", title: "Task 1", due: "11 Sep" },
  { id: "task-2", title: "Task 2", due: "18 Sep" },
  { id: "task-3.1", title: "Task 3.1", due: "25 Sep" },
  { id: "task-3.2", title: "Task 3.2", due: "2 Oct" },
  { id: "task-4.1", title: "Task 4.1", due: "9 Oct" },
  { id: "task-4.2", title: "Task 4.2", due: "16 Oct" },
  { id: "task-5.1", title: "Task 5.1", due: "23 Oct" },
  { id: "task-5.2", title: "Task 5.2", due: "30 Oct" },
];

export const CURRENT_TASK = TASKS[1];

export const MOCK_ADMIN = { name: "Admin Bootstrap", email: "admin.bootstrap@example.test", role: "admin" as const };
export const MOCK_GRADER = { name: "Grader Alpha", email: "grader.alpha@example.test", role: "grader" as const };
