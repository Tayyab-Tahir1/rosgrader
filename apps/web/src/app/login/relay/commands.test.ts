import { describe, expect, it, vi } from "vitest";

vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ value: "sealed" }) }) }));
vi.mock("@/lib/auth/uniid/config", () => ({ loginMode: () => "relay" }));
vi.mock("@/lib/auth/invites", () => ({ baseUrl: () => "http://localhost:3000" }));
vi.mock("@/lib/auth/origin", () => ({ isSameOrigin: () => true }));
vi.mock("@/lib/auth/uniid/attempt-cookie", () => ({ attemptCookieName: () => "rg_uniid", openAttempt: () => ({ attemptId: "att1", email: "a@example.test" }) }));
vi.mock("@/lib/auth/uniid/relay-provider", () => ({ UniIdRelayProvider: { fromEnv: () => ({}) } }));

const { forwardCommand } = await import("./commands");

const request = () => new Request("http://localhost:3000/login/relay/choose", { method: "POST", body: "{}", headers: { "content-type": "application/json" } });

describe("forwardCommand", () => {
  it("maps a known relay result to its status", async () => {
    const response = await forwardCommand(request(), async () => "accepted");
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ result: "accepted" });
  });

  it.each(["toString", "constructor", "__proto__", "hasOwnProperty", "weird"])("reads an unexpected relay result (%s) as unavailable, never a 500", async (sent) => {
    const response = await forwardCommand(request(), async () => sent as never);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ result: "unavailable" });
  });
});
