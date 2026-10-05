import { beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/lib/db/db";
import { passwordTokens, userTotp } from "@/lib/db/schema";
import { insertUser, memoryDb, testEnv } from "@/test/helpers";
import { pruneAuthSecrets } from "./housekeeping";

const NOW = new Date("2026-10-20T04:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
const ago = (days: number) => new Date(NOW.getTime() - days * DAY);

let db: Db;
beforeEach(() => {
  testEnv();
  db = memoryDb();
});

describe("pruneAuthSecrets", () => {
  it("deletes links used or expired more than 7 days ago and keeps the rest", () => {
    const u = insertUser(db, "grader");
    const token = (hash: string, expiresAt: Date, usedAt: Date | null) => db.insert(passwordTokens).values({ userId: u.id, tokenHash: hash, purpose: "setup", createdAt: ago(30), expiresAt, usedAt }).run();
    token("old-used", ago(-1), ago(8));
    token("old-expired", ago(8), null);
    token("recent-used", ago(-1), ago(6));
    token("recent-expired", ago(6), null);
    token("live", ago(-1), null);
    expect(pruneAuthSecrets(db, NOW).tokens).toBe(2);
    expect(db.select().from(passwordTokens).all().map((t) => t.tokenHash).sort()).toEqual(["live", "recent-expired", "recent-used"]);
  });

  it("clears unconfirmed two-step secrets older than a day, never an active one", () => {
    const a = insertUser(db, "grader");
    const b = insertUser(db, "grader");
    db.insert(userTotp).values({ userId: a.id, encSecret: "active", enabledAt: ago(10), pendingEncSecret: "stale", pendingAt: ago(2) }).run();
    db.insert(userTotp).values({ userId: b.id, pendingEncSecret: "fresh", pendingAt: ago(0.5) }).run();
    expect(pruneAuthSecrets(db, NOW).pending).toBe(1);
    const rows = db.select().from(userTotp).all();
    expect(rows.map((r) => [r.encSecret, r.pendingEncSecret])).toEqual([["active", null], [null, "fresh"]]);
  });
});
