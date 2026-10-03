import { createHash } from "node:crypto";
import type { ImportPlan } from "./plan";

/** sha256 of the uploaded workbook's bytes, hex. */
export function fileSha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * JSON with object keys sorted, so the same plan always serialises to the same string. Only plain data is accepted: a
 * Map, Set, Date, class instance, function, symbol, bigint or non-finite number would serialise lossily (or not at
 * all), and two different plans could then share a fingerprint, so they throw instead.
 */
export function canonical(value: unknown): string {
  if (value === null || typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError(`${value} cannot be fingerprinted`);
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (typeof value === "object") {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) throw new TypeError(`A ${value.constructor?.name ?? "non-plain object"} cannot be fingerprinted`);
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  }
  throw new TypeError(`A ${typeof value} cannot be fingerprinted`);
}

/**
 * What a dry run vouches for: these bytes, this computed plan and this Replace choice. Apply recomputes it inside its
 * transaction and refuses a mismatch — another file, a database that changed since, or Replace toggled.
 */
export function importFingerprint(fileSha: string, plan: ImportPlan, overwriteAllocations: boolean): string {
  const planSha = createHash("sha256").update(canonical(plan)).digest("hex");
  return createHash("sha256")
    .update(`rosgrader-import-v1\n${fileSha}\n${planSha}\n${overwriteAllocations ? "replace" : "keep"}`)
    .digest("hex");
}
