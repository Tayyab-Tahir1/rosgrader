import { afterEach, describe, expect, it } from "vitest";
import type { AttemptView } from "../src/attempts";
import { harness, type Harness, isState, settled, start, waitFor } from "./support/harness";

/**
 * Pages seen in the live check of 2026-10-02 (v0.11.0, structure only): Microsoft's new-UI "Approve sign in" page with
 * an unlabelled number and "Sign in another way", and a passkey page whose only way on is Back. Synthetic replicas in
 * test/pages (ms-approve.html, ms-passkey.html).
 */

let h: Harness | undefined;
afterEach(async () => {
  await h?.stop();
  h = undefined;
});

function tokenOf(view: AttemptView): string {
  if (view.status.state !== "done" || !("token" in view.status)) throw new Error(`not done: ${JSON.stringify(view.status)}`);
  return view.status.token;
}

function errorOf(view: AttemptView): { code: string } {
  if (view.status.state !== "error") throw new Error(`not an error: ${JSON.stringify(view.status)}`);
  return view.status;
}

const lines = (x: Harness, event: string) => x.logs.filter((l) => l.includes(`"event":"${event}"`));

describe('new-UI "Approve sign in" page', () => {
  it("with a number (no known id): number match, then a token", async () => {
    h = await harness();
    const id = start(h.manager, "newui.number@example.test");
    expect((await waitFor(h.manager, id, isState("mfa_number"))).status).toEqual({ state: "mfa_number", number: "47" });
    h.fake.approve();
    expect(tokenOf(await waitFor(h.manager, id, settled))).toBeTruthy();
  });

  it("without a number: push wait (the footer's digits are not taken for a number)", async () => {
    h = await harness();
    const id = start(h.manager, "newui.push@example.test");
    await waitFor(h.manager, id, isState("push_wait"));
    h.fake.approve();
    expect(tokenOf(await waitFor(h.manager, id, settled))).toBeTruthy();
  });

  it("'Use a verification code instead' takes 'Sign in another way' (a role=button link without an id)", async () => {
    h = await harness();
    const id = start(h.manager, "newui.number@example.test");
    await waitFor(h.manager, id, isState("mfa_number"));
    expect(h.manager.useCode(id)).toBe("accepted");
    await waitFor(h.manager, id, isState("totp_required"));
    expect(h.manager.submitTotp(id, "123456")).toBe("accepted");
    expect(tokenOf(await waitFor(h.manager, id, settled))).toBeTruthy();
  });

  it("RELAY_TRACE_PROOFS: traces the number's and the other way's structure once, never the digits or texts", async () => {
    h = await harness({}, {}, "fake", {}, true);
    const id = start(h.manager, "newui.number@example.test");
    await waitFor(h.manager, id, isState("mfa_number"));
    await expect.poll(() => lines(h!, "driver.approve_shape").length).toBe(1);
    const [line] = lines(h, "driver.approve_shape");
    const shape = JSON.parse(line) as { digits: { tag: string; classes: string[] }[]; otherWay: { tag: string; role: string }[] };
    expect(shape.digits[0]).toMatchObject({ tag: "div", classes: ["ext-display-sign"] });
    expect(shape.otherWay[0]).toMatchObject({ tag: "a", role: "button" });
    expect(line).not.toMatch(/47|Sign in another way|Approve/);
  });
});

describe("passkey page, new UI", () => {
  it.each([
    ["pk.newui@example.test", "an <a role=button> 'Sign in another way'"],
    ["pk.newuibutton@example.test", "a <button> 'Sign in another way'"],
  ])("%s: the other way is found by its text (%s)", async (email) => {
    h = await harness();
    const id = start(h.manager, email);
    await waitFor(h.manager, id, isState("mfa_number"));
    h.fake.approve();
    expect(tokenOf(await waitFor(h.manager, id, settled))).toBeTruthy();
  });

  it.each([
    ["pk.backid@example.test", "#idBtn_Back"],
    ["pk.backtext@example.test", "a button reading 'Back'"],
  ])("%s: no other way, Back (%s) is clicked once and leads to the methods", async (email) => {
    h = await harness();
    const id = start(h.manager, email);
    await waitFor(h.manager, id, isState("mfa_number"));
    expect(lines(h, "driver.other_way").map((l) => JSON.parse(l).via)).toEqual(["back"]);
    expect(lines(h, "driver.after_other_way").map((l) => JSON.parse(l))).toEqual([expect.objectContaining({ via: "back", kind: "proof_choice" })]);
    h.fake.approve();
    expect(tokenOf(await waitFor(h.manager, id, settled))).toBeTruthy();
  });

  it("Back leads to a passkey page again → needs_browser / passkey_loop, Back clicked once", async () => {
    h = await harness();
    const id = start(h.manager, "pk.backloop@example.test");
    expect(errorOf(await waitFor(h.manager, id, settled)).code).toBe("needs_browser");
    expect(h.logs.some((l) => l.includes('"detail":"passkey_loop"'))).toBe(true);
    expect(lines(h, "driver.other_way")).toHaveLength(1);
  });
});
