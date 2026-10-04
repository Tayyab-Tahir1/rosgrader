import { describe, expect, it } from "vitest";
import { extraOrder, fairTargets, loadSummary, type PlanGrader, type PlanStudent, planDistribution, suggestGraders } from "./distribute";

const graders = (n: number, over: Partial<PlanGrader>[] = []): PlanGrader[] =>
  Array.from({ length: n }, (_, i) => ({ id: i + 1, load: 0, courseTotal: 0, gotExtraLast: false, ...over[i] }));
const students = (n: number, prior: Record<number, Record<number, number>> = {}): PlanStudent[] =>
  Array.from({ length: n }, (_, i) => ({ id: 100 + i, prior: new Map(Object.entries(prior[100 + i] ?? {}).map(([g, c]) => [Number(g), c])) }));

describe("fair split", () => {
  it("25 students / 4 graders → 7·6·6·6, and the +1 rotates on the next task", () => {
    const first = planDistribution(students(25), graders(4));
    expect(loadSummary(first.loads)).toBe("7 · 6 · 6 · 6");
    expect(first.extras).toEqual([1]);
    const next = planDistribution(
      students(25),
      graders(4, [{ gotExtraLast: true, courseTotal: 7 }, { courseTotal: 6 }, { courseTotal: 6 }, { courseTotal: 6 }]),
    );
    expect(next.extras).toEqual([2]);
    expect(next.loads.get(1)).toBe(6);
    expect(next.loads.get(2)).toBe(7);
  });

  it("ties for the +1 go to whoever has fewer students this course", () => {
    const g = graders(3, [{ courseTotal: 12 }, { courseTotal: 10 }, { courseTotal: 11 }]);
    expect(extraOrder(g).map((x) => x.id)).toEqual([2, 3, 1]);
    expect(fairTargets(8, g).extras).toEqual([2, 3]);
  });

  it("stays within ±1 for many sizes, and assigns everyone", () => {
    for (let n = 0; n < 40; n++) {
      for (let g = 1; g <= 7; g++) {
        const plan = planDistribution(students(n), graders(g));
        const loads = [...plan.loads.values()];
        expect(Math.max(...loads) - Math.min(...loads)).toBeLessThanOrEqual(1);
        expect(plan.assignments).toHaveLength(n);
        expect(new Set(plan.assignments.map((a) => a.studentId)).size).toBe(n);
      }
    }
  });

  it("'Distribute new' tops up to the fair share of the new total (existing loads count)", () => {
    const plan = planDistribution(students(4), graders(3, [{ load: 4 }, { load: 2 }, { load: 2 }]));
    // total 12 → 4 each: the first grader gets nobody
    expect(plan.loads).toEqual(new Map([[1, 4], [2, 4], [3, 4]]));
  });

  it("with an already overloaded grader the overflow goes to the least loaded", () => {
    const plan = planDistribution(students(1), graders(2, [{ load: 5 }, { load: 0 }]));
    expect(plan.assignments).toEqual([{ studentId: 100, graderId: 2, repeat: false, level: null }]);
  });

  it("is deterministic", () => {
    const a = planDistribution(students(13), graders(4));
    const b = planDistribution(students(13).reverse(), graders(4).reverse());
    expect(a.assignments).toEqual(b.assignments);
  });
});

describe("repeat pairs", () => {
  it("avoids every repeat when a repeat-free assignment exists (where a greedy pass would not)", () => {
    // 100 was graded by 1 and 2; 101 only by 1. Greedy in id order would give 100 → 3 and 101 → 2 … fine; make it tight:
    // capacities 1 each; 100 can only go to 3 without a repeat, 101 to 2 or 3, 102 to 1 or 2 or 3.
    const s = students(3, { 100: { 1: 1, 2: 1 }, 101: { 1: 1 } });
    const plan = planDistribution(s, graders(3));
    expect(plan.repeats).toBe(0);
    expect(plan.assignments).toEqual([
      { studentId: 100, graderId: 3, repeat: false, level: null },
      { studentId: 101, graderId: 2, repeat: false, level: null },
      { studentId: 102, graderId: 1, repeat: false, level: null },
    ]);
  });

  it("minimises the repeat penalty when repeats are unavoidable", () => {
    // everyone graded by grader 1 on the previous task; student 100 by grader 2 two tasks back
    const s = students(4, { 100: { 1: 1, 2: 2 }, 101: { 1: 1 }, 102: { 1: 1 }, 103: { 1: 1 } });
    const plan = planDistribution(s, graders(2));
    expect(plan.repeats).toBe(2);
    expect(plan.assignments.find((a) => a.studentId === 100)?.graderId).toBe(1);
  });

  it("never gives a student to a forbidden grader; reports who could not be placed", () => {
    const s: PlanStudent[] = [
      { id: 1, prior: new Map(), forbidden: [1] },
      { id: 2, prior: new Map(), forbidden: [1, 2] },
    ];
    const plan = planDistribution(s, graders(2));
    expect(plan.assignments).toEqual([{ studentId: 1, graderId: 2, repeat: false, level: null }]);
    expect(plan.unassigned).toEqual([2]);
  });
});

describe("reassign suggestions", () => {
  it("lists graders below their fair share first, then those without a repeat pair", () => {
    const g = [
      { id: 1, load: 8, target: 8 },
      { id: 2, load: 6, target: 8 },
      { id: 3, load: 7, target: 8 },
      { id: 4, load: 7, target: 8 },
    ];
    const out = suggestGraders(g, { prior: new Map([[3, 1]]), forbidden: [2] });
    expect(out.map((x) => x.graderId)).toEqual([4, 3, 1, 2]);
    expect(out[0]).toMatchObject({ canTake: 1, distance: null, confirm: false });
    expect(out[1]).toMatchObject({ distance: 1, level: "strong", confirm: true });
    expect(out.at(-1)).toMatchObject({ forbidden: true, canTake: 2 });
  });
});
