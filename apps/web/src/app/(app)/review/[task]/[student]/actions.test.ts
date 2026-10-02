import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AnalysisState } from "@/lib/grades/analysis";

const m = vi.hoisted(() => ({
  ensureAnalysis: vi.fn<(...args: unknown[]) => Promise<AnalysisState>>(),
  expireAccess: vi.fn(),
  serviceAccess: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth/server", () => ({ requireUser: async () => ({ id: 7, role: "grader" }), actorOf: (u: { id: number; role: string }) => u }));
vi.mock("@/lib/db/db", () => ({
  dataDir: () => "/nonexistent",
  getDb: () => ({ select: () => ({ from: () => ({ where: () => ({ get: () => ({ courseId: 3 }) }) }) }) }),
}));
vi.mock("@/lib/grades/analysis", () => ({ ensureAnalysis: m.ensureAnalysis }));
vi.mock("@/lib/moodle/access/service", () => ({ serviceAccess: m.serviceAccess }));
vi.mock("../../../_lib/sync", () => ({ expireAccess: m.expireAccess }));
vi.mock("@/lib/checker-client/client", () => ({ checkerClientFromEnv: () => ({}) }));

const ACCESS = { userId: 1, token: "synthetic-admin-token" };

describe("analyseAction and the course's Moodle access", () => {
  beforeEach(() => {
    m.ensureAnalysis.mockReset();
    m.expireAccess.mockReset();
    m.serviceAccess.mockReset().mockReturnValue(ACCESS);
  });

  it("passes the course's service token, and expires that access when Moodle refused it", async () => {
    const { analyseAction } = await import("./actions");
    m.ensureAnalysis.mockResolvedValue({ state: "failed", runId: 1, message: "Moodle access is missing or expired", reason: "moodle_auth" });
    expect(await analyseAction(5, 9, false)).toEqual({ state: "failed", message: "Moodle access is missing or expired" });
    expect(m.ensureAnalysis.mock.calls[0][4]).toBe("synthetic-admin-token");
    expect(m.expireAccess).toHaveBeenCalledWith(ACCESS);
  });

  it("does not expire anything for other failures, nor when there was no access to begin with", async () => {
    const { analyseAction } = await import("./actions");
    m.ensureAnalysis.mockResolvedValue({ state: "failed", runId: 1, message: "The checker is not reachable" });
    await analyseAction(5, 9, false);
    m.serviceAccess.mockReturnValue(null);
    m.ensureAnalysis.mockResolvedValue({ state: "failed", runId: null, message: "Waiting", reason: "no_moodle_access" });
    await analyseAction(5, 9, false);
    expect(m.ensureAnalysis.mock.calls[1][4]).toBeNull();
    expect(m.expireAccess).not.toHaveBeenCalled();
  });
});
