/**
 * TEST ONLY — a SYNTHETIC Google Forms responses sheet in the real shape (S26 brief): the "Form responses 1" tab
 * (one row per submission: timestamp, grader email, both codes, one column per grid row, two comments) and the
 * "Numeric" tab (abbreviated per-criterion headers with their own numbering, a Weights row, then one row per
 * submission ending in Grade). Names, emails and codes are invented.
 */

export interface SyntheticSubmission {
  /** "dd/MM/yyyy HH:mm:ss", Tallinn wall clock. */
  at: string;
  email: string;
  graderCode: string;
  studentCode: string;
  answers: [string, string, string];
  commentStudent?: string;
  commentTeachers?: string;
  /** Out of 100; omit for a row without a grade. */
  grade?: number;
}

export const RESPONSE_CRITERIA = [
  "Criterion 1. General respect of the structure [Nodes are in the src folder]",
  "Criterion 1. General respect of the structure [There are only desired files]",
  "Criterion 4. Dimensions [Wheel spacing is 0.35 m]",
] as const;

const NUMERIC_CRITERIA = ["Criterion 1 Structure [Nodes in src]", "Criterion 1 Structure [Only desired files]", "Criterion 3 Dimensions [Wheel spacing]"];

export const SYNTHETIC_SUBMISSIONS: SyntheticSubmission[] = [
  {
    at: "05/03/2026 14:30:05",
    email: "grader.alpha@example.test",
    graderCode: "900001",
    studentCode: "100001",
    answers: ["Yes", "Yes", "No"],
    commentStudent: "Good structure; check the wheel spacing.",
    commentTeachers: "Borderline on criterion 4.",
    grade: 72.5,
  },
  // the form did not collect an email on this row: the grader code alone identifies Grader Bravo
  {
    at: "06/03/2026 09:00:00",
    email: "",
    graderCode: "900002IAPM",
    studentCode: "100002",
    answers: ["Yes", "No", "Yes"],
    commentStudent: "Remove the build folder.",
    grade: 81,
  },
  // a regrade of student 100001 by another grader, later
  {
    at: "12/03/2026 18:45:00",
    email: "outside.helper@example.test",
    graderCode: "900099",
    studentCode: "100001",
    answers: ["Yes", "Yes", "Yes"],
    commentStudent: "Regraded after the appeal.",
    grade: 90,
  },
  // no grade in Numeric yet
  { at: "13/03/2026 08:00:00", email: "grader.alpha@example.test", graderCode: "900001", studentCode: "100003", answers: ["No", "No", "No"] },
  // a student code nobody has
  { at: "14/03/2026 10:10:10", email: "grader.alpha@example.test", graderCode: "900001", studentCode: "199999", answers: ["Yes", "Yes", "Yes"], grade: 50 },
];

export interface SyntheticTabs {
  responses: unknown[][];
  numeric: unknown[][];
}

export function syntheticResponsesSheet(rows: SyntheticSubmission[] = SYNTHETIC_SUBMISSIONS, opts: { localised?: boolean } = {}): SyntheticTabs {
  const stamp = opts.localised ? "Horodateur" : "Timestamp";
  const email = opts.localised ? "Adresse e-mail" : "Email Address";
  return {
    responses: [
      [stamp, email, "Code of the student grading (your student code)", "Code of the student to grade", ...RESPONSE_CRITERIA, "Comments to the student", "Comments to the teachers"],
      ...rows.map((r) => [r.at, r.email, r.graderCode, r.studentCode, ...r.answers, r.commentStudent ?? "", r.commentTeachers ?? ""]),
    ],
    numeric: [
      [stamp, email, "Code of the student grading (your student code)", "Code of the student to grade", ...NUMERIC_CRITERIA, "Comments to student", "Grade"],
      ["Weights", "", "", "", 4, 3, 5, "", ""],
      ...rows.map((r) => [
        r.at,
        r.email,
        r.graderCode,
        r.studentCode,
        r.answers[0] === "Yes" ? 4 : 0,
        r.answers[1] === "Yes" ? 3 : 0,
        r.answers[2] === "Yes" ? 5 : 0,
        r.commentStudent ?? "",
        r.grade === undefined ? "" : r.grade,
      ]),
    ],
  };
}
