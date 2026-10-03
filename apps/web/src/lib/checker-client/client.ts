import { peerVersionsOf } from "./peers";
import { type CheckerReport, parseReport } from "./report";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export class CheckerError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "CheckerError";
  }
}

export interface AnalyseRequest {
  taskId: string;
  /** Absolute path inside the checker's CHECKER_DATA_ROOT (= DATA_DIR). */
  submissionPath: string;
  peerPaths: string[];
  build?: boolean;
}

/** Localhost client for the Python checker (`services/checker`, POST /analyse). */
export class CheckerClient {
  constructor(
    private readonly opts: { baseUrl: string; fetch?: FetchLike; timeoutMs?: number; tasksTimeoutMs?: number } = { baseUrl: "http://127.0.0.1:7790" },
  ) {}

  async analyse(req: AnalyseRequest): Promise<CheckerReport> {
    const doFetch = this.opts.fetch ?? ((i, init) => fetch(i, init));
    let res: Response;
    try {
      res = await doFetch(`${this.opts.baseUrl.replace(/\/+$/, "")}/analyse`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ task_id: req.taskId, submission_path: req.submissionPath, peer_paths: req.peerPaths, build: req.build ?? false }),
        // The checker itself stops at 180 s and answers with a status:error report.
        signal: AbortSignal.timeout(this.opts.timeoutMs ?? 200_000),
      });
    } catch (error) {
      throw new CheckerError(`The checker is not reachable (${error instanceof Error ? error.message : "network error"})`);
    }
    const text = await res.text();
    if (!res.ok) {
      let detail = text.slice(0, 300);
      try {
        detail = String((JSON.parse(text) as { detail?: unknown }).detail ?? detail);
      } catch {
        /* keep the raw text */
      }
      throw new CheckerError(`The checker refused the request (${res.status}): ${detail}`, res.status);
    }
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      throw new CheckerError("The checker answered with something that is not JSON");
    }
    const report = parseReport(body);
    if (!report) throw new CheckerError("The checker's report does not match the expected contract (schema_version 1)");
    return { ...report, peer_versions: peerVersionsOf(req.peerPaths) };
  }

  /** The check specs the checker ships (`GET /tasks`), e.g. ["task-1", "task-2", "task-3.1"]. */
  async tasks(): Promise<string[]> {
    const doFetch = this.opts.fetch ?? ((i, init) => fetch(i, init));
    let body: unknown;
    try {
      const res = await doFetch(`${this.opts.baseUrl.replace(/\/+$/, "")}/tasks`, { signal: AbortSignal.timeout(this.opts.tasksTimeoutMs ?? 1_500) });
      if (!res.ok) throw new CheckerError(`The checker refused the task list (${res.status})`, res.status);
      body = await res.json();
    } catch (error) {
      if (error instanceof CheckerError) throw error;
      throw new CheckerError(`The checker is not reachable (${error instanceof Error ? error.message : "network error"})`);
    }
    if (!Array.isArray(body)) throw new CheckerError("The checker's task list is not a list");
    return body.flatMap((t) => (t && typeof t === "object" && typeof (t as { task_id?: unknown }).task_id === "string" ? [(t as { task_id: string }).task_id] : []));
  }
}

export function checkerClientFromEnv(fetchImpl?: FetchLike): CheckerClient {
  return new CheckerClient({ baseUrl: process.env.CHECKER_URL || "http://127.0.0.1:7790", fetch: fetchImpl });
}
