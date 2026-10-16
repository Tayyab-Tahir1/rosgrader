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
    // student 100 met grader 1 two tasks back and grader 2 three back; 101 met grader 2 two back: one slot each
    const s = students(2, { 100: { 1: 2, 2: 3 }, 101: { 2: 2 } });
    const plan = planDistribution(s, graders(2));
    expect(plan.repeats).toBe(1);
    expect(plan.assignments.map((a) => [a.studentId, a.graderId, a.level])).toEqual([
      [100, 2, "light"],
      [101, 1, null],
    ]);
  });

  it("S46: a previous-task repeat is worse than any uneven split — everyone goes to the other grader", () => {
    // everyone was with grader 1 on the previous task (graded or only assigned); student 100 with grader 2 two tasks back
    const s = students(4, { 100: { 1: 1, 2: 2 }, 101: { 1: 1 }, 102: { 1: 1 }, 103: { 1: 1 } });
    const plan = planDistribution(s, graders(2));
    expect(plan.repeatsByLevel).toEqual({ strong: 0, medium: 1, light: 0 });
    expect(plan.loads).toEqual(new Map([[1, 0], [2, 4]]));
  });

  it("S46: a lone arrival goes past the previous-task grader even to someone well above their share", () => {
    const plan = planDistribution(students(1, { 100: { 1: 1 } }), graders(2, [{ load: 0 }, { load: 5 }]));
    expect(plan.assignments).toEqual([{ studentId: 100, graderId: 2, repeat: false, level: null }]);
  });

  it("S46: the previous-task grader only as a last resort — when every other grader is forbidden", () => {
    const s: PlanStudent[] = [{ id: 100, prior: new Map([[1, 1]]), forbidden: [2, 3] }];
    expect(planDistribution(s, graders(3)).assignments).toEqual([{ studentId: 100, graderId: 1, repeat: true, level: "strong" }]);
    expect(planDistribution(s, graders(3), { strongRepeats: "last_resort" }).repeatsByLevel).toEqual({ strong: 1, medium: 0, light: 0 });
  });

  it("S46: or when every other grader is at their cap; before the deadline (\"wait\") the student waits instead", () => {
    const s = students(1, { 100: { 1: 1 } });
    const capped = graders(2, [{ cap: 2 }, { cap: 1, load: 1 }]);
    expect(planDistribution(s, capped).assignments).toEqual([{ studentId: 100, graderId: 1, repeat: true, level: "strong" }]);
    const waiting = planDistribution(s, capped, { strongRepeats: "wait" });
    expect(waiting.assignments).toEqual([]);
    expect(waiting.unassigned).toEqual([100]);
    // with room elsewhere "wait" places the student as usual
    expect(planDistribution(s, graders(2, [{ cap: 2 }, { cap: 2 }]), { strongRepeats: "wait" }).assignments[0].graderId).toBe(2);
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

describe("one student at a time (S37 automatic distribution)", () => {
  it("a lone arrival skips the next-in-line grader when they graded the student on the previous task", () => {
    // 2 + 2 + 2 already: grader 1 is next for the +1, but graded student 100 last task
    const plan = planDistribution(students(1, { 100: { 1: 1 } }), graders(3, [{ load: 2 }, { load: 2 }, { load: 2 }]));
    expect(plan.assignments).toEqual([{ studentId: 100, graderId: 2, repeat: false, level: null }]);
    expect(plan.targets).toEqual(new Map([[1, 2], [2, 3], [3, 2]]));
  });

  it("without a repeat the +1 rotation decides, as for a whole batch", () => {
    const g = graders(3, [{ load: 2, gotExtraLast: true }, { load: 2, courseTotal: 9 }, { load: 2, courseTotal: 4 }]);
    expect(planDistribution(students(1), g).assignments[0].graderId).toBe(3);
  });

  it("arrivals one by one end as even as one batch, and nobody gets a second +1 before the rest", () => {
    let g = graders(4);
    for (let i = 0; i < 11; i++) {
      const plan = planDistribution([{ id: 100 + i, prior: new Map() }], g);
      g = g.map((x) => ({ ...x, load: plan.loads.get(x.id)! }));
      const loads = g.map((x) => x.load);
      expect(Math.max(...loads) - Math.min(...loads)).toBeLessThanOrEqual(1);
    }
    expect(g.map((x) => x.load)).toEqual([3, 3, 3, 2]);
  });

  it("the rotation stays a tie-break with many graders (rank sums never outweigh a repeat)", () => {
    const many = graders(40, Array.from({ length: 40 }, () => ({ load: 1 })));
    // 39 newcomers → 39 of the 40 get a +1; the student's previous grader (rank 0) should be the one left out
    const batch = Array.from({ length: 39 }, (_, i) => ({ id: 100 + i, prior: new Map(i === 0 ? [[1, 3]] : []) }));
    const plan = planDistribution(batch, many);
    expect(plan.repeats).toBe(0);
  });
});

describe("busy graders (S37)", () => {
  it("sit the plan out while others can take the students; the split among the rest stays fair", () => {
    const plan = planDistribution(students(5), graders(3, [{ busy: true }]));
    expect(plan.deferred).toEqual([1]);
    expect(plan.loads).toEqual(new Map([[1, 0], [2, 3], [3, 2]]));
  });

  it("everyone busy: everyone waits", () => {
    const plan = planDistribution(students(3), graders(3, [{ busy: true }, { busy: true }, { busy: true }]));
    expect(plan.deferred).toEqual([1, 2, 3]);
    expect(plan.unassigned).toEqual([100, 101, 102]);
  });

  it("a cap is a hard limit: what nobody may take stays unassigned (S38)", () => {
    const plan = planDistribution(students(10), graders(3, [{ cap: 2 }, { cap: 3, load: 1 }, { cap: 3 }]));
    expect(plan.loads).toEqual(new Map([[1, 2], [2, 3], [3, 3]]));
    expect(plan.unassigned).toHaveLength(3);
  });

  it("a cap that stops the +1 slot gives it to someone else, and targets say so", () => {
    // 5 students, 2 graders: 3 + 2; grader 1 (first for the +1) may hold only 2
    const plan = planDistribution(students(5), graders(2, [{ cap: 2 }, { cap: 3 }]));
    expect(plan.loads).toEqual(new Map([[1, 2], [2, 3]]));
    expect(plan.targets).toEqual(new Map([[1, 2], [2, 3]]));
    expect(plan.extras).toEqual([2]);
  });

  it("a cap still leaves the repeat-free choice among those with room", () => {
    const plan = planDistribution(students(1, { 100: { 1: 1 } }), graders(2, [{ cap: 1 }, { cap: 1 }]));
    expect(plan.assignments[0].graderId).toBe(2);
  });
});

describe("uneven starting loads (S38)", () => {
  it("fills the lowest loads first when someone is already above the even level", () => {
    // 7 · 6 · 0 · 0 + 9 new: the two empty graders rise to 4 and one gets the +1 → 7 · 6 · 5 · 4 (not 7 · 6 · 9 · 0)
    const plan = planDistribution(students(9), graders(4, [{ load: 7 }, { load: 6 }]));
    expect([plan.loads.get(3), plan.loads.get(4)].sort()).toEqual([4, 5]);
    expect(plan.targets.get(1)).toBe(7);
  });

  it("whoever receives students ends at most 1 above the lowest final load (randomised)", () => {
    let seed = 38;
    const rand = () => ((seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648) / 2_147_483_648);
    for (let run = 0; run < 300; run++) {
      const g = 2 + Math.floor(rand() * 7);
      const n = 1 + Math.floor(rand() * 30);
      const prior: Record<number, Record<number, number>> = {};
      for (let i = 0; i < n; i++) {
        prior[100 + i] = {};
        // S46: two or three back only — a previous-task pair outweighs the even split (see below)
        for (let j = 1; j <= g; j++) if (rand() < 0.5) prior[100 + i][j] = 2 + Math.floor(rand() * 2);
      }
      const start = Array.from({ length: g }, () => ({ load: Math.floor(rand() * 8) }));
      const plan = planDistribution(students(n, prior), graders(g, start));
      const low = Math.min(...plan.loads.values());
      for (const a of plan.assignments) expect(plan.loads.get(a.graderId)!).toBeLessThanOrEqual(low + 1);
      expect(plan.assignments).toHaveLength(n);
    }
  });
});

describe("fairness under heavy repeat pressure (randomised)", () => {
  let seed = 37;
  const rand = () => ((seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648) / 2_147_483_648);
  const randomPrior = (n: number, g: number, distances: number[], chance = 0.6) => {
    const prior: Record<number, Record<number, number>> = {};
    for (let i = 0; i < n; i++) {
      prior[100 + i] = {};
      for (let j = 1; j <= g; j++) if (rand() < chance) prior[100 + i][j] = distances[Math.floor(rand() * distances.length)];
    }
    return prior;
  };

  it("stays within ±1 from even loads whatever the older (two or three back) repeat pairs", () => {
    for (let run = 0; run < 400; run++) {
      const g = 2 + Math.floor(rand() * 8);
      const n = 1 + Math.floor(rand() * 40);
      const base = Math.floor(rand() * 3);
      const plan = planDistribution(students(n, randomPrior(n, g, [2, 3])), graders(g, Array.from({ length: g }, () => ({ load: base }))));
      const loads = [...plan.loads.values()];
      expect(Math.max(...loads) - Math.min(...loads)).toBeLessThanOrEqual(1);
      expect(plan.assignments).toHaveLength(n);
    }
  });

  it("S46: never a previous-task repeat while another grader may take the student (forbidden pairs and caps too)", () => {
    for (let run = 0; run < 300; run++) {
      const g = 2 + Math.floor(rand() * 6);
      const n = 1 + Math.floor(rand() * 30);
      const prior = randomPrior(n, g, [1, 1, 1, 2, 3], 0.8);
      const s = students(n, prior).map((st) => (rand() < 0.2 ? { ...st, forbidden: [1 + Math.floor(rand() * g)] } : st));
      const caps = rand() < 0.5;
      const gs = graders(g, Array.from({ length: g }, () => ({ load: Math.floor(rand() * 4), ...(caps ? { cap: 3 + Math.floor(rand() * 6) } : {}) })));
      for (const mode of ["last_resort", "wait"] as const) {
        const plan = planDistribution(s, gs, { strongRepeats: mode });
        const loads = new Map(plan.loads);
        for (const a of plan.assignments) {
          if (a.level !== "strong") continue;
          expect(mode).toBe("last_resort");
          // every grader the student could have gone to without a previous-task repeat was forbidden or full
          const st = s.find((x) => x.id === a.studentId)!;
          for (const other of gs) {
            if (other.id === a.graderId || st.forbidden?.includes(other.id) || st.prior.get(other.id) === 1) continue;
            expect(other.cap !== undefined && loads.get(other.id)! >= other.cap).toBe(true);
          }
        }
        if (mode === "wait") expect(plan.repeatsByLevel.strong).toBe(0);
        else if (!caps && s.every((st) => !st.forbidden)) expect(plan.assignments).toHaveLength(n);
      }
    }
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
