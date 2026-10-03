/** "Load all" on the Tasks list: one task at a time (each fetches a Google Form), never stopping at a failure. */

export type LoadState = "waiting" | "running" | "done" | "failed";

export interface LoadProgress {
  taskId: number;
  state: LoadState;
  message?: string;
}

export async function loadAll(
  taskIds: readonly number[],
  loadOne: (taskId: number) => Promise<{ ok: boolean; message: string }>,
  onProgress?: (progress: LoadProgress[]) => void,
): Promise<LoadProgress[]> {
  let progress: LoadProgress[] = taskIds.map((taskId) => ({ taskId, state: "waiting" }));
  const set = (taskId: number, next: Omit<LoadProgress, "taskId">) => {
    progress = progress.map((p) => (p.taskId === taskId ? { taskId, ...next } : p));
    onProgress?.(progress);
  };
  for (const taskId of taskIds) {
    set(taskId, { state: "running" });
    try {
      const r = await loadOne(taskId);
      set(taskId, { state: r.ok ? "done" : "failed", message: r.message });
    } catch (error) {
      set(taskId, { state: "failed", message: error instanceof Error ? error.message : "Unknown error" });
    }
  }
  return progress;
}
