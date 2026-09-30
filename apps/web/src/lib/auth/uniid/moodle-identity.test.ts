import { describe, expect, it } from "vitest";
import { NEEDED_FUNCTIONS } from "./capabilities";
import { MoodleIdentityError, resolveMoodleIdentity } from "./moodle-identity";

const BASE = "https://moodle.example.test";

type Handler = (fn: string, params: URLSearchParams) => unknown;

function fakeFetch(handler: Handler, calls: URLSearchParams[] = []): typeof fetch {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    expect(String(url)).toBe(`${BASE}/webservice/rest/server.php`);
    const params = new URLSearchParams(String(init?.body));
    calls.push(params);
    return new Response(JSON.stringify(handler(params.get("wsfunction") ?? "", params)), { status: 200 });
  }) as typeof fetch;
}

const siteInfo = (overrides: Record<string, unknown> = {}) => ({
  userid: 4242,
  username: "synth.grader",
  fullname: "Synthetic Grader",
  siteurl: BASE,
  functions: [{ name: "core_webservice_get_site_info" }, { name: "core_user_get_users_by_field" }, { name: "mod_assign_get_submissions" }, { name: "tool_mobile_get_config" }],
  ...overrides,
});

const standard: Handler = (fn, p) =>
  fn === "core_webservice_get_site_info" ? siteInfo() : [{ id: Number(p.get("values[0]")), email: "Synth.Grader@Example.TEST " }];

describe("resolveMoodleIdentity", () => {
  it("builds the identity from site info + profile email (lower-cased) and keeps the token", async () => {
    const calls: URLSearchParams[] = [];
    const { identity, capabilities } = await resolveMoodleIdentity("tok123", { baseUrl: BASE, fetchImpl: fakeFetch(standard, calls) });
    expect(identity).toEqual({ moodleUserId: 4242, username: "synth.grader", email: "synth.grader@example.test", fullName: "Synthetic Grader", moodleToken: "tok123" });
    expect(calls[1].get("wsfunction")).toBe("core_user_get_users_by_field");
    expect(calls[1].get("field")).toBe("id");
    expect(calls[1].get("values[0]")).toBe("4242");
    expect(calls.every((c) => c.get("wstoken") === "tok123" && c.get("moodlewsrestformat") === "json")).toBe(true);
    expect(capabilities.available).toEqual(["core_webservice_get_site_info", "core_user_get_users_by_field", "mod_assign_get_submissions"]);
    expect(capabilities.missing).toContain("mod_assign_save_grade");
    expect(capabilities.available.length + capabilities.missing.length).toBe(NEEDED_FUNCTIONS.length);
  });

  it("tells whether the token belongs to the Moodle mobile app service", async () => {
    expect((await resolveMoodleIdentity("t", { baseUrl: BASE, fetchImpl: fakeFetch(standard) })).mobileService).toBe(true);
    const other: Handler = (fn, p) => (fn === "core_webservice_get_site_info" ? siteInfo({ functions: [{ name: "core_webservice_get_site_info" }] }) : standard(fn, p));
    expect((await resolveMoodleIdentity("t", { baseUrl: BASE, fetchImpl: fakeFetch(other) })).mobileService).toBe(false);
  });

  it("maps an invalid token", async () => {
    const f = fakeFetch(() => ({ exception: "moodle_exception", errorcode: "invalidtoken" }));
    await expect(resolveMoodleIdentity("x", { baseUrl: BASE, fetchImpl: f })).rejects.toMatchObject({ code: "invalid_token" });
  });

  it("refuses a token from another Moodle site", async () => {
    const f = fakeFetch((fn) => (fn === "core_webservice_get_site_info" ? siteInfo({ siteurl: "https://other.example.test" }) : []));
    await expect(resolveMoodleIdentity("x", { baseUrl: BASE, fetchImpl: f })).rejects.toMatchObject({ code: "site_mismatch" });
  });

  it("requires a profile email", async () => {
    const f = fakeFetch((fn) => (fn === "core_webservice_get_site_info" ? siteInfo() : [{ id: 4242 }]));
    await expect(resolveMoodleIdentity("x", { baseUrl: BASE, fetchImpl: f })).rejects.toMatchObject({ code: "no_email" });
  });

  it("rejects malformed site info and unreachable Moodle", async () => {
    await expect(resolveMoodleIdentity("x", { baseUrl: BASE, fetchImpl: fakeFetch(() => ({ userid: "nope" })) })).rejects.toBeInstanceOf(MoodleIdentityError);
    const down = (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch;
    await expect(resolveMoodleIdentity("x", { baseUrl: BASE, fetchImpl: down })).rejects.toMatchObject({ code: "unreachable" });
  });
});
