import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/lib/db/db";
import { getAppearance } from "@/lib/db/appearance";
import { insertUser, memoryDb, testEnv } from "@/test/helpers";

let db: Db;
let me: { id: number };
vi.mock("@/lib/db/db", async (original) => ({ ...(await original<object>()), getDb: () => db }));
vi.mock("@/lib/auth/server", () => ({ requireUser: async () => me }));

beforeEach(() => {
  testEnv();
  db = memoryDb();
});

describe("saveAppearanceAction", () => {
  it("changes only the signed-in user's row, whatever user id the client sends", async () => {
    const { saveAppearanceAction } = await import("./actions");
    me = insertUser(db, "grader");
    const other = insertUser(db, "grader");
    const r = await saveAppearanceAction({ textSize: "l", codeZoom: 140, userId: other.id, id: other.id } as never);
    expect(r).toEqual({ ok: true, appearance: { textSize: "l", codeZoom: 140 } });
    expect(getAppearance(db, me.id)).toEqual({ textSize: "l", codeZoom: 140 });
    expect(getAppearance(db, other.id)).toEqual({ textSize: "m", codeZoom: 100 });
  });

  it("refuses invalid values with a message", async () => {
    const { saveAppearanceAction } = await import("./actions");
    me = insertUser(db, "grader");
    expect(await saveAppearanceAction({ textSize: "xl" })).toMatchObject({ ok: false });
    expect(await saveAppearanceAction({ codeZoom: "125" })).toMatchObject({ ok: false });
  });
});
