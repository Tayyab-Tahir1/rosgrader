import { describe, expect, it } from "vitest";
import { loadAll } from "./load-all";

describe("Load all", () => {
  it("runs one task at a time and continues past a broken link", async () => {
    const running: number[] = [];
    const seen: string[] = [];
    const results = await loadAll(
      [1, 2, 3],
      async (id) => {
        running.push(id);
        expect(running).toHaveLength(1);
        await Promise.resolve();
        running.pop();
        if (id === 2) return { ok: false, message: "Form request failed with HTTP 404" };
        return { ok: true, message: `Loaded v1` };
      },
      (progress) => seen.push(progress.map((p) => `${p.taskId}:${p.state}`).join(",")),
    );
    expect(results.map((r) => [r.taskId, r.state, r.message])).toEqual([
      [1, "done", "Loaded v1"],
      [2, "failed", "Form request failed with HTTP 404"],
      [3, "done", "Loaded v1"],
    ]);
    expect(seen[0]).toBe("1:running,2:waiting,3:waiting");
  });

  it("a thrown error fails that task only", async () => {
    const results = await loadAll([1, 2], async (id) => {
      if (id === 1) throw new Error("network down");
      return { ok: true, message: "ok" };
    });
    expect(results.map((r) => r.state)).toEqual(["failed", "done"]);
    expect(results[0].message).toBe("network down");
  });
});
