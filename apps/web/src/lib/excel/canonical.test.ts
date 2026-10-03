import { describe, expect, it } from "vitest";
import { canonical, importFingerprint } from "./fingerprint";
import type { ImportPlan } from "./plan";

describe("canonical (what the dry-run fingerprint hashes)", () => {
  it("ignores key order at every depth, and drops undefined object fields", () => {
    const a = { b: 1, a: [{ y: "2", x: null }], c: { e: true, d: undefined } };
    const b = { c: { e: true }, a: [{ x: null, y: "2" }], b: 1 };
    expect(canonical(a)).toBe(canonical(b));
    expect(canonical(a)).toBe('{"a":[{"x":null,"y":"2"}],"b":1,"c":{"e":true}}');
    // so the fingerprint of a plan does not depend on the order its fields were built in
    const plan = (o: object) => o as unknown as ImportPlan;
    expect(importFingerprint("f".repeat(64), plan(a), false)).toBe(importFingerprint("f".repeat(64), plan(b), false));
  });

  it("keeps array order (it is meaningful)", () => {
    expect(canonical([1, 2])).not.toBe(canonical([2, 1]));
  });

  it("throws on anything that is not a plain object, array or JSON primitive", () => {
    class Row {
      x = 1;
    }
    for (const bad of [new Map([["a", 1]]), new Set([1]), new Date(0), new Row(), () => 1, Symbol("s"), BigInt(1), Number.NaN, Infinity, [undefined]]) {
      expect(() => canonical({ field: bad }), String(typeof bad)).toThrow(/cannot be fingerprinted/);
    }
    expect(canonical(Object.assign(Object.create(null), { a: 1 }))).toBe('{"a":1}');
  });
});
