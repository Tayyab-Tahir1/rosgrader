import { afterEach, describe, expect, it } from "vitest";
import type { AttemptView } from "../src/attempts";
import { autoPick, LABEL_CHARS, methodTypeOf, relayableOptions } from "../src/methods";
import { harness, type Harness, isState, PASSWORD, settled, start, waitFor } from "./support/harness";

/**
 * S16: the passkey page's "other ways to sign in", Microsoft's method list and the methods behind it, over the
 * synthetic pages (test/pages) in a real headless Chromium.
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

function optionsOf(view: AttemptView) {
  if (view.status.state !== "choose_method") throw new Error(`not choose_method: ${JSON.stringify(view.status)}`);
  return view.status.options;
}

const detailLogged = (x: Harness, detail: string) => x.logs.some((l) => l.includes(`"detail":"${detail}"`));

describe("passkey page → other ways to sign in", () => {
  it("passkey → other ways → method list → choose_method with the relayable options only, masked", async () => {
    h = await harness();
    const id = start(h.manager, "pk.choice@example.test");
    const options = optionsOf(await waitFor(h.manager, id, isState("choose_method")));
    expect(options).toEqual([
      { id: "PhoneAppNotification", type: "push", label: "Approve a request on my Microsoft Authenticator app" },
      { id: "PhoneAppOTP", type: "app_code", label: "Use a verification code" },
      { id: "OneWaySMS", type: "sms", label: "Text •••" },
      { id: "TwoWayVoiceMobile", type: "call", label: "Call •••" },
    ]);
    expect(h.logs.join("\n")).not.toContain("5555");
  });

  it("choose push → number match → approve → token", async () => {
    h = await harness();
    const id = start(h.manager, "pk.choice@example.test");
    await waitFor(h.manager, id, isState("choose_method"));
    expect(h.manager.choose(id, "PhoneAppNotification").result).toBe("accepted");
    expect((await waitFor(h.manager, id, isState("mfa_number"))).status).toEqual({ state: "mfa_number", number: "47" });
    h.fake.approve();
    expect(h.fake.tokens.get(tokenOf(await waitFor(h.manager, id, settled)))?.id).toBe(7014);
  });

  it("finds the other way by its text when it has no known id", async () => {
    h = await harness();
    const id = start(h.manager, "pk.text@example.test");
    await waitFor(h.manager, id, isState("mfa_number"));
    h.fake.approve();
    expect(tokenOf(await waitFor(h.manager, id, settled))).toBeTruthy();
  });

  it("a single push option is picked automatically: number match", async () => {
    h = await harness();
    const id = start(h.manager, "pk.push@example.test");
    await waitFor(h.manager, id, isState("mfa_number"));
    h.fake.approve();
    expect(tokenOf(await waitFor(h.manager, id, settled))).toBeTruthy();
    expect(h.logs.some((l) => l.includes('"state":"choose_method"'))).toBe(false);
  });

  it("no other way → needs_browser", async () => {
    h = await harness();
    const id = start(h.manager, "passkey@example.test");
    expect(errorOf(await waitFor(h.manager, id, settled)).code).toBe("needs_browser");
    expect(detailLogged(h, "passkey")).toBe(true);
  });

  it("the other way leads back to a passkey page → needs_browser, clicked only once", async () => {
    h = await harness();
    const id = start(h.manager, "pk.loop@example.test");
    expect(errorOf(await waitFor(h.manager, id, settled)).code).toBe("needs_browser");
    expect(detailLogged(h, "passkey_loop")).toBe(true);
    expect(h.logs.filter((l) => l.includes('"driver.other_way"')).length).toBe(1);
  });

  it("only passkey / FIDO options → needs_browser", async () => {
    h = await harness();
    const id = start(h.manager, "pk.fido@example.test");
    expect(errorOf(await waitFor(h.manager, id, settled)).code).toBe("needs_browser");
    expect(detailLogged(h, "no_relayable_method")).toBe(true);
  });
});

describe("loops (S16 follow-ups)", () => {
  it("a pick that leads to a passkey page again → needs_browser / passkey_loop, the other way clicked exactly once", async () => {
    h = await harness();
    const id = start(h.manager, "pk.back@example.test");
    expect(errorOf(await waitFor(h.manager, id, settled)).code).toBe("needs_browser");
    expect(detailLogged(h, "passkey_loop")).toBe(true);
    expect(h.logs.filter((l) => l.includes('"driver.other_way"')).length).toBe(1);
    expect(h.logs.filter((l) => l.includes('"driver.method"')).length).toBe(1);
  });

  it("the method list shown a 4th time: the choice the driver can no longer act on ends the attempt at once, not at the wait limit", async () => {
    h = await harness({}, {}, "fake", { waitMs: 15_000 });
    const id = start(h.manager, "pk.relist@example.test");
    for (let i = 0; i < 3; i++) {
      await waitFor(h.manager, id, isState("choose_method"));
      expect(h.manager.choose(id, "OneWaySMS").result).toBe("accepted");
      await waitFor(h.manager, id, (v) => v.status.state !== "choose_method");
    }
    await waitFor(h.manager, id, isState("choose_method"));
    const asked = Date.now();
    expect(h.manager.choose(id, "OneWaySMS").result).toBe("accepted");
    const view = await waitFor(h.manager, id, settled, 10_000);
    expect(errorOf(view).code).toBe("interaction_required");
    expect(detailLogged(h, "stuck:proof_choice")).toBe(true);
    expect(Date.now() - asked).toBeLessThan(5000);
  });
});

describe("a choice sent while the list is being re-rendered (S16 follow-ups review, M2)", () => {
  it("the list comes back: choose_method is offered again, and a pick then goes through", async () => {
    h = await harness();
    const id = start(h.manager, "pk.relistgap@example.test");
    await waitFor(h.manager, id, isState("choose_method"));
    // The list leaves by itself after 1 s for an unknown page held 1.2 s: send the pick during that gap.
    await expect.poll(() => h!.logs.some((l) => l.includes('"event":"driver.page"') && l.includes('"kind":"unknown"') && l.includes("One moment")), { timeout: 5000 }).toBe(true);
    expect(h.manager.choose(id, "OneWaySMS").result).toBe("accepted");
    await expect.poll(() => h!.logs.some((l) => l.includes('"why":"stale"')), { timeout: 5000 }).toBe(true);
    await waitFor(h.manager, id, isState("choose_method"), 8000);
    expect(h.manager.choose(id, "OneWaySMS").result).toBe("accepted");
    expect((await waitFor(h.manager, id, isState("totp_required"))).status).toMatchObject({ via: "sms" });
  });
});

describe("remembered method (preferredMethod)", () => {
  it("picks the remembered type when it is offered", async () => {
    h = await harness();
    const id = start(h.manager, "pk.choice@example.test", PASSWORD, "sms");
    const view = await waitFor(h.manager, id, isState("totp_required"));
    expect(view.status).toEqual({ state: "totp_required", retry: false, via: "sms" });
  });

  it("shows the chooser when the remembered type is not offered", async () => {
    h = await harness();
    const id = start(h.manager, "choice@example.test", PASSWORD, "call");
    expect(optionsOf(await waitFor(h.manager, id, isState("choose_method"))).map((o) => o.type)).toEqual(["push", "app_code"]);
  });

  it("ignores a preferredMethod that is not a known type", async () => {
    h = await harness();
    const id = start(h.manager, "choice@example.test", PASSWORD, "PhoneAppNotification");
    await waitFor(h.manager, id, isState("choose_method"));
  });
});

describe("methods", () => {
  it("SMS: asks for the texted code, then signs in", async () => {
    h = await harness();
    const id = start(h.manager, "pk.sms@example.test");
    expect((await waitFor(h.manager, id, isState("totp_required"))).status).toEqual({ state: "totp_required", retry: false, via: "sms" });
    expect(h.manager.submitTotp(id, "123456")).toBe("accepted");
    expect(tokenOf(await waitFor(h.manager, id, settled))).toBeTruthy();
  });

  it("app code chosen from the list: totp_required via app", async () => {
    h = await harness();
    const id = start(h.manager, "pk.choice@example.test");
    await waitFor(h.manager, id, isState("choose_method"));
    expect(h.manager.choose(id, "PhoneAppOTP").result).toBe("accepted");
    expect((await waitFor(h.manager, id, isState("totp_required"))).status).toEqual({ state: "totp_required", retry: false, via: "app" });
  });

  it("call: waits for the answered call, then signs in", async () => {
    h = await harness();
    const id = start(h.manager, "pk.call@example.test");
    await waitFor(h.manager, id, isState("call_wait"));
    h.fake.approve();
    expect(tokenOf(await waitFor(h.manager, id, settled))).toBeTruthy();
  });

  it("call not answered → mfa_timeout", async () => {
    h = await harness();
    const id = start(h.manager, "pk.call@example.test");
    await waitFor(h.manager, id, isState("call_wait"));
    h.fake.settle("timeout");
    expect(errorOf(await waitFor(h.manager, id, settled)).code).toBe("mfa_timeout");
  });

  it("passwordless Authenticator: number match right after the email, the password is never typed", async () => {
    h = await harness();
    const id = start(h.manager, "passwordless@example.test");
    await waitFor(h.manager, id, isState("mfa_number"));
    h.fake.approve();
    expect(tokenOf(await waitFor(h.manager, id, settled))).toBeTruthy();
    expect(h.fake.passwordsAccepted).toBe(0);
  });
});

describe("choose command", () => {
  it("a forged id is refused and traced; the chooser stays", async () => {
    h = await harness();
    const id = start(h.manager, "pk.choice@example.test");
    await waitFor(h.manager, id, isState("choose_method"));
    for (const forged of ["FidoKey", "Passkey", '"] , *', 42, undefined, "#0"]) expect(h.manager.choose(id, forged).result).toBe("invalid");
    expect(h.manager.get(id)?.status.state).toBe("choose_method");
    expect(h.logs.filter((l) => l.includes("attempt.choose_refused")).length).toBe(6);
    expect(h.manager.choose(id, "PhoneAppOTP")).toEqual({ result: "accepted", type: "app_code" });
    expect(h.manager.choose(id, "PhoneAppOTP").result).toBe("not_waiting");
  });

  it("not waiting for a choice → not_waiting; unknown attempt → not_found", async () => {
    h = await harness();
    const id = start(h.manager, "number@example.test");
    await waitFor(h.manager, id, isState("mfa_number"));
    expect(h.manager.choose(id, "PhoneAppOTP").result).toBe("not_waiting");
    expect(h.manager.choose("nope", "PhoneAppOTP").result).toBe("not_found");
  });

  it("an unanswered chooser ends as mfa_timeout after the wait limit", async () => {
    h = await harness({}, {}, "fake", { waitMs: 1200 });
    const id = start(h.manager, "pk.choice@example.test");
    await waitFor(h.manager, id, isState("choose_method"));
    expect(errorOf(await waitFor(h.manager, id, settled)).code).toBe("mfa_timeout");
  });
});

describe("RELAY_TRACE_PROOFS", () => {
  it("traces only the structure of the other-way link and the proof list, never their text", async () => {
    h = await harness({}, {}, "fake", {}, true);
    const id = start(h.manager, "pk.choice@example.test");
    await waitFor(h.manager, id, isState("choose_method"));
    const traces = h.logs.filter((l) => l.includes("driver.other_way_shape") || l.includes("driver.proofs_shape"));
    expect(traces).toHaveLength(2);
    const joined = traces.join("\n");
    expect(joined).toContain('"dataValue":"OneWaySMS"');
    expect(joined).toContain('"id":"signInAnotherWay"');
    expect(joined).toContain('"id":"idDiv_SAOTCS_Proofs"');
    expect(joined).not.toMatch(/Text|Call|Approve|verification|Other ways|5555|security key/);
  });

  it("is off by default", async () => {
    h = await harness();
    const id = start(h.manager, "pk.choice@example.test");
    await waitFor(h.manager, id, isState("choose_method"));
    expect(h.logs.some((l) => l.includes("_shape"))).toBe(false);
  });
});

describe("option rules", () => {
  it("maps Microsoft data-values to method types", () => {
    expect(["PhoneAppNotification", "PhoneAppOTP", "OneWaySMS", "TwoWayVoiceMobile", "TwoWayVoiceOffice", "FidoKey", ""].map(methodTypeOf)).toEqual([
      "push",
      "app_code",
      "sms",
      "call",
      "call",
      "other",
      "other",
    ]);
  });

  it("caps and masks labels; drops device-bound and unknown options; ids are data-values", () => {
    const long = `Text ${"+372 5555 1234 ".repeat(3)}${"x".repeat(200)}`;
    const options = relayableOptions([
      { dataValue: "OneWaySMS", label: long },
      { dataValue: "PhoneAppOTP", label: "Use a code from synthetic.user@example.test" },
      { dataValue: "PhoneAppNotification", label: "Use a passkey in Authenticator" },
      { dataValue: "WindowsHello", label: "Windows Hello" },
      { dataValue: "", label: "Something new" },
    ]);
    expect(options.map((o) => o.id)).toEqual(["OneWaySMS", "PhoneAppOTP"]);
    expect(options[0].label.length).toBeLessThanOrEqual(LABEL_CHARS);
    expect(options[0].label).not.toMatch(/\d{3}/);
    expect(options[1].label).toBe("Use a code from •••");
  });

  it("auto-picks the remembered type, else the only option, else nothing", () => {
    const push = { id: "PhoneAppNotification", type: "push", label: "a" } as const;
    const sms = { id: "OneWaySMS", type: "sms", label: "b" } as const;
    expect(autoPick([push, sms], "sms")).toBe(sms);
    expect(autoPick([push, sms], "call")).toBeUndefined();
    expect(autoPick([push], "call")).toBe(push);
    expect(autoPick([push, sms], undefined)).toBeUndefined();
  });
});
