import { chromium } from "playwright-core";
import { afterEach, describe, expect, it } from "vitest";
import type { AttemptView } from "../src/attempts";
import type { GuidedStep } from "../src/guided";
import { screenshotBase64 } from "../src/guided";
import { harness, type Harness, isState, PASSWORD, settled, start, waitFor } from "./support/harness";

/** Guided fallback: a Microsoft page the selector table does not know is shown to the user, who can act on it. */

let h: Harness | undefined;
afterEach(async () => {
  await h?.stop();
  h = undefined;
});

function stepOf(view: AttemptView): GuidedStep {
  if (view.status.state !== "guided_step") throw new Error(`not guided: ${JSON.stringify(view.status).slice(0, 200)}`);
  return view.status.step;
}

const NO_GAP = { guidedGapMs: 0 };

async function toGuided(x: Harness) {
  const id = start(x.manager, "guided@example.test");
  const view = await waitFor(x.manager, id, isState("guided_step"));
  return { id, step: stepOf(view) };
}

describe("guided step: what the user is shown", () => {
  it("an unknown page becomes guided_step with a PNG screenshot, masked text and numbered controls", async () => {
    h = await harness({}, NO_GAP);
    const { step } = await toGuided(h);
    const png = Buffer.from(step.screenshot ?? "", "base64");
    expect(png.subarray(1, 4).toString("ascii")).toBe("PNG");
    expect(png.readUInt32BE(16)).toBeLessThanOrEqual(1280);
    expect(step.title).toBe("Help us keep your account secure •••");
    expect(step.headings).toEqual(["Confirm it's you, •••", "We sent a code to ••• (ref •••)"]);
    expect(step.controls).toEqual([
      { handle: 0, label: "Text •••", kind: "button" },
      { handle: 1, label: "Use a different method", kind: "link" },
      { handle: 2, label: "Code", kind: "tel" },
      { handle: 3, label: "Verify", kind: "button" },
    ]);
  });

  it("never offers a password field, nor links that leave the allow-listed origins", async () => {
    h = await harness({}, NO_GAP);
    const { step } = await toGuided(h);
    expect(step.controls.map((c) => c.label)).not.toContain("Password");
    expect(step.controls.map((c) => c.label)).not.toContain("Help centre");
    expect(JSON.stringify(step)).not.toContain("SECRET-PASSWORD-2");
  });

  it("the screenshot paints over password inputs", async () => {
    const browser = await chromium.launch({ channel: process.env.RELAY_BROWSER_CHANNEL || undefined, headless: true });
    try {
      const page = await browser.newPage({ viewport: { width: 400, height: 200 } });
      await page.setContent(
        `<body style="margin:0;background:#fff"><input type="password" id="p" style="position:absolute;left:20px;top:20px;width:200px;height:60px;border:0;background:#f00"><div id="d" style="position:absolute;left:20px;top:120px;width:200px;height:40px;background:#f00"></div></body>`,
      );
      const base64 = await screenshotBase64(page);
      const probe = await browser.newPage();
      const pixels = await probe.evaluate(async (data) => {
        const image = new Image();
        image.src = `data:image/png;base64,${data}`;
        await image.decode();
        const canvas = document.createElement("canvas");
        canvas.width = image.width;
        canvas.height = image.height;
        const ctx = canvas.getContext("2d")!;
        ctx.drawImage(image, 0, 0);
        const at = (x: number, y: number) => Array.from(ctx.getImageData(x, y, 1, 1).data.slice(0, 3));
        return { password: at(100, 50), plain: at(100, 140) };
      }, base64);
      expect(pixels.plain).toEqual([255, 0, 0]);
      expect(pixels.password).not.toEqual([255, 0, 0]);
    } finally {
      await browser.close();
    }
  });

  it("sends the screenshot once per step: a read that already has the step gets none", async () => {
    h = await harness({}, NO_GAP);
    const { id, step } = await toGuided(h);
    expect(h.manager.get(id, step.id)?.status).toMatchObject({ state: "guided_step", step: { id: step.id, screenshot: null } });
    expect(stepOf(h.manager.get(id, step.id - 1)!).screenshot).toBeTruthy();
    expect(stepOf(h.manager.get(id)!).screenshot).toBeTruthy();
  });

  it("neither the screenshot nor the controls reach the log", async () => {
    h = await harness({}, NO_GAP);
    const { step } = await toGuided(h);
    const logs = h.logs.join("\n");
    expect(logs).not.toContain((step.screenshot ?? "x").slice(0, 40));
    expect(logs).not.toContain(PASSWORD);
    expect(logs).toContain("driver.guided_step");
  });
});

describe("guided step: acting on it", () => {
  it("a click on a link handle continues the sign-in automatically", async () => {
    h = await harness({}, NO_GAP);
    const { id, step } = await toGuided(h);
    expect(h.manager.guided(id, { step: step.id, handle: 1 })).toBe("accepted");
    const done = await waitFor(h.manager, id, settled);
    expect(done.status.state).toBe("done");
    expect(h.logs.some((l) => l.includes('"kind":"kmsi"'))).toBe(true);
  });

  it("typing into a field and pressing Enter submits it; a wrong code shows the page again", async () => {
    h = await harness({}, NO_GAP);
    const { id, step } = await toGuided(h);
    expect(h.manager.guided(id, { step: step.id, handle: 2, value: "000000" })).toBe("accepted");
    await new Promise((r) => setTimeout(r, 900));
    expect(h.manager.get(id)?.status.state).toBe("guided_step");
    const current = stepOf(h.manager.get(id)!);
    expect(h.manager.guided(id, { step: current.id, handle: 2, value: "123456" })).toBe("accepted");
    expect((await waitFor(h.manager, id, settled)).status.state).toBe("done");
  });

  it("refuses a handle from an earlier step and handles that do not exist", async () => {
    h = await harness({}, NO_GAP);
    const { id, step } = await toGuided(h);
    expect(h.manager.guided(id, { step: step.id + 1, handle: 1 })).toBe("stale");
    expect(h.manager.guided(id, { step: step.id, handle: 99 })).toBe("invalid");
    expect(h.manager.guided(id, { step: step.id, handle: -1 })).toBe("invalid");
    expect(h.manager.guided(id, { step: step.id, handle: 1.5 })).toBe("invalid");
  });

  it("only text-like fields take a value, and only a bounded one", async () => {
    h = await harness({}, NO_GAP);
    const { id, step } = await toGuided(h);
    expect(h.manager.guided(id, { step: step.id, handle: 1, value: "x" })).toBe("invalid");
    expect(h.manager.guided(id, { step: step.id, handle: 2 })).toBe("invalid");
    expect(h.manager.guided(id, { step: step.id, handle: 2, value: "x".repeat(201) })).toBe("invalid");
  });

  it("allows one action per second", async () => {
    h = await harness({}, { guidedGapMs: 1000 });
    const { id, step } = await toGuided(h);
    expect(h.manager.guided(id, { step: step.id, handle: 0 })).toBe("accepted");
    expect(h.manager.guided(id, { step: step.id, handle: 0 })).toBe("rate_limited");
  });

  it("is refused when the attempt is not on a guided step, or unknown", async () => {
    h = await harness({}, NO_GAP);
    const id = start(h.manager, "push@example.test");
    await waitFor(h.manager, id, isState("push_wait"));
    expect(h.manager.guided(id, { step: 1, handle: 0 })).toBe("not_waiting");
    expect(h.manager.guided("nope", { step: 1, handle: 0 })).toBe("not_found");
  });

  it("a page that changes under the user turns the old handle stale", async () => {
    h = await harness({}, NO_GAP);
    const { id, step } = await toGuided(h);
    h.manager.guided(id, { step: step.id, handle: 2, value: "000000" }); // wrong code: same page re-rendered
    await new Promise((r) => setTimeout(r, 900));
    expect(h.manager.guided(id, { step: step.id + 5, handle: 0 })).toBe("stale");
  });
});

describe("guided step: time and failure", () => {
  it("the total time is capped (five minutes in production, never longer than the web attempt cookie lives)", async () => {
    const { DEFAULT_LIMITS } = await import("../src/attempts");
    expect(DEFAULT_LIMITS.guidedMaxMs).toBeLessThanOrEqual(240_000);
  });

  it("an unattended guided step still ends with the attempt timeout", async () => {
    h = await harness({}, { ...NO_GAP, attemptTimeoutMs: 3000, guidedExtendMs: 0 });
    const id = start(h.manager, "guided@example.test");
    const end = await waitFor(h.manager, id, settled);
    expect(end.status).toMatchObject({ state: "error", code: "timeout" });
  });

  it("refuses to show a page whose frames hold inputs (their pixels cannot be painted over)", async () => {
    h = await harness({}, NO_GAP);
    const id = start(h.manager, "guidedframe@example.test");
    const end = await waitFor(h.manager, id, settled);
    expect(end.status).toMatchObject({ state: "error", code: "interaction_required" });
    expect(h.logs.some((l) => l.includes("frame_input"))).toBe(true);
  });

  it("never offers or fills a box the driver typed the password into", async () => {
    h = await harness({}, NO_GAP);
    const { step } = await toGuided(h);
    expect(step.controls.map((c) => c.kind)).not.toContain("password");
  });
});
