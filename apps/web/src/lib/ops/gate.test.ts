import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OPS_HEADER, opsAllowed, opsTokenPath } from "./gate";

const TOKEN = "a".repeat(64);
let dir: string;
let file: string;

function writeToken(value = TOKEN, mode = 0o600) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${value}\n`);
  chmodSync(file, mode);
}

const headers = (extra: Record<string, string> = {}) => new Headers({ [OPS_HEADER]: TOKEN, ...extra });

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "rg-ops-gate-"));
  file = opsTokenPath(dir);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("opsAllowed", () => {
  it("lets a matching fresh 0600 token in once, then deletes it", () => {
    writeToken();
    expect(opsAllowed(headers(), Date.now(), file)).toBe(true);
    expect(existsSync(file)).toBe(false);
    expect(opsAllowed(headers(), Date.now(), file)).toBe(false);
  });

  it("refuses without a header, with a malformed or wrong token, and keeps the file", () => {
    writeToken();
    expect(opsAllowed(new Headers(), Date.now(), file)).toBe(false);
    expect(opsAllowed(new Headers({ [OPS_HEADER]: "short" }), Date.now(), file)).toBe(false);
    expect(opsAllowed(new Headers({ [OPS_HEADER]: "b".repeat(64) }), Date.now(), file)).toBe(false);
    expect(existsSync(file)).toBe(true);
  });

  it("refuses when no token file exists", () => {
    expect(opsAllowed(headers(), Date.now(), file)).toBe(false);
  });

  it("refuses a token file readable by others, a stale one and a symlink", () => {
    writeToken(TOKEN, 0o644);
    expect(opsAllowed(headers(), Date.now(), file)).toBe(false);
    writeToken();
    const old = new Date(Date.now() - 301_000);
    utimesSync(file, old, old);
    expect(opsAllowed(headers(), Date.now(), file)).toBe(false);
    rmSync(file);
    const real = path.join(dir, "real.token");
    writeFileSync(real, TOKEN);
    chmodSync(real, 0o600);
    symlinkSync(real, file);
    expect(opsAllowed(headers(), Date.now(), file)).toBe(false);
  });

  it("refuses anything that came through a proxy (tailscale serve / Funnel set these headers)", () => {
    for (const name of ["forwarded", "tailscale-funnel-request", "tailscale-user-login"]) {
      writeToken();
      expect(opsAllowed(headers({ [name]: "1" }), Date.now(), file), name).toBe(false);
      expect(existsSync(file)).toBe(true);
    }
  });

  it("accepts the loopback x-forwarded-for that next start adds to a direct request", () => {
    for (const peer of ["127.0.0.1", "::1", "::ffff:127.0.0.1"]) {
      writeToken();
      expect(opsAllowed(headers({ "x-forwarded-for": peer }), Date.now(), file), peer).toBe(true);
    }
  });

  it("refuses an x-forwarded-for naming any other client, even after a spoofed loopback entry", () => {
    for (const chain of ["203.0.113.7", "100.64.0.5", "127.0.0.1, 203.0.113.7", ""]) {
      writeToken();
      expect(opsAllowed(headers({ "x-forwarded-for": chain }), Date.now(), file), chain).toBe(false);
      expect(existsSync(file)).toBe(true);
    }
  });
});
