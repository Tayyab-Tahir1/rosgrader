import ExcelJS from "exceljs";
import { isoWeek } from "./dates";
import type { CourseMeetingRow, GraderStats, StudentStats } from "./queries";

export interface StudentSummaryRow {
  name: string;
  code: string | null;
  email: string | null;
  groups: string[];
  graders: string[];
  stats: StudentStats | undefined;
}

export interface MeetingsWorkbook {
  meetings: readonly CourseMeetingRow[];
  students: readonly StudentSummaryRow[];
  graders: readonly GraderStats[];
}

function styleHeader(ws: ExcelJS.Worksheet): void {
  const row = ws.getRow(1);
  row.font = { bold: true };
  row.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFD9D9D9" } };
}

const avg = (v: number | null) => (v === null ? "" : Math.round(v * 10) / 10);

/** Text as typed: exceljs writes strings as string cells, never formulas, so "=done" or "-5 points" stays as it is. */
export function cellText(value: string | null | undefined): string {
  return value ?? "";
}

/** TA meetings as an Excel workbook: every meeting, a summary per student and one per TA. */
export async function meetingsWorkbook(model: MeetingsWorkbook): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "ROSGrader";

  const ws = wb.addWorksheet("Meetings", { views: [{ state: "frozen", ySplit: 1 }] });
  ws.columns = [
    { header: "Date", width: 12 },
    { header: "Week", width: 7 },
    { header: "TA", width: 22 },
    { header: "TA email", width: 28 },
    { header: "Student", width: 24 },
    { header: "Code", width: 10 },
    { header: "Student email", width: 30 },
    { header: "Group", width: 20 },
    { header: "Task", width: 22 },
    { header: "Attended", width: 10 },
    { header: "Score (0–10)", width: 12 },
    { header: "Comments", width: 60 },
    { header: "Attachments", width: 30 },
    { header: "Logged", width: 18 },
    { header: "Last edited", width: 18 },
  ];
  styleHeader(ws);
  for (const m of model.meetings) {
    const row = ws.addRow([
      m.meetingDate,
      isoWeek(m.meetingDate).week,
      cellText(m.graderName),
      cellText(m.graderEmail),
      cellText(m.studentName),
      cellText(m.studentCode),
      cellText(m.studentEmail),
      cellText(m.groups.join(", ")),
      cellText(m.taskTitle ?? "General / other"),
      m.attended ? "Yes" : "No",
      m.score ?? "",
      cellText(m.notes.join("\n\n")),
      cellText(m.files.map((f) => f.name).join(", ")),
      m.createdAt,
      m.updatedAt.getTime() !== m.createdAt.getTime() ? `${m.updatedAt.toISOString().slice(0, 16).replace("T", " ")} (${m.updatedByName})` : "",
    ]);
    row.getCell(12).alignment = { wrapText: true, vertical: "top" };
    row.getCell(14).numFmt = "yyyy-mm-dd hh:mm";
  }

  const ss = wb.addWorksheet("Students", { views: [{ state: "frozen", ySplit: 1 }] });
  ss.columns = [
    { header: "Student", width: 24 },
    { header: "Code", width: 10 },
    { header: "Email", width: 30 },
    { header: "Group", width: 20 },
    { header: "TA", width: 22 },
    { header: "Meetings", width: 10 },
    { header: "Attended", width: 10 },
    { header: "Absent", width: 10 },
    { header: "Average score", width: 14 },
    { header: "Last meeting", width: 14 },
  ];
  styleHeader(ss);
  for (const s of model.students) {
    ss.addRow([
      cellText(s.name),
      cellText(s.code),
      cellText(s.email),
      cellText(s.groups.join(", ")),
      cellText(s.graders.join(", ")),
      s.stats?.meetings ?? 0,
      s.stats?.attended ?? 0,
      s.stats?.absent ?? 0,
      avg(s.stats?.avgScore ?? null),
      s.stats?.last?.date ?? "",
    ]);
  }

  const gs = wb.addWorksheet("TAs", { views: [{ state: "frozen", ySplit: 1 }] });
  gs.columns = [
    { header: "TA", width: 22 },
    { header: "Email", width: 28 },
    { header: "Group", width: 20 },
    { header: "Students", width: 10 },
    { header: "Meetings", width: 10 },
    { header: "Attended", width: 10 },
    { header: "Average score", width: 14 },
    { header: "Not met in 7 days", width: 18 },
  ];
  styleHeader(gs);
  for (const g of model.graders) {
    gs.addRow([cellText(g.graderName), cellText(g.graderEmail), cellText(g.groups.join(", ")), g.students, g.meetings, g.attended, avg(g.avgScore), g.notMetRecently]);
  }

  return Buffer.from(await wb.xlsx.writeBuffer());
}
