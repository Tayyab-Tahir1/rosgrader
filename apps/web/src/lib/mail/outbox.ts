import { and, count, desc, eq, gte, isNull, lte, or } from "drizzle-orm";
import { audit } from "@/lib/audit";
import { assertAdmin } from "@/lib/auth/authorize";
import { type Actor, DomainError } from "@/lib/auth/types";
import { decrypt, encrypt } from "@/lib/crypto";
import type { Db } from "@/lib/db/db";
import { type MailOutboxRow, type MailStatus, mailOutbox } from "@/lib/db/schema";
import { isTemplateName, parsePayload, renderTemplate, type RenderedMail, type TemplateData, type TemplateName } from "./templates";
import { getSafetyMode } from "@/lib/safety/mode";
import { isAllowlisted } from "@/lib/safety/guard";
import { chooseTransport, type Env, type MailTransport } from "./transport";

export const MAX_ATTEMPTS = 5;
export const DEFAULT_DAILY_CAP = 100;
const BACKOFF_BASE_MS = 60_000;
const DAY_MS = 24 * 60 * 60 * 1000;
const BATCH = 20;
/** A row still "sending" after this long was claimed by a pass that died: it goes back in the queue. */
const CLAIM_TTL_MS = 10 * 60_000;
const EMAIL_RE = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/;

export function dailyCap(env: Env = process.env): number {
  const n = Number(env.MAIL_DAILY_CAP);
  return Number.isInteger(n) && n > 0 ? n : DEFAULT_DAILY_CAP;
}

/** Delay before attempt `attempts + 1`: 1, 2, 4, 8 minutes after the 1st…4th failure. */
export function backoffMs(attempts: number): number {
  return BACKOFF_BASE_MS * 2 ** Math.max(0, attempts - 1);
}

export interface EnqueueOptions {
  createdBy?: number | null;
  /** A second enqueue with the same key is ignored (returns null). */
  dedupeKey?: string;
  /** Environment for the safe-mode decision (tests); defaults to process.env. */
  env?: Env;
}

const SAFE_NOTE = "Not sent — safe mode (address not in ROSGRADER_SAFE_MAIL_TO)";

/** Queue a mail. The payload is validated now and stored encrypted. Returns the outbox id, or null for a duplicate. */
export function enqueueMail<T extends TemplateName>(
  db: Pick<Db, "insert" | "select">,
  to: string,
  template: T,
  payload: TemplateData<T>,
  opts: EnqueueOptions = {},
  now: Date = new Date(),
): number | null {
  const address = to.trim();
  if (!EMAIL_RE.test(address)) throw new DomainError("invalid_email", "That doesn't look like an email address.");
  parsePayload(template, payload);
  if (opts.dedupeKey) {
    const existing = db.select({ id: mailOutbox.id }).from(mailOutbox).where(eq(mailOutbox.dedupeKey, opts.dedupeKey)).get();
    if (existing) return null;
  }
  // Safe mode is decided here, when the mail is composed: a non-allowlisted recipient is stored as suppressed
  // (rendered, tokens redacted) and can never be picked up by a later pass, whatever the mode is by then.
  if (getSafetyMode(db, opts.env).mode === "safe" && !isAllowlisted("mail", address, opts.env)) {
    const [kept] = db
      .insert(mailOutbox)
      .values({
        toAddress: address,
        template,
        payload: "",
        status: "suppressed",
        lastError: SAFE_NOTE,
        transport: "suppressed",
        devMessage: JSON.stringify(redactTokens(renderTemplate(template, payload))),
        createdBy: opts.createdBy ?? null,
        dedupeKey: opts.dedupeKey ?? null,
        createdAt: now,
      })
      .returning({ id: mailOutbox.id })
      .all();
    return kept.id;
  }
  const [row] = db
    .insert(mailOutbox)
    .values({
      toAddress: address,
      template,
      payload: encrypt(JSON.stringify(payload)),
      status: "queued",
      createdBy: opts.createdBy ?? null,
      dedupeKey: opts.dedupeKey ?? null,
      createdAt: now,
    })
    .returning({ id: mailOutbox.id })
    .all();
  return row.id;
}

/** Remove a queued mail (used when an invite is replaced before its first mail went out). */
export function cancelQueuedMail(db: Pick<Db, "delete">, id: number): void {
  db.delete(mailOutbox).where(and(eq(mailOutbox.id, id), eq(mailOutbox.status, "queued"))).run();
}

/** The rendered message as kept for suppressed mail: one-time invite and password tokens are never stored in readable form. */
export function redactTokens(rendered: RenderedMail): RenderedMail {
  const strip = (text: string) => text.replace(/(\/(?:invite|password)\/)[A-Za-z0-9_-]+/g, "$1[token hidden]");
  return { subject: strip(rendered.subject), text: strip(rendered.text), html: strip(rendered.html) };
}

export interface ProcessResult {
  suppressed: number;
  sent: number;
  failed: number;
  retrying: number;
  skippedByCap: number;
  notConfigured: boolean;
}

/** Make an error message safe to store and show: single line, short, with credentials removed. */
export function sanitizeError(error: unknown, env: Env = process.env): string {
  let text = error instanceof Error ? error.message : String(error);
  for (const secret of [env.SMTP_APP_PASSWORD, env.SMTP_APP_PASSWORD?.replace(/\s+/g, "")]) {
    if (secret && secret.length >= 4) text = text.split(secret).join("[redacted]");
  }
  return text.replace(/\s+/g, " ").trim().slice(0, 300) || "Unknown error";
}

function sentInLast24h(db: Pick<Db, "select">, now: Date): number {
  const [row] = db
    .select({ n: count() })
    .from(mailOutbox)
    .where(and(eq(mailOutbox.status, "sent"), gte(mailOutbox.sentAt, new Date(now.getTime() - DAY_MS))))
    .all();
  return row?.n ?? 0;
}

/**
 * Deliver due queued mails: respects the daily cap, retries with exponential backoff, gives up after
 * `MAX_ATTEMPTS`. Never throws for a delivery problem — that is recorded on the row.
 */
export async function processOutbox(db: Db, now: Date = new Date(), transportOverride?: MailTransport, env: Env = process.env): Promise<ProcessResult> {
  const result: ProcessResult = { suppressed: 0, sent: 0, failed: 0, retrying: 0, skippedByCap: 0, notConfigured: false };
  let transport = transportOverride;
  if (!transport) {
    const choice = chooseTransport(env);
    if (!choice.transport) {
      result.notConfigured = true;
      return result;
    }
    transport = choice.transport;
  }
  db.update(mailOutbox)
    .set({ status: "queued", nextAttemptAt: null })
    .where(and(eq(mailOutbox.status, "sending"), lte(mailOutbox.nextAttemptAt, new Date(now.getTime() - CLAIM_TTL_MS))))
    .run();
  const due = db
    .select()
    .from(mailOutbox)
    .where(and(eq(mailOutbox.status, "queued"), or(isNull(mailOutbox.nextAttemptAt), lte(mailOutbox.nextAttemptAt, now))))
    .orderBy(mailOutbox.id)
    .limit(BATCH)
    .all();
  let budget = dailyCap(env) - sentInLast24h(db, now);
  for (const row of due) {
    // Claim the row first: if Go live suppressed it (or another pass took it) since the batch was read, this affects
    // no row and nothing is sent.
    const claimed = db
      .update(mailOutbox)
      .set({ status: "sending", nextAttemptAt: now })
      .where(and(eq(mailOutbox.id, row.id), eq(mailOutbox.status, "queued")))
      .returning({ id: mailOutbox.id })
      .all();
    if (claimed.length === 0) continue;
    // re-read per row: a switch to safe mode while the pass is running stops the very next send
    const safe = getSafetyMode(db, env).mode === "safe";
    // Safe mode: only allowlisted addresses are delivered; everything else is kept as "suppressed" (never sent later).
    if (safe && !isAllowlisted("mail", row.toAddress, env)) {
      try {
        if (!isTemplateName(row.template)) throw new Error(`Unknown template "${row.template}"`);
        const rendered = redactTokens(renderTemplate(row.template, JSON.parse(decrypt(row.payload))));
        db.update(mailOutbox)
          .set({ status: "suppressed", lastError: SAFE_NOTE, nextAttemptAt: null, payload: "", devMessage: JSON.stringify(rendered), transport: "suppressed" })
          .where(eq(mailOutbox.id, row.id))
          .run();
        result.suppressed += 1;
      } catch (error) {
        db.update(mailOutbox).set({ status: "failed", attempts: row.attempts + 1, lastError: sanitizeError(error, env), nextAttemptAt: null }).where(eq(mailOutbox.id, row.id)).run();
        result.failed += 1;
      }
      continue;
    }
    if (budget <= 0) {
      db.update(mailOutbox).set({ status: "queued", nextAttemptAt: row.nextAttemptAt }).where(eq(mailOutbox.id, row.id)).run();
      result.skippedByCap += 1;
      continue;
    }
    const attempts = row.attempts + 1;
    try {
      if (!isTemplateName(row.template)) throw new Error(`Unknown template "${row.template}"`);
      const rendered = renderTemplate(row.template, JSON.parse(decrypt(row.payload)));
      await transport.send({ to: row.toAddress, ...rendered });
      budget -= 1;
      db.update(mailOutbox)
        .set({
          status: "sent",
          attempts,
          lastError: null,
          sentAt: now,
          nextAttemptAt: null,
          transport: transport.kind,
          payload: "",
          devMessage: transport.kind === "dev" ? JSON.stringify(env.MAIL_DEV_KEEP_TOKENS === "1" ? rendered : redactTokens(rendered)) : null,
        })
        .where(eq(mailOutbox.id, row.id))
        .run();
      result.sent += 1;
    } catch (error) {
      const gaveUp = attempts >= MAX_ATTEMPTS;
      db.update(mailOutbox)
        .set({
          status: gaveUp ? "failed" : "queued",
          attempts,
          lastError: sanitizeError(error, env),
          nextAttemptAt: gaveUp ? null : new Date(now.getTime() + backoffMs(attempts)),
        })
        .where(eq(mailOutbox.id, row.id))
        .run();
      if (gaveUp) result.failed += 1;
      else result.retrying += 1;
    }
  }
  return result;
}

export interface OutboxView {
  id: number;
  to: string;
  template: string;
  status: MailStatus;
  attempts: number;
  lastError: string | null;
  nextAttemptAt: Date | null;
  sentAt: Date | null;
  createdAt: Date;
  transport: string | null;
}

export interface OutboxSummary {
  queued: number;
  sent: number;
  failed: number;
  suppressed: number;
  sentLast24h: number;
  cap: number;
}

/** Admin list, newest first. The encrypted payload never leaves the server. */
export function listOutbox(db: Db, actor: Actor, limit = 200): OutboxView[] {
  assertAdmin(db, actor);
  return db
    .select()
    .from(mailOutbox)
    .orderBy(desc(mailOutbox.id))
    .limit(limit)
    .all()
    .map(toView);
}

function toView(r: MailOutboxRow): OutboxView {
  return {
    id: r.id,
    to: r.toAddress,
    template: r.template,
    status: r.status,
    attempts: r.attempts,
    lastError: r.lastError,
    nextAttemptAt: r.nextAttemptAt,
    sentAt: r.sentAt,
    createdAt: r.createdAt,
    transport: r.transport,
  };
}

export function outboxSummary(db: Db, actor: Actor, now: Date = new Date(), env: Env = process.env): OutboxSummary {
  assertAdmin(db, actor);
  const byStatus = new Map(
    db.select({ status: mailOutbox.status, n: count() }).from(mailOutbox).groupBy(mailOutbox.status).all().map((r) => [r.status, r.n]),
  );
  return {
    queued: byStatus.get("queued") ?? 0,
    sent: byStatus.get("sent") ?? 0,
    suppressed: byStatus.get("suppressed") ?? 0,
    failed: byStatus.get("failed") ?? 0,
    sentLast24h: sentInLast24h(db, now),
    cap: dailyCap(env),
  };
}

/** Put a failed (or waiting) mail back in the queue for another round of attempts. */
export function retryMail(db: Db, actor: Actor, id: number, now: Date = new Date()): void {
  db.transaction(
    (tx) => {
      assertAdmin(tx, actor);
      const row = tx.select().from(mailOutbox).where(eq(mailOutbox.id, id)).get();
      if (!row) throw new DomainError("not_found", "That mail is no longer in the outbox.");
      if (row.status === "sent") throw new DomainError("already_sent", "That mail was already sent.");
      if (row.status === "sending") throw new DomainError("in_flight", "That mail is being sent right now.");
      if (row.status === "suppressed") throw new DomainError("suppressed", "That mail was suppressed by safe mode and is never sent later.");
      tx.update(mailOutbox).set({ status: "queued", attempts: 0, nextAttemptAt: null }).where(eq(mailOutbox.id, id)).run();
      audit(tx, { actorId: actor.id, action: "mail.retry", target: `mail:${id}`, meta: { template: row.template } }, now);
    },
    { behavior: "immediate" },
  );
}

/** The rendered message kept for a suppressed (or dev-captured) mail. */
export function capturedMessage(db: Pick<Db, "select">, actor: Actor, id: number): RenderedMail | null {
  assertAdmin(db, actor);
  const row = db.select({ m: mailOutbox.devMessage }).from(mailOutbox).where(eq(mailOutbox.id, id)).get();
  return row?.m ? (JSON.parse(row.m) as RenderedMail) : null;
}

/** The rendered content of a still-queued/failed mail, for tests and debugging — never exposed in the UI. */
export function renderQueued(row: MailOutboxRow): RenderedMail {
  if (!isTemplateName(row.template)) throw new Error(`Unknown template "${row.template}"`);
  return renderTemplate(row.template, JSON.parse(decrypt(row.payload)));
}
