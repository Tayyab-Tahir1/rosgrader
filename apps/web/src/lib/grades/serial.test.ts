import { describe, expect, it } from "vitest";
import { JobAbortedError, JobTimeoutError, serialPerUser } from "./similarity";

const tick = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("serialPerUser", () => {
  it("runs one user's calls one after another, in order, and different users side by side", async () => {
    const log: string[] = [];
    const job = (user: number, name: string, ms: number) =>
      serialPerUser(user, async () => {
        log.push(`${name} start`);
        await tick(ms);
        log.push(`${name} end`);
        return name;
      });
    const results = await Promise.all([job(1, "a", 30), job(1, "b", 5), job(2, "c", 5)]);
    expect(results).toEqual(["a", "b", "c"]);
    expect(log.indexOf("a end")).toBeLessThan(log.indexOf("b start"));
    expect(log.indexOf("c start")).toBeLessThan(log.indexOf("a end"));
  });

  it("keeps going after a failed call", async () => {
    await expect(serialPerUser(7, async () => Promise.reject(new Error("boom")))).rejects.toThrow("boom");
    await expect(serialPerUser(7, async () => "fine")).resolves.toBe("fine");
  });
  it("skips a queued job whose request was aborted, so the next one runs as soon as the running one ends", async () => {
    const log: string[] = [];
    const first = serialPerUser(11, async () => {
      log.push("first start");
      await tick(40);
      log.push("first end");
    });
    const controller = new AbortController();
    const abandoned = serialPerUser(
      11,
      async () => {
        log.push("abandoned ran");
      },
      { signal: controller.signal },
    );
    const abandonedResult = abandoned.then(() => "ran", (error: unknown) => error);
    const last = serialPerUser(11, async () => {
      log.push("last ran");
      return "last";
    });
    controller.abort(); // the client left while its job was still waiting
    await expect(last).resolves.toBe("last");
    await first;
    expect(await abandonedResult).toBeInstanceOf(JobAbortedError);
    expect(log).toEqual(["first start", "first end", "last ran"]);
  });

  it("gives up on a job that never settles, so it cannot block the user's later jobs", async () => {
    const hung = serialPerUser(12, () => new Promise<never>(() => undefined), { timeoutMs: 30 });
    const next = serialPerUser(12, async () => "next");
    await expect(hung).rejects.toBeInstanceOf(JobTimeoutError);
    await expect(next).resolves.toBe("next");
  });

  it("leaves a job that finishes in time alone", async () => {
    await expect(serialPerUser(13, async () => "done", { timeoutMs: 1000 })).resolves.toBe("done");
  });

  it("tells a job that timed out to stop, through the signal it is given", async () => {
    let seen: AbortSignal | undefined;
    await expect(
      serialPerUser(14, (signal) => {
        seen = signal;
        return new Promise<never>(() => undefined);
      }, { timeoutMs: 20 }),
    ).rejects.toBeInstanceOf(JobTimeoutError);
    expect(seen?.aborted).toBe(true);
  });
});
