import { randomBytes } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import type { z } from "zod";
import {
  isMoodleErrorPayload,
  MoodleFileTooLargeError,
  MoodleTransportError,
  mapMoodlePayload,
} from "./errors";
import { SafeModeBlocked } from "@/lib/safety/guard";
import { defaultSafetyProbe, type SafetyProbe } from "@/lib/safety/runtime";
import { encodeWsParams, type WsParamValue } from "./params";
import {
  assignmentsSchema,
  enrolledUsersSchema,
  gradesSchema,
  nullSchema,
  siteInfoSchema,
  submissionsSchema,
  userCoursesSchema,
  userFlagsSchema,
} from "./schemas";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface MoodleClientOptions {
  /** Site root, e.g. `https://moodle.example.test` (no trailing path). */
  baseUrl: string;
  fetch?: FetchLike;
  /** Per-request timeout for WS calls (ms). */
  timeoutMs?: number;
  /** Safe-mode lookup, asked before every call. Defaults to the server environment + settings. */
  safety?: SafetyProbe;
}

export interface CallWsOptions {
  /** Moodle course the call acts on; a write is allowed in safe mode only for a sandbox course. */
  courseId?: number;
}

/**
 * Safe mode (PLAN §3): the only web-service functions the app may call while it is on. Anything else — every
 * function that writes — is refused before an HTTP request is made.
 */
export const READ_ONLY_FUNCTIONS: ReadonlySet<string> = new Set([
  "core_webservice_get_site_info",
  "core_enrol_get_enrolled_users",
  "core_enrol_get_users_courses",
  "core_user_get_users_by_field",
]);
/** Read-only families: `mod_assign_get_*` and the mobile-app config/launch reads `tool_mobile_get_*`. */
export const READ_ONLY_PREFIXES = ["mod_assign_get_", "tool_mobile_get_"] as const;

export function isReadOnlyFunction(fn: string): boolean {
  return READ_ONLY_FUNCTIONS.has(fn) || READ_ONLY_PREFIXES.some((p) => fn.startsWith(p));
}

export const DEFAULT_MAX_FILE_BYTES = 200 * 1024 * 1024;

export interface SaveGradeInput {
  assignId: number;
  userId: number;
  /** Points, sent as-is. */
  grade: number;
  attemptNumber?: number;
  /** Student-facing feedback comment (HTML/plain text). */
  feedback?: string;
  workflowState?: string;
  /** Moodle id of the assignment's course: needed so safe mode can recognise a sandbox course. */
  courseId?: number;
}

export class MoodleClient {
  private readonly baseUrl: URL;
  private readonly doFetch: FetchLike;
  private readonly timeoutMs: number;
  private readonly safety: SafetyProbe;

  constructor(opts: MoodleClientOptions) {
    this.safety = opts.safety ?? defaultSafetyProbe;
    this.baseUrl = new URL(opts.baseUrl);
    this.doFetch = opts.fetch ?? ((input, init) => fetch(input, init));
    this.timeoutMs = opts.timeoutMs ?? 30_000;
  }

  get host(): string {
    return this.baseUrl.host;
  }

  /** POST a web-service function; the token travels per call in the form body, never in the URL. */
  async callWs<S extends z.ZodType>(
    fn: string,
    params: Record<string, WsParamValue>,
    token: string,
    schema: S,
    opts: CallWsOptions = {},
  ): Promise<z.output<S>> {
    this.assertAllowed(fn, opts);
    const url = new URL("/webservice/rest/server.php", this.baseUrl);
    url.searchParams.set("moodlewsrestformat", "json");
    const body = encodeWsParams(params);
    body.set("wstoken", token);
    body.set("wsfunction", fn);

    let res: Response;
    try {
      res = await this.doFetch(url.toString(), {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: body.toString(),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      throw new MoodleTransportError(`Moodle request failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (!res.ok) throw new MoodleTransportError(`Moodle responded with HTTP ${res.status}`);

    let json: unknown;
    try {
      json = await res.json();
    } catch {
      throw new MoodleTransportError("Moodle returned a non-JSON response");
    }
    if (isMoodleErrorPayload(json)) throw mapMoodlePayload(json);

    const parsed = schema.safeParse(json);
    if (!parsed.success) {
      throw new MoodleTransportError(`Unexpected ${fn} payload: ${parsed.error.issues[0]?.message ?? "invalid"}`);
    }
    return parsed.data;
  }

  /** Defence in depth: in safe mode only the read-only allowlist (or a write to a sandbox course) gets through. */
  private assertAllowed(fn: string, opts: CallWsOptions): void {
    if (isReadOnlyFunction(fn)) return;
    const safety = this.safety();
    if (!safety.safe) return;
    if (opts.courseId !== undefined && safety.sandboxCourses.has(opts.courseId)) return;
    throw new SafeModeBlocked(
      "moodle_write",
      opts.courseId === undefined ? fn : `${fn}@course:${opts.courseId}`,
      "Safe mode is on — Moodle was not changed. Only courses listed in ROSGRADER_SAFE_MOODLE_COURSES receive real writes while safe mode is on.",
    );
  }

  getSiteInfo(token: string) {
    return this.callWs("core_webservice_get_site_info", {}, token, siteInfoSchema);
  }

  /** Users enrolled in a course; `idnumber` is present when the caller may see it. */
  getEnrolledUsers(courseId: number, token: string) {
    return this.callWs("core_enrol_get_enrolled_users", { courseid: courseId }, token, enrolledUsersSchema);
  }

  /** Courses the token's owner is enrolled in (needs the owner's Moodle user id). */
  getUserCourses(userId: number, token: string) {
    return this.callWs("core_enrol_get_users_courses", { userid: userId }, token, userCoursesSchema);
  }

  getAssignments(courseId: number, token: string) {
    return this.callWs("mod_assign_get_assignments", { courseids: [courseId] }, token, assignmentsSchema);
  }

  getSubmissions(assignIds: number[], token: string) {
    return this.callWs("mod_assign_get_submissions", { assignmentids: assignIds }, token, submissionsSchema);
  }

  getGrades(assignIds: number[], token: string) {
    return this.callWs("mod_assign_get_grades", { assignmentids: assignIds }, token, gradesSchema);
  }

  /** Per-user flags, notably `extensionduedate`. */
  getUserFlags(assignIds: number[], token: string) {
    return this.callWs("mod_assign_get_user_flags", { assignmentids: assignIds }, token, userFlagsSchema);
  }

  async saveGrade(input: SaveGradeInput, token: string): Promise<void> {
    await this.callWs(
      "mod_assign_save_grade",
      {
        assignmentid: input.assignId,
        userid: input.userId,
        grade: input.grade,
        attemptnumber: input.attemptNumber ?? -1,
        addattempt: false,
        workflowstate: input.workflowState ?? "",
        applytoall: false,
        plugindata: {
          assignfeedbackcomments_editor: { text: input.feedback ?? "", format: 2 },
        },
      },
      token,
      nullSchema,
      { courseId: input.courseId },
    );
  }

  /**
   * Resolve a `fileurl` from a WS response to a token-authenticated `webservice/pluginfile.php` URL.
   * Refuses any other host so the token can never leak to a third party.
   */
  pluginfileUrl(fileurl: string, token: string): string {
    const url = new URL(fileurl, this.baseUrl);
    if (url.host !== this.baseUrl.host || url.protocol !== this.baseUrl.protocol) {
      throw new MoodleTransportError("Refusing to send the Moodle token to a foreign host");
    }
    if (!url.pathname.includes("/webservice/pluginfile.php")) {
      url.pathname = url.pathname.replace("/pluginfile.php", "/webservice/pluginfile.php");
    }
    if (!url.pathname.includes("/webservice/pluginfile.php")) {
      throw new MoodleTransportError("Not a Moodle pluginfile URL");
    }
    url.searchParams.set("token", token);
    return url.toString();
  }

  /**
   * Stream a submission file to `destPath` (written to a dot-leading random temp file beside it and renamed on success;
   * cached names never start with a dot, so no student file — not even `<name>.part` — can be that temp file).
   * Aborts with `MoodleFileTooLargeError` as soon as the byte cap is crossed. Returns the byte count.
   */
  async downloadFile(
    fileurl: string,
    token: string,
    destPath: string,
    maxBytes: number = DEFAULT_MAX_FILE_BYTES,
  ): Promise<number> {
    const target = this.pluginfileUrl(fileurl, token);
    let res: Response;
    try {
      res = await this.doFetch(target, { redirect: "error", signal: AbortSignal.timeout(this.timeoutMs * 10) });
    } catch (err) {
      throw new MoodleTransportError(`Moodle download failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (!res.ok || !res.body) throw new MoodleTransportError(`Moodle download failed with HTTP ${res.status}`);

    const declared = Number(res.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > maxBytes) throw new MoodleFileTooLargeError(maxBytes);

    if ((res.headers.get("content-type") ?? "").includes("application/json")) {
      const text = await res.text();
      try {
        const payload: unknown = JSON.parse(text);
        if (isMoodleErrorPayload(payload)) throw mapMoodlePayload(payload);
      } catch (err) {
        if (err instanceof MoodleTransportError || !(err instanceof SyntaxError)) throw err;
      }
      throw new MoodleTransportError("Moodle returned JSON instead of a file");
    }

    await mkdir(path.dirname(destPath), { recursive: true });
    const partPath = path.join(path.dirname(destPath), `.${randomBytes(8).toString("hex")}.part`);
    let written = 0;
    const limiter = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        written += chunk.length;
        if (written > maxBytes) cb(new MoodleFileTooLargeError(maxBytes));
        else cb(null, chunk);
      },
    });
    try {
      await pipeline(Readable.fromWeb(res.body as WebReadableStream), limiter, createWriteStream(partPath, { flags: "wx" }));
      await rename(partPath, destPath);
    } catch (err) {
      // EEXIST: the temp name was not ours (wx refused it), so it is not ours to remove either
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") await rm(partPath, { force: true });
      throw err;
    }
    return written;
  }
}

/** Client for the site configured in `MOODLE_URL`. */
export function moodleClientFromEnv(fetchImpl?: FetchLike): MoodleClient {
  const baseUrl = process.env.MOODLE_URL;
  if (!baseUrl) throw new MoodleTransportError("MOODLE_URL is not configured");
  return new MoodleClient({ baseUrl, fetch: fetchImpl });
}
