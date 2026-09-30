import "server-only";
import { readdirSync } from "node:fs";
import path from "node:path";

/** Check specs shipped with the checker (`<repo>/tasks/<id>.yaml`), e.g. ["task-1", "task-2", …]. */
export function availableSpecs(): string[] {
  const dir = process.env.CHECKER_TASKS_DIR || path.resolve(/*turbopackIgnore: true*/ process.cwd(), "../../tasks");
  try {
    return readdirSync(dir)
      .filter((f) => /^[a-z0-9][a-z0-9.-]*\.ya?ml$/.test(f))
      .map((f) => f.replace(/\.ya?ml$/, ""))
      .sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  } catch {
    return [];
  }
}
