import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/lib/db/db";
import { aiKeys } from "@/lib/db/schema";
import { insertUser, memoryDb, testEnv } from "@/test/helpers";

let db: Db;
let me: { id: number };
vi.mock("@/lib/db/db", async (original) => ({ ...(await original<object>()), getDb: () => db }));
vi.mock("@/lib/auth/server", () => ({ requireUser: async () => me }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));

const GEMINI = "AIzaSyFAKE-unit-0000000000000000000000";
const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

beforeEach(() => {
  testEnv();
  db = memoryDb();
  // no network: the provider is a stub
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => (String(url).endsWith("/models") ? ok({ data: [{ id: "gemini-2.5-flash" }] }) : ok({ choices: [{ message: { content: "OK" } }] }))),
  );
});

describe("quickSetupAiKeyAction", () => {
  it("saves the key for the signed-in user only, whatever user id the form carries, and never returns it", async () => {
    const { quickSetupAiKeyAction } = await import("./actions");
    me = insertUser(db, "grader");
    const other = insertUser(db, "grader");
    const form = new FormData();
    form.set("apiKey", GEMINI);
    form.set("userId", String(other.id));
    form.set("user_id", String(other.id));
    const r = await quickSetupAiKeyAction({}, form);
    expect(r).toMatchObject({ ok: true, label: "Google Gemini", seq: 1 });
    expect(JSON.stringify(r)).not.toContain(GEMINI);
    expect(db.select().from(aiKeys).all().map((k) => k.userId)).toEqual([me.id]);
  });
});
