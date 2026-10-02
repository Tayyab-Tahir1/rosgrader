import { beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/lib/db/db";
import { BOOTSTRAP_EMAIL, insertUser, memoryDb, testEnv } from "@/test/helpers";
import { createInvite, revokeInvite } from "../invites";
import { mayStartUniId } from "./precheck";

/** Item 2 (fix round 1): the relay is only contacted for people who could be admitted. */
describe("mayStartUniId", () => {
  let db: Db;
  beforeEach(() => {
    testEnv();
    db = memoryDb();
  });

  const inviteToken = (link: string) => link.split("/invite/")[1];

  it("admits the bootstrap email only while no admin exists", () => {
    expect(mayStartUniId(db, ` ${BOOTSTRAP_EMAIL.toUpperCase()} `)).toBe(true);
    insertUser(db, "admin");
    expect(mayStartUniId(db, BOOTSTRAP_EMAIL)).toBe(false);
  });

  it("admits active users (case-insensitive), not deactivated ones, not strangers", () => {
    insertUser(db, "grader", { email: "Grader.One@Example.test" });
    insertUser(db, "grader", { email: "gone@example.test", active: false });
    expect(mayStartUniId(db, "grader.one@example.test")).toBe(true);
    expect(mayStartUniId(db, "gone@example.test")).toBe(false);
    expect(mayStartUniId(db, "stranger@example.test")).toBe(false);
  });

  it("admits a stranger carrying a valid invite; honours the invite's bound email", () => {
    const admin = insertUser(db, "admin");
    const actor = { id: admin.id, role: "admin" as const };
    const open = inviteToken(createInvite(db, actor, { role: "grader" }).link);
    const bound = inviteToken(createInvite(db, actor, { role: "grader", boundEmail: "bound@example.test" }).link);
    expect(mayStartUniId(db, "stranger@example.test", open)).toBe(true);
    expect(mayStartUniId(db, "stranger@example.test", bound)).toBe(false);
    expect(mayStartUniId(db, "BOUND@example.test", bound)).toBe(true);
    expect(mayStartUniId(db, "stranger@example.test", "x".repeat(43))).toBe(false);
  });

  it("refuses revoked, expired invites and invites whose creator is no longer an admin", () => {
    const admin = insertUser(db, "admin");
    const actor = { id: admin.id, role: "admin" as const };
    const { invite, link } = createInvite(db, actor, { role: "grader", expiresInDays: 1 });
    expect(mayStartUniId(db, "s@example.test", inviteToken(link), new Date(Date.now() + 2 * 86_400_000))).toBe(false);
    revokeInvite(db, actor, invite.id);
    expect(mayStartUniId(db, "s@example.test", inviteToken(link))).toBe(false);
  });

  it("admits an active user by stored email or by stored Moodle username (the Microsoft login)", () => {
    insertUser(db, "grader", { email: "profile.mail@example.test", username: "Uni.Id@Example.test" });
    expect(mayStartUniId(db, "profile.mail@example.test")).toBe(true);
    expect(mayStartUniId(db, " uni.id@example.test ")).toBe(true);
    expect(mayStartUniId(db, "other@example.test")).toBe(false);
  });

  it("does not admit a deactivated user through their username", () => {
    insertUser(db, "grader", { email: "gone@example.test", username: "gone@login.test", active: false });
    expect(mayStartUniId(db, "gone@login.test")).toBe(false);
  });
});
