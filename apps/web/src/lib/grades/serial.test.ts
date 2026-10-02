import { describe, expect, it } from "vitest";
import { serialPerUser } from "./similarity";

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
});
