"use server";

import { revalidatePath } from "next/cache";
import type { RemindState } from "@/components/allocation/RemindGradersButton";
import type { PreviewState, ReassignState } from "@/components/allocation/types";
import { applyDistribution, previewDistribution, reassignStudent } from "@/lib/allocation/board";
import { loadSummary } from "@/lib/allocation/distribute";
import { actorOf, requireAdmin } from "@/lib/auth/server";
import { AccessDeniedError, DomainError } from "@/lib/auth/types";
import { getDb } from "@/lib/db/db";
import { remindGraders } from "@/lib/mail/notify";
import { kickMailWorker } from "@/lib/mail/worker";
import { DISTRIBUTION_KINDS, type DistributionKind, students, users } from "@/lib/db/schema";

function id(value: FormDataEntryValue | null): number {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n <= 0) throw new DomainError("invalid_id", "Invalid id");
  return n;
}

type ManualKind = Exclude<DistributionKind, "even_out">;

function kindOf(value: FormDataEntryValue | null): ManualKind {
  // S38: "even_out" is made by automatic distribution only
  const k = DISTRIBUTION_KINDS.filter((x): x is ManualKind => x !== "even_out").find((x) => x === value);
  if (!k) throw new DomainError("invalid_kind", "Unknown distribution");
  return k;
}

function refusal(error: unknown): { error: string } {
  if (error instanceof DomainError || error instanceof AccessDeniedError) return { error: error.message };
  throw error;
}

/** Preview of Distribute / Distribute new / Rebalance dropped — nothing is written. */
export async function previewAction(_prev: PreviewState, formData: FormData): Promise<PreviewState> {
  const admin = await requireAdmin();
  try {
    const taskId = id(formData.get("taskId"));
    const kind = kindOf(formData.get("kind"));
    const db = getDb();
    const preview = previewDistribution(db, actorOf(admin), taskId, kind);
    const names = new Map(db.select({ id: users.id, name: users.fullName }).from(users).all().map((u) => [u.id, u.name]));
    const studentNames = new Map(db.select({ id: students.id, name: students.fullName }).from(students).all().map((s) => [s.id, s.name]));
    const before = new Map<number, number>();
    for (const [g, n] of preview.plan.loads) before.set(g, n - preview.plan.assignments.filter((a) => a.graderId === g).length);
    return {
      preview: {
        taskId,
        kind,
        fingerprint: preview.fingerprint,
        summary: loadSummary(preview.plan.loads),
        repeats: preview.plan.repeats,
        repeatsByLevel: preview.plan.repeatsByLevel,
        extras: preview.plan.extras.map((g) => names.get(g) ?? "?"),
        graders: [...preview.plan.loads.entries()]
          .map(([g, after]) => ({
            id: g,
            name: names.get(g) ?? "?",
            before: before.get(g) ?? 0,
            after,
            target: preview.plan.targets.get(g) ?? 0,
          }))
          .sort((a, b) => b.after - a.after || a.name.localeCompare(b.name)),
        assignments: preview.plan.assignments
          .map((a) => ({ student: studentNames.get(a.studentId) ?? `#${a.studentId}`, grader: names.get(a.graderId) ?? "?", repeat: a.repeat, level: a.level }))
          .sort((a, b) => a.student.localeCompare(b.student, "en", { numeric: true })),
        unassigned: preview.plan.unassigned.map((s) => studentNames.get(s) ?? `#${s}`),
      },
    };
  } catch (error) {
    return refusal(error);
  }
}

export async function applyAction(_prev: PreviewState, formData: FormData): Promise<PreviewState> {
  const admin = await requireAdmin();
  try {
    const taskId = id(formData.get("taskId"));
    const plan = applyDistribution(getDb(), actorOf(admin), taskId, kindOf(formData.get("kind")), String(formData.get("fingerprint") ?? ""));
    revalidatePath(`/admin/tasks/${taskId}/allocation`);
    return { applied: plan.assignments.length };
  } catch (error) {
    return refusal(error);
  }
}

export async function reassignAction(_prev: ReassignState, formData: FormData): Promise<ReassignState> {
  const admin = await requireAdmin();
  try {
    const taskId = id(formData.get("taskId"));
    reassignStudent(getDb(), actorOf(admin), taskId, id(formData.get("studentId")), id(formData.get("graderId")), {
      confirmRotation: formData.get("confirmRotation") === "1",
    });
    revalidatePath(`/admin/tasks/${taskId}/allocation`);
    return { ok: true };
  } catch (error) {
    if (error instanceof DomainError && error.code === "rotation_confirm_required") return { error: error.message, needsConfirm: true };
    return refusal(error);
  }
}

export async function remindGradersAction(_prev: RemindState, formData: FormData): Promise<RemindState> {
  const admin = await requireAdmin();
  try {
    const r = remindGraders(getDb(), actorOf(admin), id(formData.get("taskId")));
    kickMailWorker();
    const parts = [`${r.queued} reminder${r.queued === 1 ? "" : "s"} queued`];
    if (r.optedOut) parts.push(`${r.optedOut} opted out`);
    if (r.alreadyToday) parts.push(`${r.alreadyToday} already reminded today`);
    if (r.nothingLeft) parts.push(`${r.nothingLeft} with nothing left`);
    return { message: parts.join(" · ") };
  } catch (error) {
    return refusal(error);
  }
}
