import { z } from "zod";

/** Moodle sends numbers as numbers *or* numeric strings depending on the function; accept both. */
const num = z.union([z.number(), z.string().regex(/^-?\d+(\.\d+)?$/).transform(Number)]);
const int = num.pipe(z.number().int());

export const siteInfoSchema = z.looseObject({
  sitename: z.string().optional(),
  username: z.string(),
  firstname: z.string().optional().default(""),
  lastname: z.string().optional().default(""),
  fullname: z.string(),
  userid: int,
  siteurl: z.string().optional(),
  release: z.string().optional(),
  userissiteadmin: z.boolean().optional(),
  functions: z.array(z.looseObject({ name: z.string() })).optional().default([]),
});
export type SiteInfo = z.infer<typeof siteInfoSchema>;

export const enrolledUserSchema = z.looseObject({
  id: int,
  username: z.string().optional(),
  firstname: z.string().optional().default(""),
  lastname: z.string().optional().default(""),
  fullname: z.string(),
  email: z.string().optional(),
  idnumber: z.string().optional(),
  roles: z.array(z.looseObject({ shortname: z.string().optional() })).optional(),
});
export type EnrolledUser = z.infer<typeof enrolledUserSchema>;
export const enrolledUsersSchema = z.array(enrolledUserSchema);

const assignmentSchema = z.looseObject({
  id: int,
  cmid: int,
  course: int.optional(),
  name: z.string(),
  duedate: int.optional().default(0),
  cutoffdate: int.optional().default(0),
  allowsubmissionsfromdate: int.optional().default(0),
});
export const assignmentsSchema = z.looseObject({
  courses: z.array(
    z.looseObject({
      id: int,
      fullname: z.string().optional(),
      assignments: z.array(assignmentSchema).optional().default([]),
    }),
  ),
});
export type MoodleAssignment = z.infer<typeof assignmentSchema>;

const fileSchema = z.looseObject({
  filename: z.string(),
  filepath: z.string().optional(),
  fileurl: z.string(),
  filesize: int,
  mimetype: z.string().optional(),
  timemodified: int.optional(),
});
export type MoodleFile = z.infer<typeof fileSchema>;

const submissionSchema = z.looseObject({
  id: int,
  userid: int,
  attemptnumber: int.optional().default(0),
  timemodified: int,
  status: z.string(),
  latest: z.union([z.number(), z.boolean()]).optional(),
  plugins: z
    .array(
      z.looseObject({
        type: z.string(),
        fileareas: z
          .array(z.looseObject({ area: z.string().optional(), files: z.array(fileSchema).optional().default([]) }))
          .optional()
          .default([]),
      }),
    )
    .optional()
    .default([]),
});
export type MoodleSubmission = z.infer<typeof submissionSchema>;
export const submissionsSchema = z.looseObject({
  assignments: z.array(z.looseObject({ assignmentid: int, submissions: z.array(submissionSchema).default([]) })),
});

export const gradesSchema = z.looseObject({
  assignments: z.array(
    z.looseObject({
      assignmentid: int,
      grades: z
        .array(
          z.looseObject({
            userid: int,
            attemptnumber: int.optional().default(0),
            grade: z.string().optional(),
            grader: int.optional(),
            timemodified: int.optional(),
          }),
        )
        .default([]),
    }),
  ),
});
export type GradesResponse = z.infer<typeof gradesSchema>;

export const userFlagsSchema = z.looseObject({
  assignments: z.array(
    z.looseObject({
      assignmentid: int,
      userflags: z
        .array(z.looseObject({ userid: int, extensionduedate: int.optional().default(0), locked: int.optional() }))
        .default([]),
    }),
  ),
});
export type UserFlagsResponse = z.infer<typeof userFlagsSchema>;

export const userCoursesSchema = z.array(
  z.looseObject({
    id: int,
    fullname: z.string(),
    shortname: z.string().optional(),
    idnumber: z.string().optional(),
    startdate: int.optional(),
    enddate: int.optional(),
  }),
);
export type MoodleCourseSummary = z.infer<typeof userCoursesSchema>[number];

/** `mod_assign_save_grade` returns JSON `null` on success. */
export const nullSchema = z.null();
