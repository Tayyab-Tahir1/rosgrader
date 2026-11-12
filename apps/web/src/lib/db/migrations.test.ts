import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterEach, describe, expect, it } from "vitest";

const MIGRATIONS = path.join(process.cwd(), "drizzle");
const journal = JSON.parse(readFileSync(path.join(MIGRATIONS, "meta", "_journal.json"), "utf8")) as { entries: { idx: number; tag: string }[] };
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A copy of the migrations folder whose journal stops after `lastIdx`. */
function folderUpTo(lastIdx: number): string {
  const dir = mkdtempSync(path.join(tmpdir(), "rg-mig-"));
  dirs.push(dir);
  cpSync(MIGRATIONS, dir, { recursive: true });
  writeFileSync(path.join(dir, "meta", "_journal.json"), JSON.stringify({ ...journal, entries: journal.entries.filter((e) => e.idx <= lastIdx) }));
  return dir;
}

describe("migrations", () => {
  it("journal is in order from 0000, one SQL file and snapshot per entry", () => {
    expect(journal.entries.slice(0, 8).map((e) => e.tag)).toEqual([
      "0000_init",
      "0001_grader_code_unique",
      "0002_moodle_user_unique",
      "0003_multi_course",
      "0004_task_removed_stale",
      "0005_admin_governance",
      "0006_rubrics_media",
      "0007_s4_grading",
    ]);
    journal.entries.forEach((e, i) => expect(e.idx).toBe(i));
    expect(journal.entries.slice(8).map((e) => e.tag)).toEqual(["0008_s5_mail_outbox", "0009_s5_reminder_optout", "0010_s5_safe_mode", "0011_s5_publish_log", "0012_s5_ai", "0013_s5_fix_test_flags", "0014_s9_follow_ups", "0015_s9_review", "0016_s9_fix_round_1", "0017_s14_ms_auth", "0018_s19_codes_history", "0019_s20_notifications", "0020_s21_appearance", "0021_s13_retention", "0022_s22_audit_target_index", "0023_s26_responses_history", "0024_s26b_grader_email_links", "0025_s26b_vouched_emails", "0026_s33_password_signin", "0027_s37_auto_distribute", "0028_s38_even_out", "0029_s40_ai_runs", "0030_s41_reference", "0031_s42_reference_token", "0032_s45_meetings", "0033_s46_publish_meeting", "0034_s51_older_sheet", "0035_s52_max_grade_text"]);
    for (const e of journal.entries) {
      expect(() => readFileSync(path.join(MIGRATIONS, `${e.tag}.sql`))).not.toThrow();
      expect(() => readFileSync(path.join(MIGRATIONS, "meta", `${e.tag.slice(0, 4)}_snapshot.json`))).not.toThrow();
    }
  });

  it("journal entries are idx 0..n, each tag carries its idx, and `when` strictly increases (the migrator skips older ones)", () => {
    const entries = journal.entries as { idx: number; tag: string; when: number }[];
    entries.forEach((e, i) => {
      expect(e.idx).toBe(i);
      expect(e.tag.slice(0, 4)).toBe(String(i).padStart(4, "0"));
      if (i > 0) expect(e.when).toBeGreaterThan(entries[i - 1].when);
    });
  });

  it("a fresh database migrates every entry and gets the governance tables and columns", () => {
    const sqlite = new Database(":memory:");
    migrate(drizzle(sqlite), { migrationsFolder: MIGRATIONS });
    expect((sqlite.prepare("select count(*) n from __drizzle_migrations").get() as { n: number }).n).toBe(journal.entries.length);
    const tables = (sqlite.prepare("select name from sqlite_master where type = 'table'").all() as { name: string }[]).map((r) => r.name);
    expect(tables).toEqual(expect.arrayContaining(["admin_removal_proposals", "admin_removal_votes", "app_settings", "courses"]));
    const columns = (sqlite.prepare("pragma table_info(users)").all() as { name: string }[]).map((c) => c.name);
    expect(columns).toEqual(expect.arrayContaining(["admin_since", "moodle_capabilities"]));
  });

  it("0005 on an existing 0004 database backfills admin_since from created_at for admins only", () => {
    const sqlite = new Database(":memory:");
    migrate(drizzle(sqlite), { migrationsFolder: folderUpTo(4) });
    const insert = sqlite.prepare("insert into users (role, active, username, email, full_name, created_at) values (?, 1, ?, ?, ?, ?)");
    insert.run("admin", "a", "a@example.test", "A", 1_700_000_000_000);
    insert.run("grader", "g", "g@example.test", "G", 1_700_000_500_000);
    migrate(drizzle(sqlite), { migrationsFolder: MIGRATIONS });
    const rows = sqlite.prepare("select role, admin_since from users order by id").all();
    expect(rows).toEqual([
      { role: "admin", admin_since: 1_700_000_000_000 },
      { role: "grader", admin_since: null },
    ]);
  });

  it("0025 on an existing 0024 database vouches only Microsoft accounts and those whose used invite was bound to their email", () => {
    const sqlite = new Database(":memory:");
    migrate(drizzle(sqlite), { migrationsFolder: folderUpTo(24) });
    const insert = sqlite.prepare("insert into users (role, active, username, email, full_name, created_at, ms_oid) values (?, 1, ?, ?, ?, ?, ?)");
    const id = (username: string, role: string, email: string, msOid: string | null = null) => Number(insert.run(role, username, email, username, 1_700_000_000_000, msOid).lastInsertRowid);
    const admin = id("moodle-admin", "admin", "admin@example.test");
    id("ms", "grader", "ms@example.test", "00000001-aaaa-4bbb-8ccc-dddddddddddd");
    const bound = id("bound", "grader", "Bound@example.test");
    const elsewhere = id("elsewhere", "grader", "profile@example.test");
    const unbound = id("unbound", "grader", "unbound@example.test");
    const invite = sqlite.prepare("insert into invites (token_hash, role, bound_email, created_by, created_at, expires_at, used_by, used_at) values (?, 'grader', ?, ?, 1, 2, ?, 1)");
    invite.run("h1", " bound@example.test", admin, bound);
    invite.run("h2", "uni.id@example.test", admin, elsewhere);
    invite.run("h3", null, admin, unbound);
    migrate(drizzle(sqlite), { migrationsFolder: MIGRATIONS });
    expect(sqlite.prepare("select username, email_vouched v from users order by id").all()).toEqual([
      { username: "moodle-admin", v: 0 },
      { username: "ms", v: 1 },
      { username: "bound", v: 1 },
      { username: "elsewhere", v: 0 },
      { username: "unbound", v: 0 },
    ]);
    id("n", "grader", "n@example.test");
    expect(sqlite.prepare("select email_vouched from users where username = 'n'").get()).toEqual({ email_vouched: 0 });
    expect(sqlite.prepare("select count(*) n from grader_link_suggestions").get()).toEqual({ n: 0 });
  });

  it("a fresh database gets the rubric and media tables from 0006", () => {
    const sqlite = new Database(":memory:");
    migrate(drizzle(sqlite), { migrationsFolder: MIGRATIONS });
    const tables = (sqlite.prepare("select name from sqlite_master where type = 'table'").all() as { name: string }[]).map((r) => r.name);
    expect(tables).toEqual(expect.arrayContaining(["media", "rubrics", "rubric_versions", "task_rubric"]));
    const columns = (sqlite.prepare("pragma table_info(grades)").all() as { name: string }[]).map((c) => c.name);
    expect(columns).toContain("rubric_version_id");
  });

  it("0006 applies on top of an existing 0005 database and keeps its data", () => {
    const sqlite = new Database(":memory:");
    migrate(drizzle(sqlite), { migrationsFolder: folderUpTo(5) });
    expect((sqlite.prepare("select count(*) n from __drizzle_migrations").get() as { n: number }).n).toBe(6);
    sqlite.prepare("insert into users (role, active, username, email, full_name, created_at) values ('admin', 1, 'a', 'a@example.test', 'A', 1)").run();
    sqlite.prepare("insert into courses (moodle_course_id, name, created_at) values (37892, 'IAS0220 (synthetic)', 1)").run();
    sqlite.prepare("insert into tasks (course_id, slug, title, created_at) values (1, 'task-2', 'Task 2', 1)").run();
    sqlite.prepare("insert into students (full_name, created_at) values ('Synthetic Student', 1)").run();
    sqlite.prepare("insert into grades (task_id, student_id, grader_id, answers, created_at, updated_at) values (1, 1, 1, '{}', 1, 1)").run();
    migrate(drizzle(sqlite), { migrationsFolder: folderUpTo(6) });
    expect((sqlite.prepare("select count(*) n from __drizzle_migrations").get() as { n: number }).n).toBe(7);
    expect(sqlite.prepare("select task_id, rubric_version_id from grades").all()).toEqual([{ task_id: 1, rubric_version_id: null }]);
    expect(sqlite.prepare("select count(*) n from rubric_versions").get()).toEqual({ n: 0 });
  });

  it("0007 on an existing 0006 database adds the S4 tables and keeps allocations and grades", () => {
    const sqlite = new Database(":memory:");
    migrate(drizzle(sqlite), { migrationsFolder: folderUpTo(6) });
    sqlite.prepare("insert into users (role, active, username, email, full_name, created_at) values ('grader', 1, 'g', 'g@example.test', 'G', 1)").run();
    sqlite.prepare("insert into courses (moodle_course_id, name, status, created_at) values (1, 'C', 'active', 1)").run();
    sqlite.prepare("insert into tasks (course_id, slug, title, sort_order, created_at) values (1, 'task-1', 'Task 1', 0, 1)").run();
    sqlite.prepare("insert into students (full_name, created_at) values ('S', 1)").run();
    sqlite.prepare("insert into allocations (task_id, student_id, grader_id, assigned_at) values (1, 1, 1, 1)").run();
    sqlite.prepare("insert into grades (task_id, student_id, grader_id, answers, created_at, updated_at) values (1, 1, 1, '{}', 1, 1)").run();
    migrate(drizzle(sqlite), { migrationsFolder: folderUpTo(7) });
    expect((sqlite.prepare("select count(*) n from __drizzle_migrations").get() as { n: number }).n).toBe(8);
    const tables = (sqlite.prepare("select name from sqlite_master where type = 'table'").all() as { name: string }[]).map((r) => r.name);
    expect(tables).toEqual(
      expect.arrayContaining(["allocation_drops", "distribution_runs", "grade_adjustments", "score_overrides", "task_settings", "grade_drafts", "rubrics"]),
    );
    expect(sqlite.prepare("select opened_at from allocations").get()).toEqual({ opened_at: null });
    expect(sqlite.prepare("select sheet_status, sheet_attempts, auto_answers, rubric_version_id from grades").get()).toEqual({
      sheet_status: "none",
      sheet_attempts: 0,
      auto_answers: null,
      rubric_version_id: null,
    });
  });

  it("0008 adds the mail outbox on top of an existing 0007 database and keeps its data", () => {
    const sqlite = new Database(":memory:");
    migrate(drizzle(sqlite), { migrationsFolder: folderUpTo(7) });
    sqlite.prepare("insert into users (role, active, username, email, full_name, created_at) values ('admin', 1, 'a', 'a@example.test', 'A', 1)").run();
    sqlite.prepare("insert into invites (token_hash, role, bound_email, created_by, created_at, expires_at) values ('h', 'grader', 'g@example.test', 1, 1, 2)").run();
    migrate(drizzle(sqlite), { migrationsFolder: folderUpTo(8) });
    const tables = (sqlite.prepare("select name from sqlite_master where type = 'table'").all() as { name: string }[]).map((r) => r.name);
    expect(tables).toContain("mail_outbox");
    expect(sqlite.prepare("select bound_email from invites").all()).toEqual([{ bound_email: "g@example.test" }]);
    sqlite.prepare("insert into mail_outbox (to_address, template, payload, created_at) values ('a@example.test', 'invite', 'x', 1)").run();
    expect(sqlite.prepare("select status, attempts from mail_outbox").get()).toEqual({ status: "queued", attempts: 0 });
  });

  describe("0016 (S9 fix round 1) on an existing 0015 database", () => {
    function at15() {
      const sqlite = new Database(":memory:");
      migrate(drizzle(sqlite), { migrationsFolder: folderUpTo(15) });
      sqlite.prepare("insert into users (role, active, username, email, full_name, created_at, admin_since) values ('admin', 1, 'a', 'a@example.test', 'A', 1000, 2000)").run();
      sqlite.prepare("insert into courses (moodle_course_id, name, status, created_at, reviewer_user_id) values (1, 'C', 'active', 1, 1)").run();
      sqlite.prepare("insert into tasks (course_id, slug, title, sort_order, created_at) values (1, 'task-1', 'Task 1', 0, 1)").run();
      sqlite.prepare("insert into students (full_name, created_at) values ('S1', 1)").run();
      sqlite.prepare("insert into students (full_name, created_at) values ('S2', 1)").run();
      return sqlite;
    }
    const grade = "insert into grades (task_id, student_id, grader_id, answers, is_test, is_current, published_at, created_at, updated_at) values (1, ?, 1, '{}', ?, ?, ?, ?, ?)";

    it("test grades saved before 0014 get the real grade they replaced, never the re-score history copy of it", () => {
      const sqlite = at15();
      const ins = sqlite.prepare(grade);
      ins.run(1, 0, 0, null, 100, 100); // id 1: real grade R (replaced by the test grade)
      ins.run(1, 0, 0, null, 100, 150); // id 2: its re-score history copy H, same created_at, newer id
      ins.run(1, 1, 1, null, 200, 200); // id 3: test grade, superseded_grade_id still NULL
      ins.run(2, 1, 1, null, 300, 300); // id 4: another student's first grade, a test grade — nothing to supersede
      migrate(drizzle(sqlite), { migrationsFolder: MIGRATIONS });
      expect(sqlite.prepare("select id, superseded_grade_id s from grades order by id").all()).toEqual([
        { id: 1, s: null },
        { id: 2, s: null },
        { id: 3, s: 1 },
        { id: 4, s: null },
      ]);
    });

    it("a chosen reviewer counts as chosen when they became admin; grades published before the gate are approved, the rest stay submitted", () => {
      const sqlite = at15();
      const ins = sqlite.prepare(grade);
      ins.run(1, 0, 1, 5000, 100, 100); // published
      ins.run(2, 0, 1, null, 100, 100); // not published
      migrate(drizzle(sqlite), { migrationsFolder: MIGRATIONS });
      expect(sqlite.prepare("select reviewer_chosen_at c from courses").get()).toEqual({ c: 2000 });
      expect(sqlite.prepare("select review_status s, reviewed_at r, approved_final f from grades order by id").all()).toEqual([
        { s: "approved", r: 5000, f: null },
        { s: "submitted", r: null, f: null },
      ]);
    });
  });

  describe("0017 (S14 Microsoft sign-in, Moodle connections)", () => {
    function at16() {
      const sqlite = new Database(":memory:");
      migrate(drizzle(sqlite), { migrationsFolder: folderUpTo(16) });
      const ins = sqlite.prepare(
        "insert into users (role, active, moodle_user_id, username, email, full_name, enc_moodle_token, moodle_capabilities, created_at, last_login_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      );
      const caps = JSON.stringify({ checkedAt: "2026-10-01T00:00:00.000Z", available: ["core_webservice_get_site_info"], missing: [] });
      ins.run("admin", 1, 7001, "admin.one", "admin.one@example.test", "Admin One", "enc-admin-one", caps, 1000, 5000);
      ins.run("grader", 1, 7002, "grader.one", "grader.one@example.test", "Grader One", "enc-grader-one", null, 1000, 6000);
      ins.run("admin", 0, 7003, "admin.gone", "admin.gone@example.test", "Admin Gone", "enc-admin-gone", null, 1000, 7000);
      ins.run("admin", 1, 7004, "admin.never", "admin.never@example.test", "Admin Never", null, null, 1000, null);
      return sqlite;
    }

    it("moves active admins' Moodle tokens into moodle_connections and keeps no token on users", () => {
      const sqlite = at16();
      migrate(drizzle(sqlite), { migrationsFolder: MIGRATIONS });
      expect(sqlite.prepare("select user_id, enc_token, moodle_user_id, username, connected_at, last_ok_at, status, capabilities from moodle_connections").all()).toEqual([
        {
          user_id: 1,
          enc_token: "enc-admin-one",
          moodle_user_id: 7001,
          username: "admin.one",
          connected_at: 5000,
          last_ok_at: 5000,
          status: "ok",
          capabilities: JSON.stringify({ checkedAt: "2026-10-01T00:00:00.000Z", available: ["core_webservice_get_site_info"], missing: [] }),
        },
      ]);
      expect(sqlite.prepare("select count(*) n from users where enc_moodle_token is not null").get()).toEqual({ n: 0 });
    });

    it("adds the Microsoft object id (unique) and the session's sign-in method", () => {
      const sqlite = at16();
      migrate(drizzle(sqlite), { migrationsFolder: MIGRATIONS });
      sqlite.prepare("update users set ms_oid = 'oid-1' where id = 1").run();
      expect(() => sqlite.prepare("update users set ms_oid = 'oid-1' where id = 2").run()).toThrow(/UNIQUE/);
      const columns = (sqlite.prepare("pragma table_info(sessions)").all() as { name: string }[]).map((c) => c.name);
      expect(columns).toContain("auth_method");
    });
  });
  describe("0018 (S19 codes, history, pending graders) on an existing 0017 database", () => {
    function at17() {
      const sqlite = new Database(":memory:");
      sqlite.pragma("foreign_keys = ON");
      migrate(drizzle(sqlite), { migrationsFolder: folderUpTo(17) });
      sqlite.prepare("insert into users (role, active, username, email, full_name, created_at) values ('admin', 1, 'a', 'a@example.test', 'A', 1000)").run();
      sqlite.prepare("insert into courses (moodle_course_id, name, status, created_at) values (1, 'C', 'active', 1)").run();
      sqlite.prepare("insert into tasks (course_id, slug, title, sort_order, created_at) values (1, 'task-1', 'Task 1', 0, 1)").run();
      sqlite.prepare("insert into students (full_name, created_at) values ('S1', 1)").run();
      sqlite.prepare("insert into grading_marks (task_id, student_id, done, comments, source, updated_at) values (1, 1, 1, 'ok', 'excel', 5)").run();
      sqlite.prepare("insert into invites (token_hash, role, created_by, created_at, expires_at) values ('h', 'grader', 1, 1, 2)").run();
      return sqlite;
    }

    it("is additive: existing marks and invites keep their data, the new columns start empty", () => {
      const sqlite = at17();
      migrate(drizzle(sqlite), { migrationsFolder: MIGRATIONS });
      expect(sqlite.prepare("select done, comments, hw_submitted, overview_done from grading_marks").get()).toEqual({ done: 1, comments: "ok", hw_submitted: null, overview_done: null });
      expect(sqlite.prepare("select token_hash, pending_grader_id from invites").get()).toEqual({ token_hash: "h", pending_grader_id: null });
    });

    it("keeps one pending grader per name per course, one pending row per task and student, one external grade per source", () => {
      const sqlite = at17();
      migrate(drizzle(sqlite), { migrationsFolder: MIGRATIONS });
      const pg = sqlite.prepare("insert into pending_graders (course_id, excel_name, name_key, created_at) values (1, ?, ?, 1)");
      pg.run("Dimitris", "dimitris");
      expect(() => pg.run("DIMITRIS", "dimitris")).toThrow(/UNIQUE/);
      const pa = sqlite.prepare("insert into pending_allocations (task_id, student_id, pending_grader_id) values (1, 1, ?)");
      pa.run(1);
      expect(() => pa.run(1)).toThrow(/UNIQUE/);
      expect(() => sqlite.prepare("insert into invites (token_hash, role, created_by, created_at, expires_at, pending_grader_id) values ('h2', 'grader', 1, 1, 2, 99)").run()).toThrow(/FOREIGN KEY/);
      const eg = sqlite.prepare("insert into external_grades (task_id, student_id, source, grade, imported_at) values (1, 1, ?, 7.5, 1)");
      eg.run("moodle");
      eg.run("excel");
      expect(() => eg.run("moodle")).toThrow(/UNIQUE/);
    });
  });

  describe("0019 (S20 notifications) on an existing 0018 database", () => {
    function at18() {
      const sqlite = new Database(":memory:");
      sqlite.pragma("foreign_keys = ON");
      migrate(drizzle(sqlite), { migrationsFolder: folderUpTo(18) });
      const user = sqlite.prepare("insert into users (role, active, username, email, full_name, created_at, reminders_opt_out) values (?, 1, ?, ?, ?, ?, ?)");
      user.run("grader", "out", "out@example.test", "Opted Out", 1_700_000_000_000, 1);
      user.run("grader", "in", "in@example.test", "Opted In", 1_700_000_000_001, 0);
      sqlite.prepare("insert into courses (moodle_course_id, name, term, status, created_at) values (1, 'C', 'T', 'active', 1)").run();
      sqlite.prepare("insert into tasks (course_id, slug, title, created_at) values (1, 'task-1', 'Task 1', 1)").run();
      return sqlite;
    }

    it("moves reminders_opt_out into a grade_due email preference and keeps the column", () => {
      const sqlite = at18();
      migrate(drizzle(sqlite), { migrationsFolder: MIGRATIONS });
      expect(sqlite.prepare("select u.email, p.kind, p.email_enabled from notification_prefs p join users u on u.id = p.user_id").all()).toEqual([
        { email: "out@example.test", kind: "grade_due", email_enabled: 0 },
      ]);
      expect((sqlite.prepare("select count(*) n from users where reminders_opt_out = 1").get() as { n: number }).n).toBe(1);
    });

    it("adds tasks.grade_by_at (empty) and the notifications table with one row per user and dedupe key", () => {
      const sqlite = at18();
      migrate(drizzle(sqlite), { migrationsFolder: MIGRATIONS });
      expect(sqlite.prepare("select slug, grade_by_at from tasks").get()).toEqual({ slug: "task-1", grade_by_at: null });
      const insert = sqlite.prepare("insert into notifications (user_id, kind, payload, dedupe_key, created_at) values (?, 'assigned', '{}', 'k', 1)");
      insert.run(1);
      insert.run(2);
      expect(() => insert.run(1)).toThrow(/UNIQUE/);
    });
  });

  it("0026 on an existing 0025 database adds the password, two-step and link tables, empty, and keeps users", () => {
    const sqlite = new Database(":memory:");
    sqlite.pragma("foreign_keys = ON");
    migrate(drizzle(sqlite), { migrationsFolder: folderUpTo(25) });
    sqlite.prepare("insert into users (role, active, username, email, full_name, created_at) values ('admin', 1, 'a', 'a@example.test', 'A', 1)").run();
    sqlite.prepare("insert into sessions (id, user_id, expires_at, created_at, auth_method) values ('s', 1, 2, 1, 'uniid')").run();
    sqlite.prepare("insert into moodle_connections (user_id, enc_token, moodle_user_id, username, connected_at) values (1, 'enc', 77, 'a', 1234)").run();
    sqlite.prepare("insert into invites (token_hash, role, bound_email, created_by, created_at, expires_at) values ('old', 'grader', 'x@example.test', 1, 1, 2)").run();
    migrate(drizzle(sqlite), { migrationsFolder: MIGRATIONS });
    // the token's first sighting starts at its connection; its real expiry is unknown until an admin enters it
    expect(sqlite.prepare("select token_seen_at s, token_valid_until v from moodle_connections").get()).toEqual({ s: 1234, v: null });
    // invites sent before 0026 carry the old Uni-ID wording: instructions stays null for them
    expect(sqlite.prepare("select instructions from invites").get()).toEqual({ instructions: null });
    expect(sqlite.prepare("select username, email from users").all()).toEqual([{ username: "a", email: "a@example.test" }]);
    for (const table of ["user_passwords", "user_totp", "password_tokens"]) expect(sqlite.prepare(`select count(*) n from ${table}`).get()).toEqual({ n: 0 });
    sqlite.prepare("insert into user_passwords (user_id, hash, set_at) values (1, 'scrypt$x', 1)").run();
    sqlite.prepare("insert into user_totp (user_id) values (1)").run();
    const token = sqlite.prepare("insert into password_tokens (user_id, token_hash, purpose, created_at, expires_at) values (1, ?, ?, 1, 2)");
    token.run("h1", "setup");
    token.run("h2", "reset");
    expect(() => token.run("h3", "other")).toThrow(/CHECK/);
    expect(() => token.run("h1", "reset")).toThrow(/UNIQUE/);
    sqlite.prepare("update sessions set auth_method = 'password'").run();
    sqlite.prepare("delete from invites").run();
    sqlite.prepare("delete from users").run();
    for (const table of ["user_passwords", "user_totp", "password_tokens", "sessions", "moodle_connections"]) expect(sqlite.prepare(`select count(*) n from ${table}`).get()).toEqual({ n: 0 });
  });

  it("0027 on an existing 0026 database leaves every course manual and every earlier run made by a person", () => {
    const sqlite = new Database(":memory:");
    sqlite.pragma("foreign_keys = ON");
    migrate(drizzle(sqlite), { migrationsFolder: folderUpTo(26) });
    sqlite.prepare("insert into users (role, active, username, email, full_name, created_at) values ('admin', 1, 'a', 'a@example.test', 'A', 1)").run();
    sqlite.prepare("insert into courses (moodle_course_id, name, status, created_at) values (1, 'IAS0220', 'active', 1)").run();
    sqlite.prepare("insert into tasks (course_id, slug, title, created_at) values (1, 'task-2', 'Task 2', 1)").run();
    sqlite.prepare("insert into distribution_runs (task_id, kind, counts, extra_grader_ids, created_by, created_at) values (1, 'distribute', '{}', '[]', 1, 1)").run();
    migrate(drizzle(sqlite), { migrationsFolder: MIGRATIONS });
    expect(sqlite.prepare("select auto_distribute a from courses").get()).toEqual({ a: 0 });
    expect(sqlite.prepare("select automatic a from distribution_runs").get()).toEqual({ a: 0 });
  });

  it("0028 on an existing 0027 database marks v1.3.0's automatic placements automatic, nothing else, and no task evened out", () => {
    const sqlite = new Database(":memory:");
    sqlite.pragma("foreign_keys = ON");
    migrate(drizzle(sqlite), { migrationsFolder: folderUpTo(27) });
    sqlite.prepare("insert into users (role, active, username, email, full_name, created_at) values ('admin', 1, 'a', 'a@example.test', 'A', 1)").run();
    sqlite.prepare("insert into courses (moodle_course_id, name, status, created_at) values (1, 'IAS0220', 'active', 1)").run();
    sqlite.prepare("insert into tasks (course_id, slug, title, created_at) values (1, 'task-2', 'Task 2', 1)").run();
    sqlite.prepare("insert into students (moodle_user_id, full_name, created_at) values (1, 'S', 1)").run();
    sqlite.prepare("insert into students (moodle_user_id, full_name, created_at) values (2, 'T', 1)").run();
    sqlite.prepare("insert into allocations (task_id, student_id, grader_id, assigned_at) values (1, 1, 1, 1)").run();
    sqlite.prepare("insert into allocations (task_id, student_id, grader_id, assigned_at) values (1, 2, 1, 500)").run();
    sqlite.prepare("insert into distribution_runs (task_id, kind, counts, extra_grader_ids, created_by, created_at, automatic) values (1, 'distribute', '{}', '[]', 1, 500, 1)").run();
    migrate(drizzle(sqlite), { migrationsFolder: MIGRATIONS });
    expect(sqlite.prepare("select student_id s, automatic a from allocations order by student_id").all()).toEqual([
      { s: 1, a: 0 },
      { s: 2, a: 1 },
    ]);
    expect(sqlite.prepare("select auto_evened_at a from tasks").get()).toEqual({ a: null });
  });

  it("0029 on an existing 0028 database adds an empty AI-run table, one run per task, student and grader", () => {
    const sqlite = new Database(":memory:");
    sqlite.pragma("foreign_keys = ON");
    migrate(drizzle(sqlite), { migrationsFolder: folderUpTo(28) });
    sqlite.prepare("insert into users (role, active, username, email, full_name, created_at) values ('admin', 1, 'a', 'a@example.test', 'A', 1)").run();
    sqlite.prepare("insert into courses (moodle_course_id, name, status, created_at) values (1, 'IAS0220', 'active', 1)").run();
    sqlite.prepare("insert into tasks (course_id, slug, title, created_at) values (1, 'task-2', 'Task 2', 1)").run();
    sqlite.prepare("insert into students (moodle_user_id, full_name, created_at) values (1, 'S', 1)").run();
    migrate(drizzle(sqlite), { migrationsFolder: MIGRATIONS });
    expect(sqlite.prepare("select count(*) n from ai_runs").get()).toEqual({ n: 0 });
    const run = sqlite.prepare("insert into ai_runs (task_id, student_id, user_id, analysis_run_id, result, created_at) values (1, 1, 1, 7, '{}', 1)");
    run.run();
    expect(() => run.run()).toThrow(/UNIQUE/);
    sqlite.prepare("delete from students").run();
    expect(sqlite.prepare("select count(*) n from ai_runs").get()).toEqual({ n: 0 });
  });

  it("0030 on an existing 0029 database: empty reference tables, every task matched automatically, kept AI runs are stale (asked again with the sheet and reference)", () => {
    const sqlite = new Database(":memory:");
    sqlite.pragma("foreign_keys = ON");
    migrate(drizzle(sqlite), { migrationsFolder: folderUpTo(29) });
    sqlite.prepare("insert into users (role, active, username, email, full_name, created_at) values ('admin', 1, 'a', 'a@example.test', 'A', 1)").run();
    sqlite.prepare("insert into courses (moodle_course_id, name, status, created_at) values (1, 'IAS0220', 'active', 1)").run();
    sqlite.prepare("insert into tasks (course_id, slug, title, created_at) values (1, 'task-2', 'Task 2', 1)").run();
    sqlite.prepare("insert into students (moodle_user_id, full_name, created_at) values (1, 'S', 1)").run();
    sqlite.prepare("insert into ai_runs (task_id, student_id, user_id, analysis_run_id, result, created_at) values (1, 1, 1, 7, '{}', 1)").run();
    migrate(drizzle(sqlite), { migrationsFolder: MIGRATIONS });
    expect(sqlite.prepare("select version from ai_runs").get()).toEqual({ version: "" });
    expect(sqlite.prepare("select reference_paths p from tasks").get()).toEqual({ p: null });
    for (const table of ["reference_sources", "reference_files"]) expect(sqlite.prepare(`select count(*) n from ${table}`).get()).toEqual({ n: 0 });
    sqlite.prepare("insert into reference_files (course_id, path, text) values (1, 'a.py', 'x')").run();
    sqlite.prepare("delete from tasks").run();
    sqlite.prepare("delete from courses").run();
    expect(sqlite.prepare("select count(*) n from reference_files").get()).toEqual({ n: 0 });
  });

  it("0031 on an existing 0030 database: a saved repository link stays, with no access token", () => {
    const sqlite = new Database(":memory:");
    sqlite.pragma("foreign_keys = ON");
    migrate(drizzle(sqlite), { migrationsFolder: folderUpTo(30) });
    sqlite.prepare("insert into courses (moodle_course_id, name, status, created_at) values (1, 'IAS0220', 'active', 1)").run();
    sqlite.prepare("insert into reference_sources (course_id, url, file_count) values (1, 'https://github.com/o/r', 3)").run();
    migrate(drizzle(sqlite), { migrationsFolder: MIGRATIONS });
    expect(sqlite.prepare("select url, file_count, token_enc from reference_sources").get()).toEqual({ url: "https://github.com/o/r", file_count: 3, token_enc: null });
  });

  it("0032 on an existing 0031 database: the roster stays with no roles yet, and a course's meetings go with it", () => {
    const sqlite = new Database(":memory:");
    sqlite.pragma("foreign_keys = ON");
    migrate(drizzle(sqlite), { migrationsFolder: folderUpTo(31) });
    sqlite.prepare("insert into users (role, active, username, email, full_name, created_at) values ('grader', 1, 'g', 'g@example.test', 'G', 1)").run();
    sqlite.prepare("insert into courses (moodle_course_id, name, status, created_at) values (1, 'IAS0220', 'active', 1)").run();
    sqlite.prepare("insert into students (moodle_user_id, full_name, created_at) values (501, 'Student Synthetic', 1)").run();
    sqlite.prepare("insert into course_students (course_id, student_id, enrolled_at) values (1, 1, 1)").run();
    migrate(drizzle(sqlite), { migrationsFolder: MIGRATIONS });
    expect(sqlite.prepare("select course_id, student_id, moodle_roles from course_students").get()).toEqual({ course_id: 1, student_id: 1, moodle_roles: null });
    sqlite.prepare("insert into moodle_groups (course_id, moodle_group_id, name, grader_id, mapped_by, updated_at) values (1, 10, 'G', 1, 'name', 1)").run();
    sqlite.prepare("insert into moodle_group_members (group_id, moodle_user_id, kind, student_id, full_name) values (1, 501, 'student', 1, 'Student Synthetic')").run();
    sqlite.prepare("insert into meetings (course_id, student_id, grader_id, meeting_date, attended, score, created_at, updated_at, updated_by) values (1, 1, 1, '2026-10-12', 1, 7, 1, 1, 1)").run();
    sqlite.prepare("insert into meeting_notes (meeting_id, position, body) values (1, 0, 'note')").run();
    sqlite.prepare("insert into meeting_files (meeting_id, stored_name, original_name, mime, bytes, sha256, uploaded_by, created_at) values (1, 'x.png', 'a.png', 'image/png', 1, 'h', 1, 1)").run();
    sqlite.prepare("delete from course_students").run();
    sqlite.prepare("delete from courses").run();
    for (const table of ["moodle_groups", "moodle_group_members", "meetings", "meeting_notes", "meeting_files"]) {
      expect(sqlite.prepare(`select count(*) n from ${table}`).get()).toEqual({ n: 0 });
    }
  });

  it("0033 on an existing 0032 database: courses keep publishing without a TA-meeting requirement", () => {
    const sqlite = new Database(":memory:");
    migrate(drizzle(sqlite), { migrationsFolder: folderUpTo(32) });
    sqlite.prepare("insert into courses (moodle_course_id, name, status, created_at, auto_distribute) values (1, 'IAS0220', 'active', 1, 1)").run();
    migrate(drizzle(sqlite), { migrationsFolder: MIGRATIONS });
    expect(sqlite.prepare("select auto_distribute, publish_requires_meeting, publish_min_meeting_score from courses").get()).toEqual({ auto_distribute: 1, publish_requires_meeting: 0, publish_min_meeting_score: null });
  });

  it("0034 on an existing 0033 database: grades made before have no older-sheet decision", () => {
    const sqlite = new Database(":memory:");
    migrate(drizzle(sqlite), { migrationsFolder: folderUpTo(33) });
    expect((sqlite.prepare("pragma table_info(grades)").all() as { name: string }[]).map((c) => c.name)).not.toContain("older_sheet");
    migrate(drizzle(sqlite), { migrationsFolder: MIGRATIONS });
    const column = (sqlite.prepare("pragma table_info(grades)").all() as { name: string; notnull: number; dflt_value: unknown }[]).find((c) => c.name === "older_sheet");
    expect(column).toMatchObject({ notnull: 0, dflt_value: null });
  });

  it("0035 on an existing 0034 database: tasks have no known maximum and submissions no known text until the next sync", () => {
    const sqlite = new Database(":memory:");
    migrate(drizzle(sqlite), { migrationsFolder: folderUpTo(34) });
    sqlite.prepare("insert into courses (moodle_course_id, name, status, created_at) values (1, 'IAS0220', 'active', 1)").run();
    sqlite.prepare("insert into tasks (course_id, slug, title, created_at) values (1, 'task-1', 'Task 1', 1)").run();
    migrate(drizzle(sqlite), { migrationsFolder: MIGRATIONS });
    expect(sqlite.prepare("select max_grade from tasks").get()).toEqual({ max_grade: null });
    const column = (sqlite.prepare("pragma table_info(submissions)").all() as { name: string; notnull: number }[]).find((c) => c.name === "has_text");
    expect(column).toMatchObject({ notnull: 0 });
  });

  describe("0021 (S13 retention) on an existing 0020 database", () => {
    it("adds the retention columns and backfills archived_at from the latest course.archive audit entry, else the migration time", () => {
      const sqlite = new Database(":memory:");
      migrate(drizzle(sqlite), { migrationsFolder: folderUpTo(20) });
      sqlite.prepare("insert into users (role, active, username, email, full_name, created_at) values ('admin', 1, 'a', 'a@example.test', 'A', 1)").run();
      const course = sqlite.prepare("insert into courses (moodle_course_id, name, status, created_at) values (?, ?, ?, ?)");
      course.run(1, "Archived, audited", "archived", 100);
      course.run(2, "Archived, no audit row", "archived", 200);
      course.run(3, "Active", "active", 300);
      const log = sqlite.prepare("insert into audit_log (actor_id, action, target, at) values (1, ?, ?, ?)");
      log.run("course.archive", "course:1", 1_000);
      log.run("course.unarchive", "course:1", 2_000);
      log.run("course.archive", "course:1", 3_000);
      log.run("course.archive", "course:3", 4_000);
      const before = Date.now() - 5_000; // SQLite's clock is the real one, even when a test fakes Date
      migrate(drizzle(sqlite), { migrationsFolder: MIGRATIONS });
      const rows = sqlite.prepare("select id, archived_at, ends_at from courses order by id").all() as { id: number; archived_at: number | null }[];
      expect(rows[0]).toEqual({ id: 1, archived_at: 3_000, ends_at: null });
      // no audit row: archived "now" (the retention clock starts at the migration), never back-dated to created_at
      expect(rows[2]).toEqual({ id: 3, archived_at: null, ends_at: null });
      const realNow = performance.timeOrigin + performance.now();
      expect(rows[1].archived_at).toBeGreaterThan(Math.min(before, realNow - 60_000));
      expect(rows[1].archived_at).toBeLessThanOrEqual(realNow + 1_000);
      const columns = (sqlite.prepare("pragma table_info(submissions)").all() as { name: string }[]).map((c) => c.name);
      expect(columns).toContain("files_purged_at");
      expect(sqlite.prepare("select count(*) n from retention_runs").get()).toEqual({ n: 0 });
    });
  });
});
