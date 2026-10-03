import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { type Browser, type BrowserContext, expect, type Locator, type Page } from "@playwright/test";
import type { Chapter } from "@/lib/demo/chapters";

/** Demo recordings are opt-in: DEMO=1 (e2e/demo/record.sh). Never part of a normal e2e run. */
export const DEMO = process.env.DEMO === "1";
export const SIZE = { width: 1440, height: 900 };
/** Raw recordings and chapter lists; e2e/demo/encode.ts turns them into public/demo/*.mp4 + *.vtt. */
export const RAW_DIR = path.resolve(__dirname, "../../test-results/demo");
/** Every read pause is stretched by this, so a first-time viewer keeps up with the captions. */
const PACE = 1.6;

/**
 * Runs in every page of the recorded context: a caption bar for the current step (kept in sessionStorage so it
 * survives navigations and reloads) and a cursor dot, since a Playwright video shows no mouse pointer. Both are
 * attached to <html>, outside React's <body>, and never take pointer events.
 */
const OVERLAY = () => {
  const ready = () => {
    const html = document.documentElement;
    let bar = document.getElementById("demo-caption");
    if (!bar) {
      bar = document.createElement("div");
      bar.id = "demo-caption";
      Object.assign(bar.style, {
        position: "fixed",
        left: "50%",
        bottom: "18px",
        transform: "translateX(-50%)",
        maxWidth: "80%",
        padding: "10px 18px",
        borderRadius: "10px",
        background: "rgba(17, 24, 39, 0.92)",
        color: "#fff",
        font: "600 19px/1.35 system-ui, sans-serif",
        boxShadow: "0 6px 24px rgba(0,0,0,0.25)",
        zIndex: "2147483647",
        pointerEvents: "none",
        textAlign: "center",
      });
      html.appendChild(bar);
    }
    let dot = document.getElementById("demo-cursor");
    if (!dot) {
      dot = document.createElement("div");
      dot.id = "demo-cursor";
      Object.assign(dot.style, {
        position: "fixed",
        left: "-40px",
        top: "-40px",
        width: "22px",
        height: "22px",
        margin: "-11px 0 0 -11px",
        borderRadius: "50%",
        background: "rgba(37, 99, 235, 0.35)",
        border: "2px solid rgba(37, 99, 235, 0.9)",
        zIndex: "2147483647",
        pointerEvents: "none",
        transition: "transform 120ms",
      });
      html.appendChild(dot);
      const cursor = dot;
      addEventListener("mousemove", (e) => Object.assign(cursor.style, { left: `${e.clientX}px`, top: `${e.clientY}px` }), true);
      addEventListener("mousedown", () => (cursor.style.transform = "scale(0.7)"), true);
      addEventListener("mouseup", () => (cursor.style.transform = ""), true);
    }
    const text = sessionStorage.getItem("demo-caption") ?? "";
    bar.textContent = text;
    bar.style.display = text ? "block" : "none";
  };
  (window as unknown as { __demoCaption?: () => void }).__demoCaption = ready;
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", ready);
  else ready();
};

export class Recording {
  readonly chapters: Chapter[] = [];
  private constructor(
    readonly name: string,
    readonly context: BrowserContext,
    readonly page: Page,
    private readonly started: number,
  ) {}

  /** A fresh light-theme 1440×900 context whose pages are recorded. */
  static async start(browser: Browser, name: string): Promise<Recording> {
    const context = await browser.newContext({ viewport: SIZE, colorScheme: "light", recordVideo: { dir: path.join(RAW_DIR, "raw"), size: SIZE } });
    await context.addInitScript(OVERLAY);
    // the video starts with the page, so the chapter clock starts just before it rather than after
    const started = Date.now();
    const page = await context.newPage();
    return new Recording(name, context, page, started);
  }

  /** Start a step: show its caption and note when it starts, for the chapters. */
  async step(title: string): Promise<void> {
    this.chapters.push({ title, startMs: Date.now() - this.started });
    await this.page.evaluate((t) => {
      sessionStorage.setItem("demo-caption", t);
      (window as unknown as { __demoCaption?: () => void }).__demoCaption?.();
    }, title);
    await this.read(1500);
  }

  /** Go to a page and wait until it is ready before captioning it, so a caption never sits over the previous page. */
  async visit(url: string, ready: Locator, title: string): Promise<void> {
    await this.page.goto(url);
    await expect(ready).toBeVisible({ timeout: 45_000 });
    await this.step(title);
  }

  /** Hold still so the viewer can read the screen. */
  async read(ms = 3000): Promise<void> {
    await this.page.waitForTimeout(Math.round(ms * PACE));
  }

  /** Close the context (which finishes the video) and keep it with its chapter list. */
  async finish(): Promise<void> {
    const durationMs = Date.now() - this.started;
    const video = this.page.video();
    await this.context.close();
    if (!video) throw new Error("The context recorded no video.");
    mkdirSync(RAW_DIR, { recursive: true });
    await video.saveAs(path.join(RAW_DIR, `${this.name}.webm`));
    await video.delete();
    writeFileSync(path.join(RAW_DIR, `${this.name}.chapters.json`), JSON.stringify({ durationMs, chapters: this.chapters }, null, 2));
  }
}
