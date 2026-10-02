import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { chromium } from "playwright-core";
import { afterEach, describe, expect, it } from "vitest";
import { AttemptManager, DEFAULT_LIMITS } from "../src/attempts";
import { browserRunner } from "../src/browser";
import { Logger } from "../src/logger";
import { FAST, isState, settled, waitFor } from "./support/harness";
import { harness, type Harness, start } from "./support/harness";

/** A guided fill can make Microsoft redirect the relay's Chrome to a foreign origin: that must never load. */

const servers: Server[] = [];
let manager: AttemptManager | undefined;
afterEach(async () => {
  manager?.close();
  manager = undefined;
  await Promise.all(servers.splice(0).map((s) => new Promise<void>((resolve) => { s.closeAllConnections(); s.close(() => resolve()); })));
});

const listen = (server: Server) =>
  new Promise<string>((resolve) => {
    servers.push(server);
    server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`));
  });

describe("main-frame navigation outside the allow-list", () => {
  it("is aborted before any request is made, and the attempt ends at once as untrusted_origin", async () => {
    const attackerHits: string[] = [];
    const internalHits: string[] = [];
    const internalUrl = await listen(createServer((req, res) => { internalHits.push(req.url ?? ""); res.end("ok"); }));
    const attackerUrl = await listen(
      createServer((req, res) => {
        attackerHits.push(req.url ?? "");
        res.setHeader("content-type", "text/html");
        res.end(`<h1>attacker</h1><script>setInterval(() => fetch("${internalUrl}/beacon", { mode: "no-cors" }).catch(() => {}), 200)</script>`);
      }),
    );
    let idpUrl = "";
    idpUrl = await listen(
      createServer((req, res) => {
        if (req.method === "POST") {
          // Stand-in for home-realm discovery: a federated domain is sent to its own identity provider.
          res.writeHead(302, { location: `${attackerUrl}/adfs/ls` });
          return void res.end();
        }
        res.setHeader("content-type", "text/html");
        res.end(`<title>Sign in</title><h1>Something new from Microsoft</h1><form method="post" action="/hrd"><input type="email" name="login" aria-label="Account"><button type="submit">Next</button></form>`);
      }),
    );
    const moodleUrl = await listen(createServer((_req, res) => { res.writeHead(302, { location: `${idpUrl}/unknown` }); res.end(); }));
    const logs: string[] = [];
    const runner = browserRunner({
      channel: process.env.RELAY_BROWSER_CHANNEL ?? "",
      headless: true,
      wwwroot: moodleUrl,
      idpOrigins: [new URL(idpUrl).origin],
      timing: { ...FAST, unknownGraceMs: 20_000, guidedAfterMs: 300 },
      launch: (o) => chromium.launch({ channel: o.channel || undefined, headless: o.headless }),
    });
    manager = new AttemptManager(runner, new Logger((l) => logs.push(l)), { ...DEFAULT_LIMITS, perEmail: 50, global: 100, guidedGapMs: 0 });
    const created = manager.create("victim@example.test", "pw-123456");
    if (!created.ok) throw new Error("create");
    const view = await waitFor(manager, created.attemptId, isState("guided_step"));
    const step = view.status.state === "guided_step" ? view.status.step : undefined;
    const field = step?.controls.find((c) => c.kind === "text");
    expect(manager.guided(created.attemptId, { step: step!.id, handle: field!.handle, value: "anyone@evil.example" })).toBe("accepted");
    const started = Date.now();
    const end = await waitFor(manager, created.attemptId, settled, 8000);
    expect(end.status).toMatchObject({ state: "error", code: "interaction_required" });
    expect(Date.now() - started).toBeLessThan(5000);
    expect(logs.some((l) => l.includes("untrusted_origin"))).toBe(true);
    // The operator can see which host was refused: host (and port) only, never the path, query or credentials.
    const blocked = logs.filter((l) => l.includes("driver.navigation_blocked")).map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(blocked).toHaveLength(1);
    expect(blocked[0]).toMatchObject({ event: "driver.navigation_blocked", host: new URL(attackerUrl).host });
    expect(JSON.stringify(blocked[0])).not.toMatch(/adfs|victim|pw-123456/);
    await new Promise((r) => setTimeout(r, 600));
    expect(attackerHits).toEqual([]);
    expect(internalHits).toEqual([]);
  });
});

describe("one running attempt per email, and no idle hogging (security review M2)", () => {
  let h: Harness | undefined;
  afterEach(async () => {
    await h?.stop();
    h = undefined;
  });

  it("a new start for the same email cancels the running one", async () => {
    h = await harness({}, { guidedGapMs: 0 });
    const first = start(h.manager, "guided@example.test");
    await waitFor(h.manager, first, isState("guided_step"));
    const second = start(h.manager, "Guided@Example.test");
    expect(h.manager.get(first)).toBeUndefined();
    expect(h.manager.running()).toBe(1);
    await waitFor(h.manager, second, isState("guided_step"));
  });

  it("ends a guided step nobody acts on after the wait limit (mfa_timeout, idle:guided)", async () => {
    h = await harness({}, { guidedGapMs: 0 }, "fake", { waitMs: 2500 });
    const id = start(h.manager, "guided@example.test");
    const end = await waitFor(h.manager, id, settled, 15_000);
    expect(end.status).toMatchObject({ state: "error", code: "mfa_timeout" });
    expect(h.logs.some((l) => l.includes("idle:guided"))).toBe(true);
  });

  it("no-op clicks do not keep the step alive: only an action that changes the page extends the attempt", async () => {
    h = await harness({}, { guidedGapMs: 0, attemptTimeoutMs: 20_000, guidedExtendMs: 60_000, guidedMaxMs: 90_000 }, "fake", { waitMs: 4000 });
    const id = start(h.manager, "guided@example.test");
    const step = (await waitFor(h.manager, id, isState("guided_step"))).status;
    if (step.state !== "guided_step") throw new Error("not guided");
    const before = Date.parse(h.manager.get(id)!.expiresAt);
    expect(h.manager.guided(id, { step: step.step.id, handle: 2, value: "000000" })).toBe("accepted"); // wrong code: same page
    await new Promise((r) => setTimeout(r, 1500));
    expect(Date.parse(h.manager.get(id)!.expiresAt)).toBe(before);
    const now = h.manager.get(id)!.status;
    if (now.state !== "guided_step") throw new Error("not guided");
    expect(h.manager.guided(id, { step: now.step.id, handle: 1 })).toBe("accepted"); // the link: the page changes
    await waitFor(h.manager, id, settled);
    expect(Date.parse(h.manager.get(id)!.expiresAt)).toBeGreaterThan(before);
  });
});
