import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import manifest from "@/app/manifest";

const ORIGIN = "https://rosgrader.example.test";
type Sw = { isCacheable: (r: Request) => boolean; isStorable: (r: { status: number; type: string }) => boolean };

/** Load public/sw.js as the browser would, with a stand-in `self`, and return its exposed rules and listeners. */
function loadSw() {
  const listeners: Record<string, (e: unknown) => void> = {};
  const self: Record<string, unknown> = {
    location: new URL(ORIGIN),
    addEventListener: (type: string, fn: (e: unknown) => void) => (listeners[type] = fn),
  };
  vm.runInNewContext(readFileSync(path.join(process.cwd(), "public/sw.js"), "utf8"), { self, URL, caches: {}, fetch });
  return { sw: self.__rosgraderSw as Sw, listeners };
}

const req = (p: string, { mode, ...init }: RequestInit & { mode?: RequestMode } = {}) => {
  const r = new Request(p.startsWith("http") ? p : `${ORIGIN}${p}`, init);
  return mode ? Object.defineProperty(r, "mode", { value: mode }) : r; // undici refuses to construct "navigate"
};

describe("service worker cache rules", () => {
  const { sw, listeners } = loadSw();

  it("caches only same-origin GETs of static build assets and icons", () => {
    for (const p of ["/_next/static/chunks/app-abc.js", "/_next/static/css/x.css?v=1", "/_next/static/media/font.woff2", "/icons/icon-192.png"]) {
      expect(sw.isCacheable(req(p)), p).toBe(true);
    }
  });

  it("never caches pages, API, review, admin, submission files, actions or anything authenticated", () => {
    const never = [
      req("/queue", { mode: "navigate" }),
      req("/queue"),
      req("/login"),
      req("/api/anything"),
      req("/review/1/2"),
      req("/review/1/2/file?name=a.py"),
      req("/review/1/2/original"),
      req("/admin/storage"),
      req("/admin/import-export/export.xlsx"),
      req("/admin/x.png"),
      req("/manifest.webmanifest"),
      req("/sw.js"),
      req("/icons/icon-192.png?user=1"),
      req("/_next/static/chunks/a.js", { method: "POST" }),
      req("/_next/static/chunks/a.js", { headers: { range: "bytes=0-10" } }),
      req("/_next/static/chunks/a.js", { headers: { authorization: "Bearer x" } }),
      req("https://evil.example.test/_next/static/chunks/a.js"),
    ];
    for (const r of never) expect(sw.isCacheable(r), `${r.method} ${r.url}`).toBe(false);
  });

  it("stores only plain successful responses (no redirects, opaque or partial responses)", () => {
    expect(sw.isStorable({ status: 200, type: "basic" })).toBe(true);
    for (const r of [{ status: 206, type: "basic" }, { status: 200, type: "opaque" }, { status: 302, type: "basic" }, { status: 0, type: "opaqueredirect" }]) {
      expect(sw.isStorable(r)).toBe(false);
    }
  });

  it("listens for install, activate, fetch and the sign-out 'clear' message", () => {
    expect(Object.keys(listeners).sort()).toEqual(["activate", "fetch", "install", "message"]);
  });
});

describe("web app manifest", () => {
  it("is installable: name, standalone, start URL in scope, 192/512 icons and a maskable one that exist", () => {
    const m = manifest();
    expect(m).toMatchObject({ name: "ROSGrader", short_name: "ROSGrader", display: "standalone", start_url: "/queue", scope: "/" });
    const sizes = (m.icons ?? []).map((i) => `${i.sizes}:${i.purpose}`);
    expect(sizes).toEqual(expect.arrayContaining(["192x192:any", "512x512:any", "512x512:maskable"]));
    for (const icon of m.icons ?? []) {
      const png = readFileSync(path.join(process.cwd(), "public", icon.src));
      expect(png.subarray(1, 4).toString()).toBe("PNG");
      const [w, h] = [png.readUInt32BE(16), png.readUInt32BE(20)];
      expect(`${w}x${h}`).toBe(icon.sizes);
    }
    expect(m.theme_color).toMatch(/^#[0-9a-f]{6}$/);
  });
});
