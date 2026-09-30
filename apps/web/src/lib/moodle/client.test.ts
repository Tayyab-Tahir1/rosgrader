import { mkdtempSync, readFileSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { MoodleClient } from "./client";
import {
  MoodleAccessError,
  MoodleApiError,
  MoodleAuthError,
  MoodleFileTooLargeError,
  MoodleTransportError,
} from "./errors";
import { encodeWsParams } from "./params";
import {
  createFakeMoodle,
  FAKE_BASE_URL,
  GOOD_TOKEN,
  loadCourseFixture,
} from "./testing/fake-moodle";

const tmp = () => mkdtempSync(path.join(tmpdir(), "moodle-client-"));

describe("encodeWsParams", () => {
  it("encodes arrays, nested objects and booleans the Moodle way", () => {
    const p = encodeWsParams({
      courseids: [37892, 41000],
      plugindata: { assignfeedbackcomments_editor: { text: "ok & good", format: 2 } },
      addattempt: false,
      applytoall: true,
      skipped: undefined,
      none: null,
    });
    expect(p.get("courseids[0]")).toBe("37892");
    expect(p.get("courseids[1]")).toBe("41000");
    expect(p.get("plugindata[assignfeedbackcomments_editor][text]")).toBe("ok & good");
    expect(p.get("addattempt")).toBe("0");
    expect(p.get("applytoall")).toBe("1");
    expect([...p.keys()]).not.toContain("skipped");
    expect([...p.keys()]).not.toContain("none");
  });
});

describe("MoodleClient.callWs", () => {
  const fake = () => createFakeMoodle([loadCourseFixture("course-37892-2026-autumn")]);

  it("posts form-encoded with the token in the body, never in the URL", async () => {
    let seen: { url: string; init?: RequestInit } | undefined;
    const client = new MoodleClient({
      baseUrl: FAKE_BASE_URL,
      fetch: async (url, init) => {
        seen = { url, init };
        return new Response('{"assignments":[]}', { headers: { "content-type": "application/json" } });
      },
    });
    await client.getSubmissions([501, 502], "secret-token");
    expect(seen?.url).toBe(`${FAKE_BASE_URL}/webservice/rest/server.php?moodlewsrestformat=json`);
    expect(seen?.url).not.toContain("secret-token");
    expect(seen?.init?.method).toBe("POST");
    const body = new URLSearchParams(String(seen?.init?.body));
    expect(body.get("wstoken")).toBe("secret-token");
    expect(body.get("wsfunction")).toBe("mod_assign_get_submissions");
    expect(body.get("assignmentids[0]")).toBe("501");
    expect(body.get("assignmentids[1]")).toBe("502");
  });

  it("maps invalidtoken to a re-login signal", async () => {
    const err = await fake().client.getSiteInfo("bad").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MoodleAuthError);
    expect((err as MoodleAuthError).relogin).toBe(true);
    expect((err as MoodleAuthError).errorcode).toBe("invalidtoken");
  });

  it("maps access exceptions and other Moodle errors to typed errors", async () => {
    const client = new MoodleClient({
      baseUrl: FAKE_BASE_URL,
      fetch: async () =>
        new Response(JSON.stringify({ exception: "webservice_access_exception", errorcode: "accessexception", message: "no" })),
    });
    await expect(client.getGrades([1], GOOD_TOKEN)).rejects.toBeInstanceOf(MoodleAccessError);

    const other = new MoodleClient({
      baseUrl: FAKE_BASE_URL,
      fetch: async () => new Response(JSON.stringify({ exception: "moodle_exception", errorcode: "invalidparameter", message: "bad" })),
    });
    const e = await other.getGrades([1], GOOD_TOKEN).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(MoodleApiError);
    expect(e).not.toBeInstanceOf(MoodleAuthError);
  });

  it("rejects payloads that do not match the schema", async () => {
    const client = new MoodleClient({
      baseUrl: FAKE_BASE_URL,
      fetch: async () => new Response(JSON.stringify({ unexpected: true })),
    });
    await expect(client.getSiteInfo(GOOD_TOKEN)).rejects.toBeInstanceOf(MoodleTransportError);
  });

  it("wraps network failures and HTTP errors", async () => {
    const down = new MoodleClient({
      baseUrl: FAKE_BASE_URL,
      fetch: async () => {
        throw new Error("ECONNREFUSED");
      },
    });
    await expect(down.getSiteInfo(GOOD_TOKEN)).rejects.toBeInstanceOf(MoodleTransportError);
    const five = new MoodleClient({ baseUrl: FAKE_BASE_URL, fetch: async () => new Response("x", { status: 502 }) });
    await expect(five.getSiteInfo(GOOD_TOKEN)).rejects.toThrow(/HTTP 502/);
  });

  it("returns typed wrappers over the fixtures", async () => {
    const { client } = fake();
    const info = await client.getSiteInfo(GOOD_TOKEN);
    expect(info.userid).toBe(2001);
    const users = await client.getEnrolledUsers(37892, GOOD_TOKEN);
    expect(users.find((u) => u.id === 1001)?.idnumber).toBe("900001");
    const asg = await client.getAssignments(37892, GOOD_TOKEN);
    expect(asg.courses[0].assignments.map((a) => a.name)).toEqual(["Task 1", "Task 2", "Task 3.1"]);
    const subs = await client.getSubmissions([502], GOOD_TOKEN);
    expect(subs.assignments[0].submissions).toHaveLength(4);
    const flags = await client.getUserFlags([502], GOOD_TOKEN);
    expect(flags.assignments[0].userflags[0].userid).toBe(1005);
    const grades = await client.getGrades([502], GOOD_TOKEN);
    expect(grades.assignments[0].grades).toEqual([]);
    const courses = await client.getUserCourses(2001, GOOD_TOKEN);
    expect(courses[0].id).toBe(37892);
  });

  it("saveGrade sends Moodle's plugindata encoding", async () => {
    const f = fake();
    await f.client.saveGrade({ assignId: 502, userId: 1001, grade: 8.5, feedback: "Nice" }, GOOD_TOKEN);
    const call = f.calls.at(-1);
    expect(call?.fn).toBe("mod_assign_save_grade");
    expect(call?.params.get("grade")).toBe("8.5");
    expect(call?.params.get("plugindata[assignfeedbackcomments_editor][text]")).toBe("Nice");
    expect(call?.params.get("addattempt")).toBe("0");
  });
});

describe("MoodleClient.downloadFile", () => {
  const fileurl = `${FAKE_BASE_URL}/webservice/pluginfile.php/12/assignsubmission_file/submission_files/1/screenshot.png`;

  it("streams to disk atomically and reports the size", async () => {
    const f = createFakeMoodle([loadCourseFixture("course-37892-2026-autumn")]);
    const dest = path.join(tmp(), "a", "b", "screenshot.png");
    const n = await f.client.downloadFile(fileurl, GOOD_TOKEN, dest);
    expect(n).toBe(900);
    expect(readFileSync(dest)).toHaveLength(900);
    expect(existsSync(`${dest}.part`)).toBe(false);
  });

  it("rewrites plain pluginfile URLs to webservice/pluginfile.php and adds the token", () => {
    const { client } = createFakeMoodle([]);
    const u = new URL(client.pluginfileUrl(`${FAKE_BASE_URL}/pluginfile.php/1/x/y/z.zip`, "T"));
    expect(u.pathname).toBe("/webservice/pluginfile.php/1/x/y/z.zip");
    expect(u.searchParams.get("token")).toBe("T");
  });

  it("refuses to send the token to a foreign host", async () => {
    const { client } = createFakeMoodle([]);
    await expect(
      client.downloadFile("https://evil.example.test/webservice/pluginfile.php/1/a.zip", "T", path.join(tmp(), "x")),
    ).rejects.toThrow(/foreign host/);
  });

  it("enforces the size cap from content-length and while streaming, leaving no files behind", async () => {
    const dir = tmp();
    const f = createFakeMoodle([loadCourseFixture("course-37892-2026-autumn")]);
    await expect(f.client.downloadFile(fileurl, GOOD_TOKEN, path.join(dir, "big.zip"), 500)).rejects.toBeInstanceOf(
      MoodleFileTooLargeError,
    );

    // no content-length header → the streaming limiter must trip
    const noLength = new MoodleClient({
      baseUrl: FAKE_BASE_URL,
      fetch: async () => new Response(new ReadableStream({ start(c) { c.enqueue(new Uint8Array(600)); c.enqueue(new Uint8Array(600)); c.close(); } })),
    });
    await expect(noLength.downloadFile(fileurl, GOOD_TOKEN, path.join(dir, "stream.zip"), 1000)).rejects.toBeInstanceOf(
      MoodleFileTooLargeError,
    );
    expect(readdirSync(dir)).toEqual([]);
  });

  it("turns a JSON error body into a typed error", async () => {
    const f = createFakeMoodle([loadCourseFixture("course-37892-2026-autumn")]);
    await expect(f.client.downloadFile(fileurl, "bad", path.join(tmp(), "x.zip"))).rejects.toBeInstanceOf(MoodleAuthError);
  });
});
