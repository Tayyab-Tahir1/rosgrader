import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { AssignmentInfo, PublishPort, SaveGradeCall } from "../types";

/**
 * Hermetic Moodle for the e2e run only (E2E_FAKE_MOODLE_PUBLISH=1, never in production): a points assignment out of
 * 10 (or the number in the control file `<DATA_DIR>/e2e-publish-max.json`), and a control file
 * `<DATA_DIR>/e2e-publish-fail.json` (`[moodleUserId, …]`) whose users' saves fail — delete the file and the retry succeeds. Everything it receives is kept in memory for `fakeMoodleWrites()`.
 */
const state = globalThis as unknown as { rosgraderFakePublish?: { writes: SaveGradeCall[] } };

export function fakeMoodleWrites(): SaveGradeCall[] {
  return state.rosgraderFakePublish?.writes ?? [];
}

function failing(dataDir: string): Set<number> {
  const file = path.join(dataDir, "e2e-publish-fail.json");
  if (!existsSync(file)) return new Set();
  return new Set(JSON.parse(readFileSync(file, "utf8")) as number[]);
}

function maxGrade(dataDir: string): number {
  const file = path.join(dataDir, "e2e-publish-max.json");
  if (!existsSync(file)) return 10;
  const n = Number(JSON.parse(readFileSync(file, "utf8")));
  return Number.isFinite(n) && n > 0 ? n : 10;
}

export function fakePublishPort(dataDir: string): PublishPort {
  state.rosgraderFakePublish ??= { writes: [] };
  const store = state.rosgraderFakePublish;
  return {
    async assignment(_course, assignId): Promise<AssignmentInfo> {
      return { assignId, maxGrade: maxGrade(dataDir), kind: "points", markingWorkflow: false };
    },
    async saveGrade(call) {
      if (failing(dataDir).has(call.userId)) throw new Error("Moodle: Invalid parameter value detected (simulated failure)");
      store.writes.push(call);
    },
  };
}
