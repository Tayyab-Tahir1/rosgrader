import { ResponseCookies } from "next/dist/compiled/@edge-runtime/cookies";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/lib/db/db";
import { sessions } from "@/lib/db/schema";
import { insertUser, memoryDb, testEnv } from "@/test/helpers";
import { createSession } from "./session";

const jar = vi.hoisted(() => ({ headers: new Headers() }));
let db: Db;

vi.mock("next/headers", () => ({ cookies: async () => new ResponseCookies(jar.headers), headers: async () => new Headers() }));
vi.mock("@/lib/db/db", async (importOriginal) => ({ ...(await importOriginal<object>()), getDb: () => db }));

describe("endSession (logout)", () => {
  beforeEach(() => {
    testEnv();
    db = memoryDb();
    jar.headers = new Headers();
  });
  afterEach(() => vi.unstubAllEnvs());

  it("destroys the session and expires the __Host- cookie with Secure and Path=/, so production browsers really clear it", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const { endSession } = await import("./server");
    const user = insertUser(db, "grader");
    const { token } = createSession(db, user.id);
    new ResponseCookies(jar.headers).set("__Host-rg_session", token, { secure: true, path: "/" });
    await endSession();
    expect(db.select().from(sessions).all()).toHaveLength(0);
    const header = jar.headers.get("set-cookie") ?? "";
    expect(header).toMatch(/^__Host-rg_session=;/);
    expect(header).toMatch(/; Secure/);
    expect(header).toMatch(/; Path=\//);
    expect(header).toMatch(/Expires=Thu, 01 Jan 1970/);
  });
});
