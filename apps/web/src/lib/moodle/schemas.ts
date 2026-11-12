import { z } from "zod";

/** Moodle sends numbers as numbers *or* numeric strings depending on the function; accept both. */
const num = z.union([z.number(), z.string().regex(/^-?\d+(\.\d+)?$/).transform(Number)]);
const int = num.pipe(z.number().int());

/** Moodle emits JSON `null` for unset fields: accept null/undefined and normalise to `undefined`. */
const opt = <T extends z.ZodType>(schema: T) => schema.nullish().transform((v) => v ?? undefined);
/** Same, but with a default (`0`, `""`, …) when the field is absent or null. */
const orDefault = <T extends z.ZodType>(schema: T, fallback: z.output<T>) =>
  schema.nullish().transform((v): z.output<T> => v ?? fallback);

export const siteInfoSchema = z.looseObject({
  sitename: opt(z.string()),
  username: z.string(),
  firstname: orDefault(z.string(), ""),
  lastname: orDefault(z.string(), ""),
  fullname: z.string(),
  userid: int,
  siteurl: opt(z.string()),
  release: opt(z.string()),
  userissiteadmin: opt(z.boolean()),
  functions: orDefault(z.array(z.looseObject({ name: z.string() })), []),
});
export type SiteInfo = z.infer<typeof siteInfoSchema>;

export const enrolledUserSchema = z.looseObject({
  id: int,
  username: opt(z.string()),
  firstname: orDefault(z.string(), ""),
  lastname: orDefault(z.string(), ""),
  fullname: z.string(),
  email: opt(z.string()),
  idnumber: opt(z.string()),
  roles: opt(z.array(z.looseObject({ shortname: opt(z.string()) }))),
  /** S45: the participant's groups; absent when the token can't see groups. */
  groups: opt(z.array(z.looseObject({ id: int, name: orDefault(z.string(), "") }))),
});
export type EnrolledUser = z.infer<typeof enrolledUserSchema>;
export const enrolledUsersSchema = z.array(enrolledUserSchema);

const assignmentSchema = z.looseObject({
  id: int,
  cmid: int,
  course: opt(int),
  name: z.string(),
  duedate: orDefault(int, 0),
  cutoffdate: orDefault(int, 0),
  allowsubmissionsfromdate: orDefault(int, 0),
  /** Maximum grade in points; a negative number is a scale id, 0 = not graded (S52). */
  grade: num.nullish(),
});
export const assignmentsSchema = z.looseObject({
  courses: z.array(
    z.looseObject({
      id: int,
      fullname: opt(z.string()),
      assignments: orDefault(z.array(assignmentSchema), []),
    }),
  ),
});
export type MoodleAssignment = z.infer<typeof assignmentSchema>;

const fileSchema = z.looseObject({
  filename: z.string(),
  filepath: opt(z.string()),
  fileurl: z.string(),
  filesize: int,
  mimetype: opt(z.string()),
  timemodified: opt(int),
});
export type MoodleFile = z.infer<typeof fileSchema>;

const submissionSchema = z.looseObject({
  id: int,
  userid: int,
  groupid: orDefault(int, 0),
  attemptnumber: orDefault(int, 0),
  timemodified: int,
  status: z.string(),
  latest: opt(z.union([z.number(), z.boolean()])),
  plugins: orDefault(
    z.array(
      z.looseObject({
        type: z.string(),
        fileareas: orDefault(
          z.array(
            z.looseObject({
              area: opt(z.string()),
              files: orDefault(z.array(fileSchema), []),
            }),
          ),
          [],
        ),
        /** The online-text plugin's text (S52: whether a submission holds anything besides files). */
        editorfields: z.array(z.looseObject({ text: z.string().nullish() })).nullish(),
      }),
    ),
    [],
  ),
});
export type MoodleSubmission = z.infer<typeof submissionSchema>;
export const submissionsSchema = z.looseObject({
  assignments: z.array(
    z.looseObject({ assignmentid: int, submissions: orDefault(z.array(submissionSchema), []) }),
  ),
});

export const gradesSchema = z.looseObject({
  assignments: z.array(
    z.looseObject({
      assignmentid: int,
      // null / absent = Moodle did not answer for this assignment (never read as "no grades")
      grades: opt(
        z.array(
          z.looseObject({
            userid: int,
            attemptnumber: orDefault(int, 0),
            grade: opt(z.string()),
            grader: opt(int),
            timemodified: opt(int),
          }),
        ),
      ),
    }),
  ),
});
export type GradesResponse = z.infer<typeof gradesSchema>;

export const userFlagsSchema = z.looseObject({
  assignments: z.array(
    z.looseObject({
      assignmentid: int,
      userflags: orDefault(
        z.array(z.looseObject({ userid: int, extensionduedate: orDefault(int, 0), locked: opt(int) })),
        [],
      ),
    }),
  ),
});
export type UserFlagsResponse = z.infer<typeof userFlagsSchema>;

export const userCoursesSchema = z.array(
  z.looseObject({
    id: int,
    fullname: z.string(),
    shortname: opt(z.string()),
    idnumber: opt(z.string()),
    startdate: opt(int),
    enddate: opt(int),
  }),
);
export type MoodleCourseSummary = z.infer<typeof userCoursesSchema>[number];

/** `mod_assign_save_grade` returns JSON `null` on success. */
export const nullSchema = z.null();
