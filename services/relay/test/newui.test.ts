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
    const shape = JSON.parse(line) as { picked: { tag: string; classes: string[] }; otherWay: { tag: string; role: string }[] };
    expect(shape.picked).toMatchObject({ tag: "div", classes: ["ext-display-sign"] });
    expect(shape.otherWay[0]).toMatchObject({ tag: "a", role: "button" });
    const fields = JSON.parse(line) as Record<string, unknown>;
    expect(JSON.stringify({ ...fields, t: "", attempt: "" })).not.toMatch(/47|Sign in another way|Approve/);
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

describe("number by shape: only an unambiguous number (S16 follow-ups review)", () => {
  it.each([
    ["approve.step@example.test", "a 'Step 1 of 2' counter and a hidden digit"],
    ["approve.sronly@example.test", "a screen-reader-only digit"],
    ["approve.error@example.test", "an error code in an alert and in an aria-hidden block"],
  ])("%s (%s): the real number", async (email) => {
    h = await harness();
    const id = start(h.manager, email);
    expect((await waitFor(h.manager, id, isState("mfa_number"))).status).toEqual({ state: "mfa_number", number: "47" });
  });

  it.each([
    ["approve.phone@example.test", "a phone suffix inside a sentence"],
    ["approve.countdown@example.test", "a countdown (timer, live region)"],
    ["approve.stepsplit@example.test", "a step counter split over spans, no number cue"],
    ["approve.phoneline@example.test", "a phone suffix on its own line, no number cue"],
    ["approve.errordiv@example.test", "an error code in a plain div, no number cue"],
    ["approve.countdowndiv@example.test", "a countdown in a plain div, no number cue"],
    ["approve.formfooter@example.test", "digits in an unknown footer inside a <form> card, no number cue"],
    ["approve.twonumbers@example.test", "two numbers in the card, with a number cue"],
  ])("%s (%s), no number shown: push wait, and it stays push wait", async (email) => {
    h = await harness();
    const id = start(h.manager, email);
    await waitFor(h.manager, id, isState("push_wait"));
    await new Promise((r) => setTimeout(r, 1200));
    expect(h.manager.get(id)?.status).toEqual({ state: "push_wait" });
    expect(h.logs.some((l) => l.includes('"state":"mfa_number"'))).toBe(false);
  });

  it.each([
    ["approve.outside@example.test", "a stand-alone digit outside <main>, not in the footer"],
    ["approve.opacity@example.test", "a digit under an opacity:0 parent"],
  ])("%s (%s): the real number, the other digit not counted", async (email) => {
    h = await harness();
    const id = start(h.manager, email);
    expect((await waitFor(h.manager, id, isState("mfa_number"))).status).toEqual({ state: "mfa_number", number: "47" });
  });

  it("#idRemoteNGC_DisplaySign (live 2026-10-03) is read by its id, with no cue, no class and another digit beside it", async () => {
    h = await harness();
    const id = start(h.manager, "approve.remotengc@example.test");
    expect((await waitFor(h.manager, id, isState("mfa_number"))).status).toEqual({ state: "mfa_number", number: "47" });
  });

  it.each([
    ["approve.remotengcsr@example.test", "the id also holds a screen-reader-only duplicate (its text is not 1–3 digits)"],
    ["approve.remotengcempty@example.test", "the id is shown but empty"],
  ])("%s (%s): the id is not taken as is, the shape search finds the real number", async (email) => {
    h = await harness();
    const id = start(h.manager, email);
    expect((await waitFor(h.manager, id, isState("mfa_number"))).status).toEqual({ state: "mfa_number", number: "47" });
  });

  it("RELAY_TRACE_PROOFS: no number cue → no pick, and the trace says so (a boolean, never the text)", async () => {
    h = await harness({}, {}, "fake", {}, true);
    const id = start(h.manager, "approve.formfooter@example.test");
    await waitFor(h.manager, id, isState("push_wait"));
    await expect.poll(() => lines(h!, "driver.approve_shape").length).toBe(1);
    const shape = JSON.parse(lines(h, "driver.approve_shape")[0]) as { container: { tag: string }; candidates: unknown[]; picked: unknown; cue: boolean };
    expect(shape).toMatchObject({ container: { tag: "form" }, picked: null, cue: false });
    expect(shape.candidates).toHaveLength(1);
  });

  it("a number that comes and goes (push ↔ number match on one page) does not reset the idle limit", async () => {
    h = await harness({}, {}, "fake", { waitMs: 1500 });
    const id = start(h.manager, "approve.blink@example.test");
    await waitFor(h.manager, id, (v) => v.status.state === "mfa_number" || v.status.state === "push_wait");
    const shown = Date.now();
    const view = await waitFor(h.manager, id, settled, 8000);
    expect(errorOf(view).code).toBe("mfa_timeout");
    expect(Date.now() - shown).toBeLessThan(4000);
  });

  it("a number shown as a heading is read, but never reaches the page trace (all digits masked in titles and headings)", async () => {
    h = await harness();
    const id = start(h.manager, "approve.heading@example.test");
    expect((await waitFor(h.manager, id, isState("mfa_number"))).status).toEqual({ state: "mfa_number", number: "47" });
    // Only the traced texts are checked: timestamps and attempt ids may contain the digits by chance.
    const traced = lines(h, "driver.page").map((l) => JSON.parse(l) as { title?: string; headings?: string[] });
    expect(traced.some((p) => JSON.stringify(p.headings) === JSON.stringify(["Approve sign in", "•••"]))).toBe(true);
    for (const p of traced) expect(JSON.stringify([p.title, p.headings])).not.toMatch(/\d/);
  });

  it("RELAY_TRACE_PROOFS records the container, the candidates and the one picked (structure only)", async () => {
    h = await harness({}, {}, "fake", {}, true);
    const id = start(h.manager, "approve.step@example.test");
    await waitFor(h.manager, id, isState("mfa_number"));
    await expect.poll(() => lines(h!, "driver.approve_shape").length).toBe(1);
    const shape = JSON.parse(lines(h, "driver.approve_shape")[0]) as { container: { tag: string }; candidates: unknown[]; picked: { tag: string; id: string } };
    expect(shape.container).toMatchObject({ tag: "main" });
    expect(shape.candidates).toHaveLength(1);
    expect(shape.picked).toMatchObject({ tag: "div", id: "num", classes: ["ext-display-sign"] });
    expect(shape).toMatchObject({ cue: true });
  });
});

describe("passkey page with only Back (S16 follow-ups review, L1)", () => {
  it("Back → list → pick → passkey again → needs_browser / passkey_loop, exactly one other way", async () => {
    h = await harness();
    const id = start(h.manager, "pk.backleft@example.test");
    expect(errorOf(await waitFor(h.manager, id, settled)).code).toBe("needs_browser");
    expect(h.logs.some((l) => l.includes('"detail":"passkey_loop"'))).toBe(true);
    expect(lines(h, "driver.other_way").map((l) => JSON.parse(l).via)).toEqual(["back"]);
    expect(lines(h, "driver.method")).toHaveLength(1);
  });
});

