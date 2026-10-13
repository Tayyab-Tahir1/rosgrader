import ExcelJS from "exceljs";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { makeCourse, makeUser } from "@/lib/allocation/testing/synthetic";
import { AccessDeniedError } from "@/lib/auth/types";
import { auditLog, moodleGroups } from "@/lib/db/schema";
import { memoryDb, testEnv } from "@/test/helpers";
import { dayLabel, daysBefore, isCalendarDay, isoWeek, weekStart } from "./dates";
import { cellText, meetingsWorkbook } from "./export";
import { sniffMeetingFile } from "./files";
import { listGroups, setGroupGrader } from "./groups";
import { cleanAddresses, MAILTO_MAX_LENGTH, mailtoFor, meetingSubject } from "./mailto";
import { absenceDays, type CourseMeetingRow, statsOf } from "./queries";
import { participant as p, syncRoster } from "./testing";

describe("dates", () => {
  it("knows real days, ISO weeks and week starts", () => {
    expect(isCalendarDay("2026-02-29")).toBe(false);
    expect(isCalendarDay("2028-02-29")).toBe(true);
    expect(isoWeek("2026-10-12")).toEqual({ year: 2026, week: 42 });
    expect(isoWeek("2027-01-01")).toEqual({ year: 2026, week: 53 });
    expect(weekStart("2026-10-15")).toBe("2026-10-12");
    expect(weekStart("2026-10-18")).toBe("2026-10-12");
    expect(daysBefore("2026-10-01", 6)).toBe("2026-09-25");
    expect(dayLabel("2026-10-12")).toBe("Mon 12 Oct");
  });
});

describe("mailto", () => {
  it("encodes every part and puts many students in BCC", () => {
    const m = mailtoFor({ bcc: ["B@Example.test", "a@example.test", "a@example.test", "not an email", null as never], subject: "TA meeting — IAS0220&cc=x@evil.test" });
    expect(m.href).toBe("mailto:?bcc=b%40example.test,a%40example.test&subject=TA%20meeting%20%E2%80%94%20IAS0220%26cc%3Dx%40evil.test");
    expect(m.fits).toBe(true);
  });

  it("addresses one student in To, with a greeting", () => {
    expect(mailtoFor({ to: ["s1@example.test"], subject: "Hi", body: "Hi Sam,\n\n" }).href).toBe("mailto:s1%40example.test?subject=Hi&body=Hi%20Sam%2C%0A%0A");
  });

  it("says when the link is too long for the mail app", () => {
    const many = Array.from({ length: 80 }, (_, i) => `student.number.${i}@example.test`);
    const m = mailtoFor({ bcc: many, subject: "x" });
    expect(m.href.length).toBeGreaterThan(MAILTO_MAX_LENGTH);
    expect(m.fits).toBe(false);
    expect(m.addresses).toHaveLength(80);
  });

  it("drops header tricks from addresses", () => {
    expect(cleanAddresses(["a@b.test\r\nbcc:x@y.test", "a,b@c.test", "ok@c.test"])).toEqual(["ok@c.test"]);
    expect(meetingSubject("IAS0220_EN_2026_sügis")).toBe("TA meeting — IAS0220");
  });
});

describe("sniffMeetingFile", () => {
  it("accepts PNG, JPEG, WebP and PDF only", () => {
    expect(sniffMeetingFile(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))?.mime).toBe("image/jpeg");
    expect(sniffMeetingFile(new TextEncoder().encode("%PDF-1.4"))?.ext).toBe("pdf");
    expect(sniffMeetingFile(new TextEncoder().encode("GIF89a......"))).toBeNull();
    expect(sniffMeetingFile(new TextEncoder().encode("<svg/>"))).toBeNull();
  });
});

const row = (over: Partial<CourseMeetingRow>): CourseMeetingRow => ({
  id: 1,
  studentId: 1,
  meetingDate: "2026-10-12",
  attended: true,
  score: 8,
  taskId: null,
  taskTitle: null,
  graderId: 1,
  graderName: "Grader Alpha",
  graderEmail: "alpha@example.test",
  createdAt: new Date("2026-10-12T10:00:00Z"),
  updatedAt: new Date("2026-10-12T10:00:00Z"),
  updatedByName: "Grader Alpha",
  notes: ["=HYPERLINK(\"x\")", "fine"],
  files: [{ id: 1, name: "a.png", mime: "image/png", bytes: 10 }],
  studentName: "Student One",
  studentCode: "900001",
  studentEmail: "s1@example.test",
  groups: ["Grader Alpha"],
  ...over,
});

describe("stats and export", () => {
  it("averages only rated attended meetings and lists absence days", () => {
    const rows = [row({ id: 3, meetingDate: "2026-10-12", attended: false, score: null }), row({ id: 2, meetingDate: "2026-10-05", score: 6 }), row({ id: 1, meetingDate: "2026-09-28", score: null })];
    expect(statsOf(rows).get(1)).toEqual({ meetings: 3, attended: 2, absent: 1, avgScore: 6, last: { date: "2026-10-12", attended: false, taskTitle: null } });
    expect(absenceDays(rows)).toEqual([{ date: "2026-10-12", studentIds: [1] }]);
  });

  it("writes Meetings, Students and TAs sheets, text exactly as typed (never a formula)", async () => {
    expect(cellText(null)).toBe("");
    const bytes = await meetingsWorkbook({
      meetings: [row({})],
      students: [{ name: "Student One", code: "900001", email: "s1@example.test", groups: ["Grader Alpha"], graders: ["Grader Alpha"], stats: statsOf([row({})]).get(1) }],
      graders: [{ graderId: 1, graderName: "Grader Alpha", graderEmail: "alpha@example.test", groups: ["Grader Alpha"], students: 1, meetings: 1, attended: 1, avgScore: 8, notMetRecently: 0 }],
    });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(bytes as unknown as ArrayBuffer);
    expect(wb.worksheets.map((w) => w.name)).toEqual(["Meetings", "Students", "TAs"]);
    const meetings = wb.getWorksheet("Meetings")!;
    expect(meetings.getRow(1).getCell(11).value).toBe("Score (0–10)");
    expect(meetings.getRow(2).getCell(9).value).toBe("General / other");
    expect(meetings.getRow(2).getCell(12).value).toBe("=HYPERLINK(\"x\")\n\nfine");
    expect(meetings.getRow(2).getCell(12).formula).toBeUndefined();
    expect(wb.getWorksheet("Students")!.getRow(2).getCell(9).value).toBe(8);
  });
});

describe("group mapping", () => {
  it("lets an admin set, clear and hand back a group's TA, audited; graders may not", () => {
    testEnv();
    const db = memoryDb();
    const course = makeCourse(db, 777004);
    const alpha = makeUser(db, "grader", "Grader Alpha", "alpha@example.test");
    const beta = makeUser(db, "grader", "Grader Beta", "beta@example.test");
    const admin = makeUser(db, "admin", "Admin Person", "admin@example.test");
    syncRoster(db, course, [p(1, "Student One", { groups: [[10, "Grader Alpha"]] })], new Date("2026-10-01T00:00:00Z"));
    const [group] = listGroups(db, admin, course.id);
    expect(group).toMatchObject({ name: "Grader Alpha", graderId: alpha.id, mappedBy: "name", students: 1 });
    expect(() => setGroupGrader(db, alpha, course.id, group.id, beta.id)).toThrow(AccessDeniedError);
    setGroupGrader(db, admin, course.id, group.id, beta.id);
    expect(db.select().from(moodleGroups).get()).toMatchObject({ graderId: beta.id, mappedBy: "admin" });
    setGroupGrader(db, admin, course.id, group.id, null);
    expect(db.select().from(moodleGroups).get()).toMatchObject({ graderId: null, mappedBy: "admin" });
    setGroupGrader(db, admin, course.id, group.id, "auto");
    expect(db.select().from(moodleGroups).get()).toMatchObject({ graderId: alpha.id, mappedBy: "name" });
    expect(db.select().from(auditLog).where(eq(auditLog.action, "meeting.group_map")).all()).toHaveLength(3);
  });
});
