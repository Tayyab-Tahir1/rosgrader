import { readFileSync } from "node:fs";
import path from "node:path";
import { fixedSafety, type SafetyProbe } from "@/lib/safety/runtime";
import { MoodleClient, type FetchLike } from "../client";

export interface FakeCourse {
  siteInfo: Record<string, unknown>;
  course: { id: number; fullname: string; shortname?: string };
  enrolled: Record<string, unknown>[];
  assignments: { id: number; cmid: number; course: number; name: string; duedate: number; cutoffdate: number }[];
  submissions: Record<string, Record<string, unknown>[]>;
  flags: Record<string, Record<string, unknown>[]>;
  grades: Record<string, Record<string, unknown>[]>;
}

const FIXTURE_DIR = path.resolve(process.cwd(), "../../fixtures/moodle");

export function loadCourseFixture(name: "course-37892-2026-autumn" | "course-41000-2027-autumn"): FakeCourse {
  return JSON.parse(readFileSync(path.join(FIXTURE_DIR, `${name}.json`), "utf8")) as FakeCourse;
}

export function loadErrorFixtures(): Record<string, Record<string, string>> {
  return JSON.parse(readFileSync(path.join(FIXTURE_DIR, "errors.json"), "utf8"));
}

export const FAKE_BASE_URL = "https://moodle.example.test";
export const GOOD_TOKEN = "tok-good";

export interface FakeMoodle {
  fetch: FetchLike;
  client: MoodleClient;
  courses: FakeCourse[];
  /** Every request as `{fn, params}` (WS calls) or `{file}` (downloads). */
  calls: { fn: string; params: URLSearchParams }[];
  downloads: string[];
  /** pluginfile pathname → byte count actually served (simulates truncated / oversized downloads). */
  sizeOverrides: Map<string, number>;
}

/** In-memory Moodle serving the fixtures — no network. Mutate `courses` between syncs to simulate changes. */
export function createFakeMoodle(courses: FakeCourse[], userId = 2001, safety: SafetyProbe = fixedSafety(false)): FakeMoodle {
  const fake: FakeMoodle = {
    courses,
    calls: [],
    downloads: [],
    sizeOverrides: new Map(),
    fetch: undefined as never,
    client: undefined as never,
  };
  const json = (data: unknown) =>
    new Response(JSON.stringify(data), { status: 200, headers: { "content-type": "application/json" } });
  const errors = loadErrorFixtures();

  fake.fetch = async (input, init) => {
    const url = new URL(input);
    if (url.pathname === "/webservice/pluginfile.php" || url.pathname.startsWith("/webservice/pluginfile.php/")) {
      if (url.searchParams.get("token") !== GOOD_TOKEN) return json(errors.invalidtoken);
      fake.downloads.push(url.pathname);
      const name = decodeURIComponent(url.pathname.split("/").pop() ?? "");
      const size = fake.sizeOverrides.get(url.pathname) ?? findFileSize(courses, url.pathname);
      return new Response(Buffer.alloc(size, name.charCodeAt(0)), {
        status: 200,
        headers: { "content-type": "application/octet-stream", "content-length": String(size) },
      });
    }
    if (url.pathname !== "/webservice/rest/server.php") return new Response("nf", { status: 404 });
    const params = new URLSearchParams(String(init?.body ?? ""));
    const fn = params.get("wsfunction") ?? "";
    fake.calls.push({ fn, params });
    if (params.get("wstoken") !== GOOD_TOKEN) return json(errors.invalidtoken);

    const ids = (prefix: string) =>
      [...params.entries()].filter(([k]) => k.startsWith(`${prefix}[`)).map(([, v]) => Number(v));
    const courseOf = (assignId: number) => courses.find((c) => c.assignments.some((a) => a.id === assignId));

    switch (fn) {
      case "core_webservice_get_site_info":
        return json({ ...courses[0].siteInfo, userid: userId });
      case "core_enrol_get_users_courses":
        return json(courses.map((c) => ({ ...c.course, idnumber: "" })));
      case "core_enrol_get_enrolled_users": {
        const c = courses.find((x) => x.course.id === Number(params.get("courseid")));
        return c ? json(c.enrolled) : json(errors.other);
      }
      case "mod_assign_get_assignments": {
        const wanted = ids("courseids");
        return json({
          courses: courses
            .filter((c) => wanted.includes(c.course.id))
            .map((c) => ({ id: c.course.id, fullname: c.course.fullname, assignments: c.assignments })),
          warnings: [],
        });
      }
      case "mod_assign_get_submissions":
        return json({
          assignments: ids("assignmentids").map((id) => ({
            assignmentid: id,
            submissions: courseOf(id)?.submissions[String(id)] ?? [],
          })),
          warnings: [],
        });
      case "mod_assign_get_user_flags":
        return json({
          assignments: ids("assignmentids").map((id) => ({
            assignmentid: id,
            userflags: courseOf(id)?.flags[String(id)] ?? [],
          })),
          warnings: [],
        });
      case "mod_assign_get_grades":
        // a key set to null answers `grades: null` (malformed); an assignment without a key is left out of the reply
        return json({
          assignments: ids("assignmentids")
            .filter((id) => courseOf(id) === undefined || String(id) in courseOf(id)!.grades)
            .map((id) => ({ assignmentid: id, grades: courseOf(id)?.grades[String(id)] ?? (courseOf(id) ? null : []) })),
          warnings: [],
        });
      case "mod_assign_save_grade":
        return json(null);
      default:
        return json(errors.accessexception);
    }
  };
  fake.client = new MoodleClient({ baseUrl: FAKE_BASE_URL, fetch: fake.fetch, safety });
  return fake;
}

function findFileSize(courses: FakeCourse[], pathname: string): number {
  for (const c of courses) {
    for (const subs of Object.values(c.submissions)) {
      for (const s of subs) {
        const plugins = (s.plugins ?? []) as { fileareas: { files: { fileurl: string; filesize: number }[] }[] }[];
        for (const p of plugins) {
          for (const a of p.fileareas) {
            const f = a.files.find((x) => new URL(x.fileurl).pathname === pathname);
            if (f) return f.filesize;
          }
        }
      }
    }
  }
  return 16;
}
