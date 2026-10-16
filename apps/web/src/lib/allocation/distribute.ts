/**
 * Pure allocation planner (PLAN §3 "Allocation (updated)" + "Balancing"):
 * - fair targets: everyone gets ⌊total/g⌋, the remainder r goes as +1 to r people — those who got the +1 on the
 *   previous task go last, ties by fewer students this course, then id (rotates the +1 across tasks);
 * - students are then assigned within those capacities minimising the repeat penalty, exactly (min-cost flow; the
 *   numbers are tiny: ~70 students × ~10 graders). S37: who gets the +1 is part of that flow, with the rotation order
 *   as the tie-break, so a student placed on their own (automatic distribution) still avoids a repeat. S27: a repeat
 *   two / three back costs 2 / 1 (×10 in the flow), below any overflow, so the split stays within ±1 and older repeats
 *   are only avoided where the split allows;
 * - S46: a previous-task repeat (graded, or only allocated there) costs more than every other cost of the plan together:
 *   the student goes to anyone else who may take them, however uneven that makes the split, and to the previous grader
 *   only when nobody else can (forbidden or at their cap) — or, with `strongRepeats: "wait"` (before the deadline),
 *   not at all: the student stays unassigned.
 */
import { type RotationLevel, rotationLevel } from "./rotation-level";

export interface PlanGrader {
  id: number;
  /** Students already allocated to this grader on this task. */
  load: number;
  /** Students allocated to this grader across the course so far (tie-break for the +1). */
  courseTotal: number;
  /** Got the +1 of the remainder on the previous task's distribution. */
  gotExtraLast: boolean;
  /**
   * S37 automatic distribution, before the deadline: still grading an earlier queue. Gets nothing in this plan (the
   * students wait when nobody else can take them) and catches up later: the fair share counts every grader.
   */
  busy?: boolean;
  /** S38 automatic distribution, before the deadline: the most students this grader may hold (their expected share). */
  cap?: number;
}

export interface PlanStudent {
  id: number;
  /** graderId → closest distance (1–3, 1 = the previous task) at which that grader graded (or held, S46) this student. */
  prior: ReadonlyMap<number, number>;
  /** Graders who must not get this student (e.g. the grader who dropped them). */
  forbidden?: readonly number[];
}

export interface PlanAssignment {
  studentId: number;
  graderId: number;
  /** The grader graded this student before (a repeat pair the planner could not avoid). */
  repeat: boolean;
  /** How recent that repeat is (null without one). */
  level: RotationLevel | null;
}

export interface Plan {
  assignments: PlanAssignment[];
  /** Target load per grader after the plan (their fair share). */
  targets: Map<number, number>;
  /** Final load per grader (existing + new). */
  loads: Map<number, number>;
  /** Graders holding the +1 of the remainder after the plan (what the next task rotates on). */
  extras: number[];
  repeats: number;
  repeatsByLevel: Record<RotationLevel, number>;
  /** Students no allowed grader could take. */
  unassigned: number[];
  /** S37: busy graders left out of this plan (they catch up on later arrivals). */
  deferred: number[];
}

/** Order in which graders receive the +1 of an uneven split. */
export function extraOrder(graders: readonly PlanGrader[]): PlanGrader[] {
  return [...graders].sort(
    (a, b) => Number(a.gotExtraLast) - Number(b.gotExtraLast) || a.courseTotal - b.courseTotal || a.id - b.id,
  );
}

/** Fair share of `total` students among the graders: ⌊total/g⌋ each, +1 for the first r in `extraOrder`. */
export function fairTargets(total: number, graders: readonly PlanGrader[]): { targets: Map<number, number>; extras: number[] } {
  const targets = new Map<number, number>();
  if (graders.length === 0) return { targets, extras: [] };
  const base = Math.floor(total / graders.length);
  const r = total % graders.length;
  const extras = extraOrder(graders)
    .slice(0, r)
    .map((g) => g.id);
  for (const g of graders) targets.set(g.id, base + (extras.includes(g.id) ? 1 : 0));
  return { targets, extras };
}

/** Overflow beyond the fair target is allowed but costs more than any repeat pair, rising with the final load. */
const OVERFLOW_COST = 1000;
const OVERFLOW_STEP = 50;
/**
 * S37: costs are scaled so the +1's rotation order (rank 0…g-1, summed over < g slots) only breaks ties — any repeat
 * outweighs it for up to ~300 graders: a student who arrives on their own goes to whichever grader with room did not
 * grade them before, and the +1 rotation decides among the rest.
 */
const SCALE = 10_000;
/**
 * Repeat penalty per level (×10); the surcharge orders the reassign suggestions. In the flow a previous-task repeat
 * costs a tier above everything else instead (S46, `planAmong`).
 */
const PENALTY: Record<RotationLevel, number> = { strong: 3, medium: 2, light: 1 };
const STRONG_SURCHARGE = 500;

/** S46: before the deadline a student whose only possible grader had them on the previous task waits ("wait"). */
export interface PlanOptions {
  strongRepeats?: "last_resort" | "wait";
}

/** Repeat cost of giving a student to a grader who graded them `distance` tasks back (undefined: never). */
export function repeatCost(distance: number | undefined): number {
  const level = distance === undefined ? null : rotationLevel(distance);
  if (!level) return 0;
  return PENALTY[level] * 10 + (level === "strong" ? STRONG_SURCHARGE : 0);
}

const noRepeats = (): Record<RotationLevel, number> => ({ strong: 0, medium: 0, light: 0 });

interface Edge {
  to: number;
  cap: number;
  cost: number;
  rev: number;
}

/** Successive-shortest-path min-cost max-flow (Bellman–Ford; costs are small non-negative integers). */
function minCostFlow(nodes: number, edges: Edge[][], s: number, t: number): void {
  for (;;) {
    const dist = new Array<number>(nodes).fill(Infinity);
    const prev = new Array<[number, number] | null>(nodes).fill(null);
    dist[s] = 0;
    for (let changed = true, i = 0; changed && i < nodes; i++) {
      changed = false;
      for (let u = 0; u < nodes; u++) {
        if (dist[u] === Infinity) continue;
        edges[u].forEach((e, k) => {
          if (e.cap > 0 && dist[u] + e.cost < dist[e.to]) {
            dist[e.to] = dist[u] + e.cost;
            prev[e.to] = [u, k];
            changed = true;
          }
        });
      }
    }
    if (dist[t] === Infinity) return;
    for (let v = t; v !== s; ) {
      const [u, k] = prev[v]!;
      edges[u][k].cap -= 1;
      edges[v][edges[u][k].rev].cap += 1;
      v = u;
    }
  }
}

/**
 * Assign `students` to `graders`. `totalAfter` = students on this task after the plan (existing allocations +
 * these), which fixes everyone's fair target. Deterministic for the same input.
 */
export function planDistribution(students: readonly PlanStudent[], graders: readonly PlanGrader[], opts: PlanOptions = {}): Plan {
  const free = graders.filter((g) => !g.busy);
  if (free.length === graders.length) return planAmong(students, graders, opts);
  // busy graders sit the plan out; with nobody free, everyone waits
  const plan = planAmong(students, free, opts);
  const busy = graders.filter((g) => g.busy);
  const loads = new Map([...busy.map((g): [number, number] => [g.id, g.load]), ...plan.loads]);
  const targets = new Map([...busy.map((g): [number, number] => [g.id, g.load]), ...plan.targets]);
  // the +1 holders among those who took work (busy graders at 0 would make everyone else look like a +1 holder)
  return { ...plan, loads, targets, deferred: busy.map((g) => g.id).sort((a, b) => a - b) };
}

function planAmong(students: readonly PlanStudent[], graders: readonly PlanGrader[], opts: PlanOptions): Plan {
  const existing = graders.reduce((s, g) => s + g.load, 0);
  const total = existing + students.length;
  const loads = new Map(graders.map((g) => [g.id, g.load]));
  const sortedStudents = [...students].sort((a, b) => a.id - b.id);
  const sortedGraders = [...graders].sort((a, b) => a.id - b.id);
  if (sortedGraders.length === 0 || sortedStudents.length === 0 || sortedGraders.every((g) => g.cap !== undefined && g.load >= g.cap)) {
    return { assignments: [], targets: fairTargets(total, graders).targets, loads, extras: plusOneHolders(loads), repeats: 0, repeatsByLevel: noRepeats(), unassigned: sortedStudents.map((s) => s.id), deferred: [] };
  }
  // everyone below the even level may rise to it for free (⌊total/g⌋ when nobody is above it); the remainder's +1 slots
  // cost OVERFLOW_COST plus the grader's place in the +1 rotation, so the flow hands out exactly the remainder and
  // picks, among those with room, whoever avoids a repeat
  const { level: base, remainder } = waterLevel(sortedGraders, sortedStudents.length);
  const rank = new Map(extraOrder(sortedGraders).map((g, i) => [g.id, i]));

  // nodes: 0 = source, 1..S = students, S+1..S+G = graders, S+G+1 = sink
  const S = sortedStudents.length;
  const G = sortedGraders.length;
  const sink = S + G + 1;
  // S46: one previous-task repeat outweighs the rest of any plan — S students, each on at most the dearest overflow slot
  // plus a medium repeat (the rank stays below SCALE). ~70 students and loads stay ~1e10 in the flow, far below 2^53.
  const maxSlot = 2 * OVERFLOW_COST + OVERFLOW_STEP * (Math.max(...sortedGraders.map((g) => g.load)) + 2 * S + 1);
  const strongTier = S * (maxSlot + repeatCost(2) + 1) + 1;
  const edges: Edge[][] = Array.from({ length: sink + 1 }, () => []);
  const add = (u: number, v: number, c: number, cost: number) => {
    edges[u].push({ to: v, cap: c, cost, rev: edges[v].length });
    edges[v].push({ to: u, cap: 0, cost: -cost, rev: edges[u].length - 1 });
  };
  sortedStudents.forEach((st, i) => {
    add(0, 1 + i, 1, 0);
    sortedGraders.forEach((g, j) => {
      if (st.forbidden?.includes(g.id)) return;
      const d = st.prior.get(g.id);
      if (d === 1 && opts.strongRepeats === "wait") return;
      // the repeat penalty by distance; ties resolve by id order (deterministic)
      add(1 + i, S + 1 + j, 1, (d === 1 ? strongTier + repeatCost(1) : repeatCost(d)) * SCALE);
    });
  });
  const plusOneEdge = new Map<number, Edge>();
  sortedGraders.forEach((g, j) => {
    // S38: a cap is a hard limit on the grader's load; students nobody can take stay unassigned
    const cap = g.cap ?? Infinity;
    const free = Math.max(0, Math.min(base, cap) - g.load);
    add(S + 1 + j, sink, free, 0);
    let held = g.load + free;
    if (remainder > 0 && g.load <= base && held < cap) {
      add(S + 1 + j, sink, 1, OVERFLOW_COST * SCALE + (rank.get(g.id) ?? 0));
      plusOneEdge.set(g.id, edges[S + 1 + j][edges[S + 1 + j].length - 1]);
      held += 1;
    }
    // Only used when the fair capacities cannot place everyone (someone above target, or forbidden pairs):
    // the k-th extra student costs more the fuller that grader already is, so overflow spreads evenly.
    for (let k = 1; k <= S && held + k <= cap; k++) add(S + 1 + j, sink, 1, (2 * OVERFLOW_COST + OVERFLOW_STEP * (held + k)) * SCALE);
  });
  minCostFlow(sink + 1, edges, 0, sink);
  // the fair share each grader ends with: the even level (or what they already held above it), +1 for a remainder slot
  const targets = new Map(sortedGraders.map((g) => [g.id, Math.max(g.load, Math.min(base, g.cap ?? Infinity)) + (plusOneEdge.get(g.id)?.cap === 0 ? 1 : 0)]));

  const assignments: PlanAssignment[] = [];
  const unassigned: number[] = [];
  sortedStudents.forEach((st, i) => {
    const e = edges[1 + i].find((x) => x.to > S && x.to <= S + G && x.cap === 0);
    if (!e) {
      unassigned.push(st.id);
      return;
    }
    const g = sortedGraders[e.to - S - 1];
    const d = st.prior.get(g.id);
    const level = d === undefined ? null : rotationLevel(d);
    assignments.push({ studentId: st.id, graderId: g.id, repeat: level !== null, level });
    loads.set(g.id, (loads.get(g.id) ?? 0) + 1);
  });
  const repeatsByLevel = noRepeats();
  for (const a of assignments) if (a.level) repeatsByLevel[a.level] += 1;
  return { assignments, targets, loads, extras: plusOneHolders(loads), repeats: assignments.filter((a) => a.repeat).length, repeatsByLevel, unassigned, deferred: [] };
}

/**
 * The even level `n` new students raise the lowest loads to (water-filling; nobody's load goes down, caps hold):
 * the highest level whose top-ups fit, and how many students are left for +1s at that level. With nobody above
 * ⌊total/g⌋ this is exactly ⌊total/g⌋ and total mod g. S38: before, someone already above that left spare room below
 * it, and who got the spare room was decided by id order (7 · 5 · 5 · 5 · 5 · 5 · 2 · 6).
 */
function waterLevel(graders: readonly PlanGrader[], n: number): { level: number; remainder: number } {
  const room = (level: number) => graders.reduce((sum, g) => sum + Math.max(0, Math.min(level, g.cap ?? Infinity) - g.load), 0);
  const top = Math.max(...graders.map((g) => g.load)) + n;
  let level = 0;
  for (let l = 1; l <= top && room(l) <= n; l++) level = l;
  return { level, remainder: n - room(level) };
}

/** Who holds the +1 of an uneven split: loads above ⌊total/g⌋ (empty when everyone has the same). */
export function plusOneHolders(loads: ReadonlyMap<number, number>): number[] {
  if (loads.size === 0) return [];
  const total = [...loads.values()].reduce((s, n) => s + n, 0);
  const base = Math.floor(total / loads.size);
  return [...loads]
    .filter(([, n]) => n > base)
    .map(([id]) => id)
    .sort((a, b) => a - b);
}

/** "9 · 9 · 8 · 8 · 8" — loads in descending order, as the preview shows them. */
export function loadSummary(loads: Map<number, number>): string {
  return [...loads.values()].sort((a, b) => b - a).join(" · ");
}

export interface GraderSuggestion {
  graderId: number;
  load: number;
  target: number;
  /** How many more students this grader can take before reaching their fair share (≥ 0). */
  canTake: number;
  /** Closest distance at which this grader graded the student (null: not in the last three tasks). */
  distance: number | null;
  level: RotationLevel | null;
  /** Assigning asks the admin to confirm first (a strong or medium repeat). */
  confirm: boolean;
  forbidden: boolean;
}

/** Reassign dialog order: below fair share first (largest gap), then no repeat, then older repeats, lighter load, id. */
export function suggestGraders(
  graders: readonly { id: number; load: number; target: number }[],
  student: Pick<PlanStudent, "prior" | "forbidden">,
): GraderSuggestion[] {
  return graders
    .map((g) => ({
      graderId: g.id,
      load: g.load,
      target: g.target,
      canTake: Math.max(0, g.target - g.load),
      distance: student.prior.get(g.id) ?? null,
      level: rotationLevel(student.prior.get(g.id) ?? 0),
      confirm: (student.prior.get(g.id) ?? Infinity) <= 2,
      forbidden: student.forbidden?.includes(g.id) ?? false,
    }))
    .sort(
      (a, b) =>
        Number(a.forbidden) - Number(b.forbidden) ||
        b.canTake - a.canTake ||
        repeatCost(a.distance ?? undefined) - repeatCost(b.distance ?? undefined) ||
        a.load - b.load ||
        a.graderId - b.graderId,
    );
}
