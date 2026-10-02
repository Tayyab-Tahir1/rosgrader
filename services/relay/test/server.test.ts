import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { AttemptManager, type AttemptRunner, DEFAULT_LIMITS } from "../src/attempts";
import { Logger } from "../src/logger";
import { createRelayServer, SECRET_HEADER } from "../src/server";
import { harness, type Harness, PASSWORD } from "./support/harness";

const SECRET = "test-secret-".padEnd(40, "x");

let server: Server | undefined;
let h: Harness | undefined;
afterEach(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = undefined;
  await h?.stop();
  h = undefined;
});

async function serve(manager: AttemptManager, logs: string[]): Promise<string> {
  server = createRelayServer(manager, SECRET, new Logger((l) => logs.push(l)));
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", () => resolve()));
  return `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
}

function call(base: string, path: string, init: RequestInit & { json?: unknown; secret?: string | null } = {}) {
  const headers: Record<string, string> = {};
  if (init.secret !== null) headers[SECRET_HEADER] = init.secret ?? SECRET;
  if (init.json !== undefined) headers["content-type"] = "application/json";
  return fetch(`${base}${path}`, { ...init, headers, body: init.json !== undefined ? JSON.stringify(init.json) : init.body });
}

const idle: AttemptRunner = (_c, io) => new Promise((_, reject) => io.signal.addEventListener("abort", () => reject(io.signal.reason)));

describe("relay HTTP API", () => {
  it("requires the shared secret on every attempt route (missing or wrong → 401)", async () => {
    const logs: string[] = [];
    const base = await serve(new AttemptManager(idle, new Logger(() => undefined), DEFAULT_LIMITS), logs);
    expect((await call(base, "/attempts", { method: "POST", json: { email: "a@example.test", password: PASSWORD }, secret: null })).status).toBe(401);
    expect((await call(base, "/attempts", { method: "POST", json: { email: "a@example.test", password: PASSWORD }, secret: "wrong" })).status).toBe(401);
    expect((await call(base, "/attempts/x", { secret: null })).status).toBe(401);
    expect((await call(base, "/attempts/x", { method: "DELETE", secret: null })).status).toBe(401);
    expect((await call(base, "/healthz", { secret: null })).status).toBe(200);
    expect(logs.join("\n")).not.toContain(PASSWORD);
  });

  it("validates bodies without echoing them", async () => {
    const base = await serve(new AttemptManager(idle, new Logger(() => undefined), DEFAULT_LIMITS), []);
    const bad = await call(base, "/attempts", { method: "POST", body: `{"password":"${PASSWORD}"`, headers: {} as never, json: undefined });
    expect(bad.status).toBe(400);
    const res = await call(base, "/attempts", { method: "POST", json: { email: "nope", password: PASSWORD } });
    expect(res.status).toBe(400);
    expect(await res.text()).not.toContain(PASSWORD);
  });

  it("answers 429 with Retry-After when busy", async () => {
    const m = new AttemptManager(idle, new Logger(() => undefined), { ...DEFAULT_LIMITS, maxConcurrent: 1 });
    const base = await serve(m, []);
    expect((await call(base, "/attempts", { method: "POST", json: { email: "a@example.test", password: "x" } })).status).toBe(201);
    const busy = await call(base, "/attempts", { method: "POST", json: { email: "b@example.test", password: "x" } });
    expect(busy.status).toBe(429);
    expect(busy.headers.get("retry-after")).toBe("10");
    expect(await busy.json()).toMatchObject({ error: "busy" });
    m.close();
  });

  it("runs a TOTP login end to end over HTTP (create → poll → code → done → consumed → delete)", async () => {
    h = await harness();
    const base = await serve(h.manager, h.logs);
    const created = await call(base, "/attempts", { method: "POST", json: { email: "totp@example.test", password: PASSWORD } });
    expect(created.status).toBe(201);
    const { attemptId } = (await created.json()) as { attemptId: string };
    const poll = async (until: (s: { state: string }) => boolean) => {
      for (let i = 0; i < 400; i++) {
        const view = (await (await call(base, `/attempts/${attemptId}`)).json()) as { status: { state: string } };
        if (until(view.status)) return view.status;
        await new Promise((r) => setTimeout(r, 50));
      }
      throw new Error("poll timeout");
    };
    await poll((s) => s.state === "totp_required");
    expect((await call(base, `/attempts/${attemptId}/totp`, { method: "POST", json: { code: "abc" } })).status).toBe(400);
    expect((await call(base, `/attempts/${attemptId}/use-code`, { method: "POST" })).status).toBe(409);
    expect((await call(base, `/attempts/${attemptId}/totp`, { method: "POST", json: { code: "123456" } })).status).toBe(202);
    const done = (await poll((s) => s.state === "done" || s.state === "error")) as { state: string; token?: string };
    expect(done.state).toBe("done");
    expect(h.fake.tokens.has(done.token!)).toBe(true);
    expect(((await (await call(base, `/attempts/${attemptId}`)).json()) as { status: unknown }).status).toEqual({ state: "done", consumed: true });
    expect((await call(base, `/attempts/${attemptId}`, { method: "DELETE" })).status).toBe(204);
    expect((await call(base, `/attempts/${attemptId}`)).status).toBe(404);
    expect(h.logs.join("\n")).not.toContain(PASSWORD);
  });

  it("returns 404 for unknown attempts and routes", async () => {
    const base = await serve(new AttemptManager(idle, new Logger(() => undefined), DEFAULT_LIMITS), []);
    expect((await call(base, "/attempts/unknown")).status).toBe(404);
    expect((await call(base, "/attempts/unknown/totp", { method: "POST", json: { code: "123456" } })).status).toBe(404);
    expect((await call(base, "/other")).status).toBe(404);
  });

  it("passes preferredMethod through and routes the choice of method (S16)", async () => {
    h = await harness();
    const base = await serve(h.manager, h.logs);
    const created = await call(base, "/attempts", { method: "POST", json: { email: "pk.choice@example.test", password: PASSWORD, preferredMethod: "call" } });
    const { attemptId } = (await created.json()) as { attemptId: string };
    for (let i = 0; i < 400; i++) {
      const view = (await (await call(base, `/attempts/${attemptId}`)).json()) as { status: { state: string } };
      if (view.status.state === "call_wait") break;
      await new Promise((r) => setTimeout(r, 50));
    }
    expect((await (await call(base, `/attempts/${attemptId}`)).json()).status).toEqual({ state: "call_wait" });
    expect((await call(base, `/attempts/${attemptId}/choose`, { method: "POST", json: { id: "OneWaySMS" } })).status).toBe(409);
    expect((await call(base, "/attempts/unknown/choose", { method: "POST", json: { id: "OneWaySMS" } })).status).toBe(404);
  });
});
