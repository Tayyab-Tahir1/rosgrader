/**
 * Live-test probe for the supervisor (never run in CI). Given a Moodle mobile token, prints ONLY:
 * which needed web-service functions are available, the course's participant count, how many students have a
 * non-empty idnumber (a count — never the values), and the course's assignment names + due dates.
 *
 *   MOODLE_TOKEN=… [MOODLE_URL=https://moodle.taltech.ee] [COURSE_ID=37892] npm run probe
 */

export const NEEDED_FUNCTIONS = [
  "core_webservice_get_site_info",
  "core_user_get_users_by_field",
  "core_enrol_get_users_courses",
  "core_enrol_get_enrolled_users",
  "mod_assign_get_assignments",
  "mod_assign_get_submissions",
  "mod_assign_get_grades",
  "mod_assign_get_user_flags",
  "mod_assign_save_grade",
];

type Json = Record<string, unknown>;

async function ws(base: string, token: string, fn: string, params: Record<string, string> = {}): Promise<unknown> {
  const body = new URLSearchParams({ wstoken: token, wsfunction: fn, moodlewsrestformat: "json", ...params });
  const res = await fetch(`${base}/webservice/rest/server.php`, { method: "POST", body });
  if (!res.ok) throw new Error(`${fn}: HTTP ${res.status}`);
  const data = (await res.json()) as unknown;
  if (data && typeof data === "object" && "exception" in (data as Json)) {
    throw new Error(`${fn}: ${String((data as Json).errorcode)}`);
  }
  return data;
}

async function main(): Promise<void> {
  const token = process.env.MOODLE_TOKEN ?? "";
  if (!token) throw new Error("Set MOODLE_TOKEN (the wstoken from the live login; it is not printed)");
  const base = (process.env.MOODLE_URL || "https://moodle.taltech.ee").replace(/\/+$/, "");
  const courseId = process.env.COURSE_ID || "37892";

  const site = (await ws(base, token, "core_webservice_get_site_info")) as { functions?: { name: string }[] };
  const available = new Set((site.functions ?? []).map((f) => f.name));
  console.log("Web-service functions (mobile app service):");
  for (const fn of NEEDED_FUNCTIONS) console.log(`  ${available.has(fn) ? "yes" : "NO "}  ${fn}`);

  try {
    const people = (await ws(base, token, "core_enrol_get_enrolled_users", { courseid: courseId })) as {
      idnumber?: string;
      roles?: { shortname: string }[];
    }[];
    const students = people.filter((p) => (p.roles ?? []).some((r) => r.shortname === "student"));
    const withIdnumber = students.filter((p) => (p.idnumber ?? "").trim() !== "").length;
    console.log(`\nCourse ${courseId}: ${people.length} participants, ${students.length} with the student role`);
    console.log(`Students with a non-empty idnumber: ${withIdnumber} of ${students.length}`);
  } catch (error) {
    console.log(`\nCourse ${courseId} participants: unavailable (${error instanceof Error ? error.message : "error"})`);
  }

  try {
    const result = (await ws(base, token, "mod_assign_get_assignments", { "courseids[0]": courseId })) as {
      courses?: { assignments?: { name: string; duedate: number }[] }[];
    };
    const assignments = result.courses?.[0]?.assignments ?? [];
    console.log(`\nAssignments (${assignments.length}):`);
    for (const a of assignments) {
      const due = a.duedate ? new Date(a.duedate * 1000).toISOString().replace("T", " ").slice(0, 16) + " UTC" : "no due date";
      console.log(`  ${a.name} — due ${due}`);
    }
  } catch (error) {
    console.log(`\nAssignments: unavailable (${error instanceof Error ? error.message : "error"})`);
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
