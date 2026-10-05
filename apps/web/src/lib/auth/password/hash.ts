import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { sha256 } from "@/lib/crypto";
import { DomainError } from "../types";

/**
 * S33 password hashing: scrypt N=2^15, r=8, p=3 (32 MiB per hash, OWASP-equivalent; the web unit has MemoryMax=2G),
 * stored as `scrypt$15$8$3$<b64url salt>$<b64url key>`. At most two hashes run at a time; others queue.
 */
const LOG_N = 15;
const R = 8;
const P = 3;
const SALT_BYTES = 16;
const KEY_BYTES = 32;
const MAXMEM = 64 * 1024 * 1024;
const MAX_CONCURRENT = 2;
/** More waiting hashes than this are refused (`busy`), so a flood can't queue unbounded work. */
const MAX_WAITING = 20;

interface Params {
  logN: number;
  r: number;
  p: number;
  salt: Buffer;
  key: Buffer;
}

const B64URL = /^[A-Za-z0-9_-]+$/;

/** Null for anything that isn't a well-formed scrypt string with sane parameters (a damaged row never throws). */
function parse(stored: string): Params | null {
  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return null;
  const [logN, r, p] = parts.slice(1, 4).map(Number);
  if (![logN, r, p].every(Number.isInteger) || logN < 10 || logN > 17 || r < 1 || r > 16 || p < 1 || p > 8) return null;
  if (128 * 2 ** logN * r > MAXMEM) return null;
  if (!B64URL.test(parts[4]) || !B64URL.test(parts[5])) return null;
  const salt = Buffer.from(parts[4], "base64url");
  const key = Buffer.from(parts[5], "base64url");
  if (salt.length < 16 || key.length !== KEY_BYTES) return null;
  return { logN, r, p, salt, key };
}

const slots = { running: 0, queue: [] as (() => void)[], total: 0 };

/** For tests: how many hashes run and wait right now, and how many were started in all. */
export function hashSlots(): { running: number; waiting: number; total: number } {
  return { running: slots.running, waiting: slots.queue.length, total: slots.total };
}

async function withSlot<T>(work: () => Promise<T>): Promise<T> {
  if (slots.running >= MAX_CONCURRENT) {
    if (slots.queue.length >= MAX_WAITING) throw new DomainError("busy", "The server is busy — try again in a moment.");
    await new Promise<void>((resolve) => slots.queue.push(resolve));
  } else slots.running += 1;
  slots.total += 1;
  try {
    return await work();
  } finally {
    // hand the slot straight to the next waiter (running stays the same), else free it
    const next = slots.queue.shift();
    if (next) next();
    else slots.running -= 1;
  }
}

function derive(password: string, salt: Buffer, logN: number, r: number, p: number): Promise<Buffer> {
  return withSlot(
    () =>
      new Promise((resolve, reject) => {
        scrypt(password.normalize("NFC"), salt, KEY_BYTES, { N: 2 ** logN, r, p, maxmem: MAXMEM }, (error, key) => (error ? reject(error) : resolve(key)));
      }),
  );
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const key = await derive(password, salt, LOG_N, R, P);
  return `scrypt$${LOG_N}$${R}$${P}$${salt.toString("base64url")}$${key.toString("base64url")}`;
}

/** Constant-time check against a stored string; false (never a throw) when it is malformed. */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const params = parse(stored);
  if (!params) return false;
  const key = await derive(password, params.salt, params.logN, params.r, params.p);
  return timingSafeEqual(key, params.key);
}

/** The stored hash uses other parameters than today's: re-hash it after a successful sign-in. */
export function needsRehash(stored: string): boolean {
  const params = parse(stored);
  return !params || params.logN !== LOG_N || params.r !== R || params.p !== P;
}

/**
 * A fixed, well-formed hash of a random password nobody knows, with today's parameters. Nothing is built at run time,
 * so a busy queue on a cold start can never leave unknown logins answering differently from real ones (round 2 R1).
 */
const DUMMY_HASH = "scrypt$15$8$3$J0m67YnOhpHrYh4lv3BhQQ$IBtC7mUoPVjZONWWk7oeH1ToHcQw-uf_EyRB1heeK84";

/** Verify against a throwaway hash, so an unknown user or one without a password costs as much as a wrong password. */
export async function verifyDummy(password: string): Promise<false> {
  await verifyPassword(password, DUMMY_HASH);
  return false;
}

/** Ties a pending two-step sign-in to the password it checked: a password change in between voids it. */
export function passwordFingerprint(hash: string): string {
  return sha256(hash).slice(0, 16);
}
