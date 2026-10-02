import { createServer } from "node:net";
import { chromium } from "playwright-core";
import { afterEach, describe, expect, it } from "vitest";
import type { AttemptView } from "../src/attempts";
import { navigationFailure } from "../src/driver";
import { harness, type Harness, isState, PASSWORD, settled, start, waitFor } from "./support/harness";

/**
 * State machine over the synthetic Microsoft / Moodle pages (test/pages), driven by a real headless Chromium.
 * Each test name is referenced from the coverage table in the PR description.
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

function errorOf(view: AttemptView): string {
  if (view.status.state !== "error") throw new Error(`not an error: ${JSON.stringify(view.status)}`);
  return view.status.code;
}

async function allBrowsersClosed(x: Harness): Promise<void> {
  await expect.poll(() => x.browsers.every((b) => !b.isConnected()), { timeout: 5000 }).toBe(true);
}

describe("happy paths", () => {
  it("number match: shows the number, then returns a verified token", async () => {
    h = await harness();
    const id = start(h.manager, "number@example.test");
    const shown = await waitFor(h.manager, id, isState("mfa_number"));
    expect(shown.status).toEqual({ state: "mfa_number", number: "47" });
    h.fake.approve("number@example.test");
    const done = await waitFor(h.manager, id, settled);
    const token = tokenOf(done);
    expect(h.fake.tokens.get(token)?.id).toBe(7001);
    expect(done.status).toHaveProperty("privateToken");
    expect(h.manager.get(id)?.status).toEqual({ state: "done", consumed: true });
    await allBrowsersClosed(h);
  });

  it("push approve: waits for approval, then returns a token", async () => {
    h = await harness();
    const id = start(h.manager, "push@example.test");
    await waitFor(h.manager, id, isState("push_wait"));
    h.fake.approve();
    expect(h.fake.tokens.get(tokenOf(await waitFor(h.manager, id, settled)))?.username).toBe("synthetic2");
  });

  it("totp: asks for a code, re-asks after a wrong one, accepts the right one", async () => {
    h = await harness();
    const id = start(h.manager, "totp@example.test");
    expect((await waitFor(h.manager, id, isState("totp_required"))).status).toEqual({ state: "totp_required", retry: false, via: "app" });
    expect(h.manager.submitTotp(id, "12")).toBe("invalid");
    expect(h.manager.submitTotp(id, "000000")).toBe("accepted");
    expect(h.manager.submitTotp(id, "000000")).toBe("not_waiting");
    const retry = await waitFor(h.manager, id, (v) => v.status.state === "totp_required" && v.status.retry);
    expect(retry.status).toEqual({ state: "totp_required", retry: true, via: "app" });
    expect(h.manager.submitTotp(id, "123456")).toBe("accepted");
    expect(h.fake.tokens.has(tokenOf(await waitFor(h.manager, id, settled)))).toBe(true);
  });

  it("totp: three wrong codes end the attempt as mfa_denied", async () => {
    h = await harness();
    const id = start(h.manager, "totp@example.test");
    for (let i = 0; i < 3; i++) {
      await waitFor(h.manager, id, (v) => v.status.state === "totp_required" || settled(v));
      expect(h.manager.submitTotp(id, "999999")).toBe("accepted");
      await waitFor(h.manager, id, (v) => (v.status.state === "totp_required" && v.status.retry) || settled(v));
    }
    expect(errorOf(await waitFor(h.manager, id, settled))).toBe("mfa_denied");
  });

  it("proof choice: the user picks the Authenticator notification when Microsoft asks how to verify (S16)", async () => {
    h = await harness();
    const id = start(h.manager, "choice@example.test");
    await waitFor(h.manager, id, isState("choose_method"));
    expect(h.manager.choose(id, "PhoneAppNotification").result).toBe("accepted");
    await waitFor(h.manager, id, isState("push_wait"));
    h.fake.approve();
    expect(tokenOf(await waitFor(h.manager, id, settled))).toBeTruthy();
  });

  it("use-code: switches from number match to a verification code", async () => {
    h = await harness();
    const id = start(h.manager, "number@example.test");
    await waitFor(h.manager, id, isState("mfa_number"));
    expect(h.manager.useCode(id)).toBe("accepted");
    await waitFor(h.manager, id, isState("totp_required"));
    expect(h.manager.submitTotp(id, "123456")).toBe("accepted");
    expect(tokenOf(await waitFor(h.manager, id, settled))).toBeTruthy();
  });

  it("account picker: chooses 'Use another account' and continues", async () => {
    h = await harness({ picker: true });
    const id = start(h.manager, "none@example.test");
    expect(tokenOf(await waitFor(h.manager, id, settled))).toBeTruthy();
  });

  it("stay signed in: answers No and continues to Moodle", async () => {
    h = await harness();
    const id = start(h.manager, "none@example.test");
    expect(tokenOf(await waitFor(h.manager, id, settled))).toBeTruthy();
    expect(h.logs.some((l) => l.includes('"kind":"kmsi"'))).toBe(true);
  });

  it("launch page variant: reads the token from the #launchapp link", async () => {
    h = await harness({ launch: "html" });
    const id = start(h.manager, "none@example.test");
    expect(h.fake.tokens.has(tokenOf(await waitFor(h.manager, id, settled)))).toBe(true);
  });
});

describe("typed errors", () => {
  it("wrong password → bad_credentials", async () => {
    h = await harness();
    const id = start(h.manager, "push@example.test", "not-the-password");
    expect(errorOf(await waitFor(h.manager, id, settled))).toBe("bad_credentials");
    await allBrowsersClosed(h);
  });

  it("unknown account → bad_credentials", async () => {
    h = await harness();
    const id = start(h.manager, "nobody@example.test");
    expect(errorOf(await waitFor(h.manager, id, settled))).toBe("bad_credentials");
  });

  it("request denied in Authenticator → mfa_denied", async () => {
    h = await harness();
    const id = start(h.manager, "push@example.test");
    await waitFor(h.manager, id, isState("push_wait"));
    h.fake.settle("denied");
    expect(errorOf(await waitFor(h.manager, id, settled))).toBe("mfa_denied");
  });

  it("Authenticator not answered → mfa_timeout", async () => {
    h = await harness();
    const id = start(h.manager, "number@example.test");
    await waitFor(h.manager, id, isState("mfa_number"));
    h.fake.settle("timeout");
    expect(errorOf(await waitFor(h.manager, id, settled))).toBe("mfa_timeout");
  });

  it("only unsupported verification methods → needs_browser (S16: nothing relayable is left)", async () => {
    h = await harness();
    const id = start(h.manager, "fido@example.test");
    expect(errorOf(await waitFor(h.manager, id, settled))).toBe("needs_browser");
  });

  it.each([
    ["proofup@example.test", "More information required"],
    ["blocked@example.test", "conditional access / blocked"],
    ["aadsts@example.test", "AADSTS error page"],
  ])("%s (%s) → interaction_required", async (email) => {
    h = await harness();
    const id = start(h.manager, email);
    expect(errorOf(await waitFor(h.manager, id, settled))).toBe("interaction_required");
  });

  it("passkey page (face, fingerprint, PIN or security key) → needs_browser, no page text, browser closed", async () => {
    h = await harness();
    const id = start(h.manager, "passkey@example.test");
    const view = await waitFor(h.manager, id, settled);
    expect(view.status).toEqual({ state: "error", code: "needs_browser", message: "Microsoft asked for a step that only the user's own browser can do." });
    expect(JSON.stringify(view)).not.toMatch(/fingerprint|passkey|SYNTHETIC-CHALLENGE|passkey@example/i);
    expect(h.logs.some((l) => l.includes('"detail":"passkey"'))).toBe(true);
    await allBrowsersClosed(h);
  });

  it("unexpected page → shown to the user as a guided step instead of failing", async () => {
    h = await harness();
    const id = start(h.manager, "unexpected@example.test");
    const view = await waitFor(h.manager, id, isState("guided_step"));
    expect(view.status).toMatchObject({ state: "guided_step", step: { headings: ["A page the relay has never seen"], controls: [] } });
    expect(h.logs.some((l) => l.includes("unexpected_page"))).toBe(false);
  });

  it("IdP on an origin that is not allow-listed → interaction_required, nothing typed", async () => {
    h = await harness({}, {}, "untrusted");
    const id = start(h.manager, "push@example.test");
    expect(errorOf(await waitFor(h.manager, id, settled))).toBe("interaction_required");
    expect(h.logs.some((l) => l.includes("untrusted_origin"))).toBe(true);
    expect(h.fake.passwordsAccepted).toBe(0);
  });

  it("token signed for another site (md5 mismatch) → moodle_error", async () => {
    h = await harness({ launch: "bad_siteid" });
    const id = start(h.manager, "none@example.test");
    expect(errorOf(await waitFor(h.manager, id, settled))).toBe("moodle_error");
    expect(h.logs.some((l) => l.includes("token_site_mismatch"))).toBe(true);
  });

  it("launch.php without a token redirect → moodle_error", async () => {
    h = await harness({ launch: "no_token" });
    const id = start(h.manager, "none@example.test");
    expect(errorOf(await waitFor(h.manager, id, settled))).toBe("moodle_error");
  });

  it("Moodle error page after the IdP → moodle_error", async () => {
    h = await harness({ moodleError: true });
    const id = start(h.manager, "none@example.test");
    expect(errorOf(await waitFor(h.manager, id, settled))).toBe("moodle_error");
  });

  it("attempt timeout → timeout, and the browser is closed", async () => {
    h = await harness({}, { attemptTimeoutMs: 2500 }, "fake", { waitMs: 60_000 });
    const id = start(h.manager, "push@example.test");
    await waitFor(h.manager, id, isState("push_wait"));
    expect(errorOf(await waitFor(h.manager, id, settled))).toBe("timeout");
    await allBrowsersClosed(h);
  });

  it("cancel → attempt forgotten and the browser is closed", async () => {
    h = await harness();
    const id = start(h.manager, "push@example.test");
    await waitFor(h.manager, id, isState("push_wait"));
    expect(h.manager.cancel(id)).toBe(true);
    expect(h.manager.get(id)).toBeUndefined();
    expect(h.manager.cancel(id)).toBe(false);
    await allBrowsersClosed(h);
  });
});

describe("parked attempts (fix round 1, item 4)", () => {
  it("a TOTP page left unanswered ends as mfa_timeout after the wait limit and frees its slot", async () => {
    h = await harness({}, { maxConcurrent: 1 }, "fake", { waitMs: 2000 });
    const id = start(h.manager, "totp@example.test");
    await waitFor(h.manager, id, isState("totp_required"));
    expect(h.manager.create("push@example.test", PASSWORD)).toMatchObject({ ok: false, code: "busy" });
    const view = await waitFor(h.manager, id, settled, 10_000);
    expect(errorOf(view)).toBe("mfa_timeout");
    expect(h.logs.some((l) => l.includes("idle:totp"))).toBe(true);
    await expect.poll(() => h!.manager.running()).toBe(0);
    expect(h.manager.create("push@example.test", PASSWORD).ok).toBe(true);
  });

  it("an unanswered push ends after the wait limit, well before the attempt limit", async () => {
    h = await harness({}, { attemptTimeoutMs: 120_000 }, "fake", { waitMs: 2000 });
    const id = start(h.manager, "push@example.test");
    await waitFor(h.manager, id, isState("push_wait"));
    expect(errorOf(await waitFor(h.manager, id, settled, 10_000))).toBe("mfa_timeout");
  });
});

describe("credentials hygiene", () => {
  it("the password never appears in logs or attempt state (logger spied across every outcome)", async () => {
    h = await harness({ autoApproveMs: 200 });
    const outcomes = [
      start(h.manager, "push@example.test"),
      start(h.manager, "number@example.test"),
    ];
    for (const id of outcomes) await waitFor(h.manager, id, settled);
    const wrong = start(h.manager, "push@example.test", `${PASSWORD}-wrong`);
    const views = [JSON.stringify(await waitFor(h.manager, wrong, settled))];
    const blocked = start(h.manager, "blocked@example.test");
    views.push(JSON.stringify(await waitFor(h.manager, blocked, settled)));
    expect(h.fake.passwordsAccepted).toBeGreaterThanOrEqual(3);
    expect(h.logs.length).toBeGreaterThan(10);
    const everything = [...h.logs, ...views].join("\n");
    expect(everything).not.toContain(PASSWORD);
    expect(everything).not.toContain("Pa55word");
  });
});

describe("navigationFailure: what the log learns about a failed first navigation", () => {
  it("extracts only the net::ERR code, never the URL (which could carry a token or a query)", () => {
    const error = new Error("page.goto: net::ERR_INTERNET_DISCONNECTED at https://moodle.example.test/auth/oidc/?token=SECRET&x=1\nCall log:\n  - navigating");
    expect(navigationFailure(error)).toBe("moodle_unreachable (net::ERR_INTERNET_DISCONNECTED)");
  });

  it("names a navigation timeout", () => {
    const error = new Error("page.goto: Timeout 20000ms exceeded.");
    error.name = "TimeoutError";
    expect(navigationFailure(error)).toBe("moodle_unreachable (timeout)");
  });

  it("falls back to the bare tag for anything else, without echoing the message", () => {
    expect(navigationFailure(new Error("something with a password=hunter2"))).toBe("moodle_unreachable");
    expect(navigationFailure("not an error")).toBe("moodle_unreachable");
  });

  it("reports the real Chromium error for a closed port", async () => {
    const free = await new Promise<number>((resolve) => {
      const srv = createServer();
      srv.listen(0, "127.0.0.1", () => {
        const { port } = srv.address() as { port: number };
        srv.close(() => resolve(port));
      });
    });
    const browser = await chromium.launch({ channel: process.env.RELAY_BROWSER_CHANNEL || undefined, headless: true });
    try {
      const page = await browser.newPage();
      const failure = await page.goto(`http://127.0.0.1:${free}/auth/oidc/?token=SECRET`).then(
        () => "navigated",
        (error: unknown) => navigationFailure(error),
      );
      expect(failure).toBe("moodle_unreachable (net::ERR_CONNECTION_REFUSED)");
      expect(failure).not.toContain("SECRET");
    } finally {
      await browser.close();
    }
  });
});

describe("combined email + password first page (live fix 2)", () => {
  it("fills the email and the password on one page, then continues", async () => {
    h = await harness({ loginPage: "combined" });
    const id = start(h.manager, "none@example.test");
    expect(h.fake.tokens.has(tokenOf(await waitFor(h.manager, id, settled)))).toBe(true);
    expect(h.fake.passwordsAccepted).toBe(1);
  });

  it("logs the page kind with the ids of the visible inputs, never their values", async () => {
    h = await harness({ loginPage: "combined" });
    const id = start(h.manager, "none@example.test");
    await waitFor(h.manager, id, settled);
    const first = h.logs.find((l) => l.includes("driver.page") && l.includes('"kind":"email"'));
    expect(first).toBeDefined();
    expect(first).toContain('"inputs":["i0116","i0118","idSIButton9"]');
    expect(h.logs.join("\n")).not.toContain(PASSWORD);
  });

  it("wrong password on the combined page → bad_credentials", async () => {
    h = await harness({ loginPage: "combined" });
    const id = start(h.manager, "none@example.test", "not-the-password");
    expect(errorOf(await waitFor(h.manager, id, settled))).toBe("bad_credentials");
  });

  it("unknown account on the combined page → bad_credentials", async () => {
    h = await harness({ loginPage: "combined" });
    const id = start(h.manager, "nobody@example.test");
    expect(errorOf(await waitFor(h.manager, id, settled))).toBe("bad_credentials");
  });

  it("password box visible but disabled: sends the email first, the password on the next page", async () => {
    h = await harness({ loginPage: "combined-locked" });
    const id = start(h.manager, "none@example.test");
    expect(h.fake.tokens.has(tokenOf(await waitFor(h.manager, id, settled)))).toBe(true);
    expect(h.fake.passwordsAccepted).toBe(1);
  });

  it("the separate email and password pages still log only the inputs each page shows", async () => {
    h = await harness();
    const id = start(h.manager, "none@example.test");
    await waitFor(h.manager, id, settled);
    expect(h.logs.some((l) => l.includes('"kind":"email"') && l.includes('"inputs":["i0116","idSIButton9"]'))).toBe(true);
    expect(h.logs.some((l) => l.includes('"kind":"password"') && l.includes('"inputs":["i0118","idSIButton9"]'))).toBe(true);
  });
});

describe("page diagnostics (live finding: unknown Microsoft page)", () => {
  it("logs title, headings, control labels and input ids/types of an unrecognised page, masked, never values", async () => {
    h = await harness();
    const id = start(h.manager, "guided@example.test");
    await waitFor(h.manager, id, isState("guided_step"));
    const line = h.logs.find((l) => l.includes("driver.page") && l.includes('"kind":"unknown"') && l.includes("Confirm it"));
    expect(line).toBeDefined();
    const entry = JSON.parse(line as string) as Record<string, unknown>;
    expect(entry.title).toBe("Help us keep your account secure •••");
    expect(entry.headings).toEqual(["Confirm it's you, •••", "We sent a code to ••• (ref •••)"]);
    expect(entry.actions).toEqual(["Text •••", "Use a different method", "Help centre", "Verify"]);
    expect(entry.inputs).toEqual(["idTxtBx_Custom_Code", "idPwdProbe", "idSubmit_Custom"]);
    expect(entry.inputTypes).toEqual(["tel", "password", "submit"]);
    const all = h.logs.join("\n");
    for (const secret of ["SECRET-PASSWORD-2", "synthetic.person", "5555 1234", "482913", PASSWORD]) {
      expect(all).not.toContain(secret);
    }
  });

  it("logs a recognised page's text once per change, not once per poll", async () => {
    h = await harness();
    const id = start(h.manager, "push@example.test");
    await waitFor(h.manager, id, isState("push_wait"));
    await new Promise((r) => setTimeout(r, 400));
    const pushLines = h.logs.filter((l) => l.includes("driver.page") && l.includes('"kind":"push"'));
    expect(pushLines).toHaveLength(1);
  });
});
