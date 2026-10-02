import { type Browser, chromium, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { markPasswordBox, PAGE_GUARD_SOURCE, screenshotBase64 } from "../src/guided";

/** Security review L3: every kind of password box must be painted over in the guided screenshot. */

let browser: Browser;
let probe: Page;
beforeAll(async () => {
  browser = await chromium.launch({ channel: process.env.RELAY_BROWSER_CHANNEL || undefined, headless: true });
  probe = await browser.newPage();
});
afterAll(async () => {
  await browser.close();
});

const box = (top: number, extra = "") => `position:absolute;left:20px;top:${top}px;width:200px;height:40px;border:0;background:#f00;color:#f00;${extra}`;

/** Is the pixel at (200, y) of the screenshot still plain red, i.e. not painted over? */
async function redAt(base64: string, ys: number[]): Promise<boolean[]> {
  return probe.evaluate(
    async ({ data, rows }) => {
      const image = new Image();
      image.src = `data:image/png;base64,${data}`;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const ctx = canvas.getContext("2d")!;
      ctx.drawImage(image, 0, 0);
      return rows.map((y) => {
        const d = ctx.getImageData(200, y, 1, 1).data;
        return d[0] > 200 && d[1] < 50 && d[2] < 50;
      });
    },
    { data: base64, rows: ys },
  );
}

/** A real navigation, so the init script runs before the page's own scripts (setContent would reuse the blank document). */
const load = (page: Page, html: string) => page.goto(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);

async function shoot(setup: (page: Page) => Promise<void>): Promise<string> {
  const page = await browser.newPage({ viewport: { width: 600, height: 500 } });
  try {
    await page.addInitScript(PAGE_GUARD_SOURCE);
    await setup(page);
    await page.waitForTimeout(200);
    const data = await screenshotBase64(page);
    if (!data) throw new Error("no screenshot");
    return data;
  } finally {
    await page.close();
  }
}

describe("password boxes are painted over", () => {
  it("covers type=password, open and closed shadow roots, autocomplete current-password, a revealed (type=text) toggle and text-security discs; a plain box stays visible", async () => {
    const data = await shoot(async (page) => {
      await load(page, `<body style="margin:0">
        <input type="password" style="${box(10)}" value="x">
        <div id="open" style="position:absolute;left:0;top:60px"></div>
        <div id="closed" style="position:absolute;left:0;top:110px"></div>
        <input type="text" autocomplete="current-password" style="${box(160)}" value="y">
        <input type="password" id="rev" style="${box(210)}" value="Revealed">
        <input type="text" style="${box(260, "-webkit-text-security:disc")}" value="Disc">
        <input type="text" id="plain" style="${box(310)}" value="visible">
      </body>`);
      await page.evaluate(`(() => {
        for (const mode of ["open", "closed"]) { const r = document.getElementById(mode).attachShadow({ mode }); r.innerHTML = '<input type="password" style="position:absolute;left:20px;top:0;width:200px;height:40px;border:0;background:#f00">'; }
        document.getElementById("rev").type = "text";
      })()`);
    });
    // main, open shadow, closed shadow, autocomplete, revealed toggle, text-security, plain
    expect(await redAt(data, [30, 80, 130, 180, 230, 280, 330])).toEqual([false, false, false, false, false, false, true]);
  });

  it("covers the box the driver typed the password into, whatever its type later becomes", async () => {
    const data = await shoot(async (page) => {
      await load(page, `<body style="margin:0"><input type="text" id="p" style="${box(10)}" value="secret"><input type="text" style="${box(70)}" value="v"></body>`);
      await markPasswordBox(page.locator("#p"));
    });
    expect(await redAt(data, [30, 90])).toEqual([false, true]);
  });
});

describe("re-finding a control (security review L2)", () => {
  it("returns the element only while the whole list is what the user was shown", async () => {
    const { findControls, resolveControl } = await import("../src/guided");
    const page = await browser.newPage();
    try {
      await page.setContent(`<button id="a">Alpha</button><button id="b">Beta</button><input type="password" id="pw">`);
      const shown = await findControls(page, []);
      expect(shown.map((c) => c.label)).toEqual(["Alpha", "Beta"]);
      const beta = await resolveControl(page, [], 1, shown);
      expect(await beta?.evaluate((el) => (el as HTMLElement).id)).toBe("b");
      await page.evaluate(`document.body.insertAdjacentHTML("afterbegin", '<button id="evil">Alpha</button>')`);
      expect(await resolveControl(page, [], 1, shown)).toBeNull();
      expect(await resolveControl(page, [], 7, shown)).toBeNull();
    } finally {
      await page.close();
    }
  });

  it("never lists a box carrying the driver's password marker or looking like a password field", async () => {
    const { findControls, markPasswordBox } = await import("../src/guided");
    const page = await browser.newPage();
    try {
      await page.setContent(`<input type="text" id="typed" aria-label="Typed"><input type="text" autocomplete="current-password" aria-label="Auto"><input type="text" aria-label="Plain">`);
      await markPasswordBox(page.locator("#typed"));
      expect((await findControls(page, [])).map((c) => c.label)).toEqual(["Plain"]);
    } finally {
      await page.close();
    }
  });
});
