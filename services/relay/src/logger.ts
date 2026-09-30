import { createHash } from "node:crypto";

export type LogLevel = "info" | "warn" | "error";
export type LogSink = (line: string) => void;

/**
 * Removes registered secrets from any text before it is written. Attempts register their password for their
 * lifetime; this is a second line of defence — call sites never pass credentials to the logger in the first place.
 */
export class Redactor {
  private readonly secrets = new Set<string>();

  add(secret: string): void {
    if (secret.length >= 1) this.secrets.add(secret);
  }

  remove(secret: string): void {
    this.secrets.delete(secret);
  }

  scrub(text: string): string {
    let out = text;
    for (const secret of this.secrets) {
      if (out.includes(secret)) out = out.split(secret).join("[redacted]");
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
