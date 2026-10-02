import { type DriverTiming, PRODUCTION_TIMING } from "./driver";
import { type AttemptLimits, DEFAULT_LIMITS } from "./attempts";
import { normalizeWwwroot } from "./token";

/** Microsoft sign-in hops through both hosts (login.microsoft.com is seen right after the password). Same list as deploy/install.sh. */
const DEFAULT_IDP_ORIGINS = "https://login.microsoftonline.com,https://login.microsoft.com";

export interface RelayConfig {
  host: "127.0.0.1";
  port: number;
  secret: string;
  wwwroot: string;
  idpOrigins: string[];
  channel: string;
  headless: boolean;
  /** RELAY_TRACE_PROOFS=1: log the structure (never the text) of Microsoft's method list. Off by default. */
  traceProofs: boolean;
  limits: AttemptLimits;
  timing: DriverTiming;
}

type Env = Record<string, string | undefined>;

function int(env: Env, name: string, fallback: number, min = 1): number {
  const raw = env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min) throw new Error(`${name} must be an integer ≥ ${min}`);
  return value;
}

function origins(raw: string): string[] {
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => new URL(s).origin);
}

/** Read and validate the relay configuration. Throws with a readable message (never echoing secrets). */
export function loadConfig(env: Env = process.env): RelayConfig {
  if (/\bpw:/.test(env.DEBUG ?? "")) {
    throw new Error("DEBUG=pw:* would log typed credentials; unset DEBUG for the relay");
  }
  const secret = env.RELAY_SHARED_SECRET ?? "";
  if (secret.length < 32) throw new Error("RELAY_SHARED_SECRET must be set (at least 32 characters)");
  const wwwroot = normalizeWwwroot(env.RELAY_MOODLE_URL || "https://moodle.taltech.ee");
  new URL(wwwroot);
  const delay = (env.RELAY_HUMAN_DELAY_MS || `${PRODUCTION_TIMING.humanDelayMs[0]}-${PRODUCTION_TIMING.humanDelayMs[1]}`)
    .split("-")
    .map(Number);
  if (delay.length !== 2 || delay.some((n) => !Number.isFinite(n) || n < 0) || delay[0] > delay[1]) {
    throw new Error("RELAY_HUMAN_DELAY_MS must look like 350-1100");
  }
  return {
    host: "127.0.0.1",
    port: int(env, "RELAY_PORT", 7790),
    secret,
    wwwroot,
    idpOrigins: origins(env.RELAY_IDP_ORIGINS || DEFAULT_IDP_ORIGINS),
    channel: env.RELAY_BROWSER_CHANNEL ?? "chrome",
    headless: env.RELAY_HEADLESS !== "0",
    traceProofs: env.RELAY_TRACE_PROOFS === "1",
    limits: {
      ...DEFAULT_LIMITS,
      attemptTimeoutMs: int(env, "RELAY_ATTEMPT_TIMEOUT_MS", DEFAULT_LIMITS.attemptTimeoutMs, 1000),
      maxConcurrent: int(env, "RELAY_MAX_CONCURRENT", DEFAULT_LIMITS.maxConcurrent),
      perEmail: int(env, "RELAY_RATE_PER_EMAIL", DEFAULT_LIMITS.perEmail),
      emailWindowMs: int(env, "RELAY_RATE_EMAIL_WINDOW_MS", DEFAULT_LIMITS.emailWindowMs, 1000),
      global: int(env, "RELAY_RATE_GLOBAL", DEFAULT_LIMITS.global),
      windowMs: int(env, "RELAY_RATE_WINDOW_MS", DEFAULT_LIMITS.windowMs, 1000),
    },
    timing: {
      ...PRODUCTION_TIMING,
      waitMs: int(env, "RELAY_WAIT_TIMEOUT_MS", PRODUCTION_TIMING.waitMs, 1000),
      humanDelayMs: [delay[0], delay[1]],
    },
  };
}
