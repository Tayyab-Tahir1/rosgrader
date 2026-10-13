import { DomainError } from "@/lib/auth/types";
import type { IncomingFile } from "./files";
import type { MeetingInput } from "./save";

export interface ParsedMeetingForm {
  input: MeetingInput;
  files: IncomingFile[];
  removeFileIds: number[];
}

const text = (v: FormDataEntryValue | null) => (typeof v === "string" ? v.trim() : "");

function intOrNull(v: string, code: string, message: string): number | null {
  if (v === "") return null;
  if (!/^\d{1,9}$/.test(v)) throw new DomainError(code, message);
  return Number(v);
}

/**
 * The meeting form as the page posts it: `meetingDate`, `taskId` ("" = general), `attended` ("yes" | "no"),
 * `score` ("" or 0–10), one `note` per comment box, `file` per new attachment and `removeFile` per file to drop.
 */
export async function parseMeetingForm(form: FormData): Promise<ParsedMeetingForm> {
  const attended = text(form.get("attended"));
  if (attended !== "yes" && attended !== "no") throw new DomainError("invalid_attended", "Choose Attended or Absent");
  const files: IncomingFile[] = [];
  for (const f of form.getAll("file")) {
    if (typeof f === "string" || f.size === 0) continue;
    files.push({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) });
  }
  return {
    input: {
      meetingDate: text(form.get("meetingDate")),
      taskId: intOrNull(text(form.get("taskId")), "invalid_task", "Choose a task of this course"),
      attended: attended === "yes",
      score: intOrNull(text(form.get("score")), "invalid_score", "The score is a whole number from 0 to 10"),
      notes: form.getAll("note").map((n) => (typeof n === "string" ? n : "")),
    },
    files,
    removeFileIds: form
      .getAll("removeFile")
      .map((v) => Number(v))
      .filter((n) => Number.isSafeInteger(n) && n > 0),
  };
}
