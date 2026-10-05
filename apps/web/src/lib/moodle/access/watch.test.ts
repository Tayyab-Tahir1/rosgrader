import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encrypt } from "@/lib/crypto";
import type { Db } from "@/lib/db/db";
import { mailOutbox, moodleConnections, notifications, users } from "@/lib/db/schema";
import { insertUser, memoryDb, testEnv } from "@/test/helpers";
import { MoodleAuthError, MoodleTransportError } from "../errors";
import { markAccessExpired } from "./connections";
import { checkMoodleConnections, connectionHealth, ensureMoodleWatchScheduler, stopMoodleWatchScheduler } from "./watch";

const NOW = new Date("2026-10-05T10:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
let db: Db;

beforeEach(() => {
  testEnv();
  db = memoryDb();
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => {
  stopMoodleWatchScheduler();
  vi.restoreAllMocks();
});

let moodleId = 8000;
function connectedAdmin(name: string, connectedAt = NOW, token = `tok-${name}`) {
  const user = insertUser(db, "admin", { fullName: name });
  moodleId += 1;
  db.insert(moodleConnections).values({ userId: user.id, encToken: encrypt(token), moodleUserId: moodleId, username: name, connectedAt, lastOkAt: connectedAt }).run();
  return user;
}

/** Moodle answers per token: "ok", "auth" (token refused) or "down" (network). */
function client(answers: Record<string, "ok" | "auth" | "down">) {
  return {
    getSiteInfo: vi.fn(async (token: string) => {
      const answer = answers[token] ?? "ok";
      if (answer === "auth") throw new MoodleAuthError("invalidtoken", "Invalid token");
      if (answer === "down") throw new MoodleTransportError("connect ECONNREFUSED");
      return { sitename: "Moodle", username: "x", userid: 1, functions: [] } as never;
    }),
  };
}

const mails = () => db.select().from(mailOutbox).all().map((m) => [m.toAddress, m.template]);
const rows = (userId: number) => db.select().from(notifications).where(eq(notifications.userId, userId)).all();
const statusOf = (userId: number) => db.select().from(moodleConnections).where(eq(moodleConnections.userId, userId)).get()!.status;

describe("checkMoodleConnections", () => {
  it("marks a refused token expired and alerts its owner once; a working one stays ok", async () => {
    const a = connectedAdmin("Admin A");
    const b = connectedAdmin("Admin B");
    expect(await checkMoodleConnections(db, { client: client({ "tok-Admin A": "auth" }) }, NOW)).toEqual({ checked: 2, expired: 1, ok: 1 });
    expect(statusOf(a.id)).toBe("expired");
    expect(statusOf(b.id)).toBe("ok");
    expect(rows(a.id).map((r) => r.kind)).toEqual(["moodle_access"]);
    expect(mails()).toEqual([[a.email, "moodle_access"]]);
    // the next pass does not check or alert it again
    expect(await checkMoodleConnections(db, { client: client({}) }, new Date(NOW.getTime() + 6 * 3600_000))).toEqual({ checked: 1, expired: 0, ok: 1 });
    expect(mails()).toHaveLength(1);
  });

  it("a network error never expires a connection", async () => {
    const a = connectedAdmin("Admin A");
    expect(await checkMoodleConnections(db, { client: client({ "tok-Admin A": "down" }) }, NOW)).toEqual({ checked: 1, expired: 0, ok: 0 });
    expect(statusOf(a.id)).toBe("ok");
    expect(mails()).toEqual([]);
  });

  it("tells every active admin when no working connection is left, then at most once a day", async () => {
    const a = connectedAdmin("Admin A");
    const b = connectedAdmin("Admin B");
    const plain = insertUser(db, "admin");
    insertUser(db, "admin", { active: false });
    const grader = insertUser(db, "grader");
    await checkMoodleConnections(db, { client: client({ "tok-Admin A": "auth" }) }, NOW);
    expect(mails().filter(([, t]) => t === "moodle_access")).toHaveLength(1);
    await checkMoodleConnections(db, { client: client({ "tok-Admin B": "auth" }) }, NOW);
    const stopped = (to: string) => mails().filter(([addr]) => addr === to);
    expect(stopped(plain.email)).toHaveLength(1);
    expect(stopped(a.email)).toHaveLength(2);
    expect(stopped(b.email)).toHaveLength(2);
    expect(stopped(grader.email)).toHaveLength(0);
    await checkMoodleConnections(db, { client: client({}) }, new Date(NOW.getTime() + 6 * 3600_000));
    expect(stopped(plain.email)).toHaveLength(1);
    await checkMoodleConnections(db, { client: client({}) }, new Date(NOW.getTime() + DAY));
    expect(stopped(plain.email)).toHaveLength(2);
  });

  it("asks the owner to renew 14 days before the estimated expiry (84 days), once per token", async () => {
    const seen = new Date(NOW.getTime() - 69 * DAY);
    const a = connectedAdmin("Admin A", seen);
    db.update(moodleConnections).set({ tokenSeenAt: seen }).run();
    await checkMoodleConnections(db, { client: client({}) }, NOW);
    expect(mails()).toEqual([]);
    const due = new Date(seen.getTime() + 70 * DAY);
    await checkMoodleConnections(db, { client: client({}) }, due);
    await checkMoodleConnections(db, { client: client({}) }, new Date(due.getTime() + DAY));
    expect(mails()).toEqual([[a.email, "moodle_access"]]);
    // a reconnect that brings back the same token keeps tokenSeenAt: no second reminder
    db.update(moodleConnections).set({ connectedAt: due }).run();
    await checkMoodleConnections(db, { client: client({}) }, new Date(due.getTime() + 2 * DAY));
    expect(mails()).toHaveLength(1);
    // a new token starts a new life, with its own reminder
    db.update(moodleConnections).set({ tokenSeenAt: due }).run();
    await checkMoodleConnections(db, { client: client({}) }, new Date(due.getTime() + 69 * DAY));
    expect(mails()).toHaveLength(1);
    await checkMoodleConnections(db, { client: client({}) }, new Date(due.getTime() + 70 * DAY));
    expect(mails()).toHaveLength(2);
  });

  it("uses the expiry the admin entered instead of the estimate, and ROSGRADER_MOODLE_TOKEN_DAYS for the estimate", async () => {
    const a = connectedAdmin("Admin A", NOW);
    db.update(moodleConnections).set({ tokenSeenAt: NOW, tokenValidUntil: new Date(NOW.getTime() + 20 * DAY) }).run();
    await checkMoodleConnections(db, { client: client({}) }, new Date(NOW.getTime() + 5 * DAY));
    expect(mails()).toEqual([]);
    await checkMoodleConnections(db, { client: client({}) }, new Date(NOW.getTime() + 6 * DAY));
    expect(mails()).toEqual([[a.email, "moodle_access"]]);
    const b = connectedAdmin("Admin B", NOW);
    await checkMoodleConnections(db, { client: client({}) }, new Date(NOW.getTime() + 16 * DAY), { ROSGRADER_MOODLE_TOKEN_DAYS: "30" });
    expect(mails().filter(([to]) => to === b.email)).toHaveLength(1);
  });
});

describe("markAccessExpired", () => {
  it("returns whether the status changed and alerts only on that transition", () => {
    const a = connectedAdmin("Admin A");
    connectedAdmin("Admin B");
    expect(markAccessExpired(db, a.id, NOW)).toBe(true);
    expect(markAccessExpired(db, a.id, NOW)).toBe(false);
    expect(mails()).toEqual([[a.email, "moodle_access"]]);
  });
});

describe("connectionHealth", () => {
  it("lists active admins' connections with a reconnect-by date and whether sync works", () => {
    const a = connectedAdmin("Admin A", NOW);
    const gone = connectedAdmin("Gone Admin");
    db.update(users).set({ active: false }).where(eq(users.id, gone.id)).run();
    expect(connectionHealth(db, NOW)).toEqual({
      connections: [
        { userId: a.id, name: "Admin A", status: "ok", connectedAt: NOW, lastOkAt: NOW, tokenSeenAt: NOW, validUntil: null, expiresBy: new Date(NOW.getTime() + 84 * DAY), estimated: true, reconnectBy: new Date(NOW.getTime() + 70 * DAY) },
      ],
      serviceOk: true,
    });
    const until = new Date(NOW.getTime() + 30 * DAY);
    db.update(moodleConnections).set({ tokenValidUntil: until }).where(eq(moodleConnections.userId, a.id)).run();
    expect(connectionHealth(db, NOW).connections[0]).toMatchObject({ validUntil: until, expiresBy: until, estimated: false, reconnectBy: new Date(until.getTime() - 14 * DAY) });
    markAccessExpired(db, a.id, NOW);
    expect(connectionHealth(db, NOW).serviceOk).toBe(false);
  });
});

describe("ensureMoodleWatchScheduler", () => {
  it("is off with ROSGRADER_MOODLE_WATCH_SCHEDULE=0, else starts once", () => {
    expect(ensureMoodleWatchScheduler({ ROSGRADER_MOODLE_WATCH_SCHEDULE: "0" })).toBe(false);
    expect(ensureMoodleWatchScheduler({})).toBe(true);
    expect(ensureMoodleWatchScheduler({})).toBe(false);
  });
});
