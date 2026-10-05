import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/lib/db/db";
import { insertUser, memoryDb, testEnv } from "@/test/helpers";
import { BodyTooLargeError, readJsonLimited } from "./body";
import { startUniIdAttempt } from "./start";

function provider(result: Awaited<ReturnType<Parameters<typeof startUniIdAttempt>[1]["start"]>> = { ok: true, attemptId: "att1" }) {
  return { start: vi.fn(async () => result), cancel: vi.fn(async () => undefined) };
}

describe("startUniIdAttempt", () => {
  let db: Db;
  beforeEach(() => {
    testEnv();
    db = memoryDb();
    insertUser(db, "admin", { email: "admin@example.test" });
  });

  it("never contacts the relay for an email that could not be admitted (no oracle, no budget spent)", async () => {
    const p = provider();
    const outcome = await startUniIdAttempt(db, p, { email: "someone@taltech.example", password: "pw" });
    expect(outcome).toEqual({ kind: "refused" });
    expect(p.start).not.toHaveBeenCalled();
  });

  it("starts a pre-checked attempt and keeps the typed email for the final comparison", async () => {
    const p = provider();
    const outcome = await startUniIdAttempt(db, p, { email: " Admin@Example.test ", password: "pw", next: "/queue" });
    expect(outcome).toEqual({ kind: "started", pending: { attemptId: "att1", email: "admin@example.test", next: "/queue" } });
    expect(p.start).toHaveBeenCalledWith("admin@example.test", "pw");
  });

  it("cancels the attempt this browser already had before starting another", async () => {
    const p = provider();
    await startUniIdAttempt(db, p, { email: "admin@example.test", password: "pw" }, { attemptId: "old", email: "admin@example.test" });
    expect(p.cancel).toHaveBeenCalledWith("old");
    expect(p.cancel.mock.invocationCallOrder[0]).toBeLessThan(p.start.mock.invocationCallOrder[0]);
  });

  it("connecting Moodle (signed-in admin): only the admin's own login reaches the relay; the attempt remembers who and why", async () => {
    const p = provider();
    const connect = { userId: 7, logins: ["admin.one@example.test", "uni.id@example.test"] };
    expect(await startUniIdAttempt(db, p, { email: "someone.else@example.test", password: "pw", connect })).toEqual({ kind: "refused" });
    expect(p.start).not.toHaveBeenCalled();
    const outcome = await startUniIdAttempt(db, p, { email: "Uni.Id@example.test", password: "pw", connect });
    expect(outcome).toEqual({ kind: "started", pending: { attemptId: "att1", email: "uni.id@example.test", purpose: "connect", userId: 7 } });
  });

  it("S33: an admin with no Moodle account bound yet may start a connect attempt with any email", async () => {
    const p = provider();
    const connect = { userId: 7, logins: ["admin@gmail.example.test"], unbound: true };
    const outcome = await startUniIdAttempt(db, p, { email: "first.last@taltech.example", password: "pw", connect });
    expect(outcome).toEqual({ kind: "started", pending: { attemptId: "att1", email: "first.last@taltech.example", purpose: "connect", userId: 7 } });
  });

  it("passes the remembered method type on to the relay (S16)", async () => {
    const p = provider();
    await startUniIdAttempt(db, p, { email: "admin@example.test", password: "pw", preferredMethod: "call" });
    expect(p.start).toHaveBeenCalledWith("admin@example.test", "pw", "call");
  });

  it("maps relay refusals", async () => {
    const outcome = await startUniIdAttempt(db, provider({ ok: false, error: "busy", retryAfterSec: 10 }), { email: "admin@example.test", password: "pw" });
    expect(outcome).toEqual({ kind: "failed", code: "busy", status: 429, retryAfterSec: 10 });
  });
});

describe("readJsonLimited", () => {
  const req = (body: string, headers: Record<string, string> = {}) =>
    new Request("http://x/login/relay", { method: "POST", body, headers: { "content-type": "application/json", ...headers } });

  it("parses small JSON bodies", async () => {
    expect(await readJsonLimited(req('{"a":1}'), 8192)).toEqual({ a: 1 });
    expect(await readJsonLimited(req("not json"), 8192)).toBeNull();
  });

  it("rejects a declared content-length over the limit without reading the body", async () => {
    const r = req("{}", { "content-length": "9000" });
    await expect(readJsonLimited(r, 8192)).rejects.toBeInstanceOf(BodyTooLargeError);
    expect(r.bodyUsed).toBe(false);
  });

  it("rejects a body that grows past the limit while reading", async () => {
    await expect(readJsonLimited(req(`{"p":"${"x".repeat(9000)}"}`), 8192)).rejects.toBeInstanceOf(BodyTooLargeError);
  });
});
