import { describe, expect, it, vi } from "vitest";
import type { PendingAttempt } from "./attempt-cookie";
import { handoffIfNeeded } from "./handoff";
import type { UniIdProgress } from "./relay-provider";

const PENDING: PendingAttempt = { attemptId: "att-1", email: "relay.passkey@example.test", invite: "i".repeat(43), next: "/queue/4" };
const STEP = { id: 1, title: "Sign in", headings: ["Use your face, fingerprint, PIN or security key"], actions: [], controls: [], screenshot: null };

function provider() {
  return { cancel: vi.fn(async () => undefined) };
}

const TRIGGERS: [string, UniIdProgress][] = [
  ["a passkey page (needs_browser)", { state: "failed", code: "needs_browser" }],
  ["unsupported_mfa", { state: "failed", code: "unsupported_mfa" }],
  ["interaction_required", { state: "failed", code: "interaction_required" }],
  ["a guided step", { state: "guided_step", step: STEP }],
];

describe("relay → Microsoft hand-off", () => {
  it.each(TRIGGERS)("%s cancels the relay attempt and hands off with login_hint, invite and next", async (_label, progress) => {
    const relay = provider();
    const view = await handoffIfNeeded(relay, PENDING, progress, { microsoft: true, guided: false });
    expect(view).toEqual({ state: "handoff", loginHint: "relay.passkey@example.test", invite: PENDING.invite, next: "/queue/4" });
    expect(relay.cancel).toHaveBeenCalledWith("att-1");
  });

  it("carries no page text and no screenshot", async () => {
    const view = await handoffIfNeeded(provider(), PENDING, { state: "guided_step", step: { ...STEP, screenshot: "iVBOR" } }, { microsoft: true, guided: false });
    expect(JSON.stringify(view)).not.toMatch(/iVBOR|fingerprint/);
  });

  it("without Microsoft sign-in, falls back to today's behaviour: the guided step, then the existing message", async () => {
    for (const [, progress] of TRIGGERS) {
      const relay = provider();
      expect(await handoffIfNeeded(relay, PENDING, progress, { microsoft: false, guided: true })).toBeNull();
      expect(relay.cancel).not.toHaveBeenCalled();
    }
  });

  it("an admin who turned the guided step on keeps it, while relay failures still hand off", async () => {
    expect(await handoffIfNeeded(provider(), PENDING, { state: "guided_step", step: STEP }, { microsoft: true, guided: true })).toBeNull();
    expect(await handoffIfNeeded(provider(), PENDING, { state: "failed", code: "needs_browser" }, { microsoft: true, guided: true })).toMatchObject({ state: "handoff" });
  });

  it.each<[string, UniIdProgress]>([
    ["a wrong password", { state: "failed", code: "bad_credentials" }],
    ["number match", { state: "mfa_number", number: "62" }],
    ["push", { state: "push_wait" }],
    ["code entry", { state: "totp_required", retry: false, via: "app" }],
    ["a timeout", { state: "failed", code: "mfa_timeout" }],
  ])("%s is never handed off", async (_label, progress) => {
    expect(await handoffIfNeeded(provider(), PENDING, progress, { microsoft: true, guided: false })).toBeNull();
  });
});
