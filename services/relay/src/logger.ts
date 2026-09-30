import { createHash } from "node:crypto";

export type LogLevel = "info" | "warn" | "error";
export type LogSink = (line: string) => void;

/** Shorter strings would redact ordinary words; such secrets are not registered. */
export const MIN_SECRET_LENGTH = 8;

/**
 * Removes registered secrets from any text before it is written, in plain and JSON-escaped form. Attempts register
 * their password for their lifetime (reference-counted, so two attempts with the same password don't unregister
 * each other). A second line of defence: call sites never pass credentials to the logger in the first place.
 */
export class Redactor {
  private readonly secrets = new Map<string, number>();

  add(secret: string): void {
    if (secret.length < MIN_SECRET_LENGTH) return;
    this.secrets.set(secret, (this.secrets.get(secret) ?? 0) + 1);
  }

  remove(secret: string): void {
    const count = this.secrets.get(secret);
    if (count === undefined) return;
    if (count <= 1) this.secrets.delete(secret);
    else this.secrets.set(secret, count - 1);
  }

  scrub(text: string): string {
    let out = text;
    for (const secret of this.secrets.keys()) {
      for (const form of new Set([secret, JSON.stringify(secret).slice(1, -1)])) {
        if (out.includes(form)) out = out.split(form).join("[redacted]");
      }
    }
    return out;
  }
}

/** JSON-lines logger. Fields must be non-sensitive (ids, states, codes, hashes). */
export class Logger {
  constructor(
    private readonly sink: LogSink,
    readonly redactor: Redactor = new Redactor(),
  ) {}

  info(event: string, fields: Record<string, unknown> = {}): void {
    this.write("info", event, fields);
  }

  warn(event: string, fields: Record<string, unknown> = {}): void {
    this.write("warn", event, fields);
  }

  error(event: string, fields: Record<string, unknown> = {}): void {
    this.write("error", event, fields);
  }

  private write(level: LogLevel, event: string, fields: Record<string, unknown>): void {
    const line = JSON.stringify({ t: new Date().toISOString(), level, event, ...fields });
    this.sink(this.redactor.scrub(line));
  }
}

export function stdoutSink(line: string): void {
  process.stdout.write(`${line}\n`);
}

/** Short stable pseudonym for an email in logs (rate-limit debugging without writing addresses). */
export function emailTag(email: string): string {
  return createHash("sha256").update(email.trim().toLowerCase()).digest("hex").slice(0, 12);
}
