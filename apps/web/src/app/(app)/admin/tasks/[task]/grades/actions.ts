"use server";

import { revalidatePath } from "next/cache";
import type { AdjustState } from "@/components/grades/AdjustmentDialogs";
import { actorOf, requireAdmin } from "@/lib/auth/server";
import { AccessDeniedError, DomainError } from "@/lib/auth/types";
import { getDb } from "@/lib/db/db";
import { addAdjustment, clearOverride, recomputeLatePenalties, removeAdjustment, setOverride } from "@/lib/grades/adjustments";

function id(value: FormDataEntryValue | null): number {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n <= 0) throw new DomainError("invalid_id", "Invalid id");
  return n;
}

function number(value: FormDataEntryValue | null): number {
  const s = String(value ?? "").trim().replace(",", ".").replace("−", "-");
  return s === "" ? Number.NaN : Number(s);
}

async function run(fn: (actor: ReturnType<typeof actorOf>) => number): Promise<AdjustState> {
  const admin = await requireAdmin();
  try {
    const taskId = fn(actorOf(admin));
    revalidatePath(`/admin/tasks/${taskId}/grades`);
    return { ok: true };
  } catch (error) {
    if (error instanceof DomainError || error instanceof AccessDeniedError) return { error: error.message };
    throw error;
  }
}

export async function addAdjustmentAction(_p: AdjustState, fd: FormData): Promise<AdjustState> {
  return run((actor) => {
    const taskId = id(fd.get("taskId"));
    addAdjustment(getDb(), actor, taskId, id(fd.get("studentId")), number(fd.get("points")), String(fd.get("reason") ?? ""));
    return taskId;
  });
}

export async function removeAdjustmentAction(_p: AdjustState, fd: FormData): Promise<AdjustState> {
  return run((actor) => {
    removeAdjustment(getDb(), actor, id(fd.get("adjustmentId")));
    return id(fd.get("taskId"));
  });
}

export async function setOverrideAction(_p: AdjustState, fd: FormData): Promise<AdjustState> {
  return run((actor) => {
    const taskId = id(fd.get("taskId"));
    setOverride(getDb(), actor, taskId, id(fd.get("studentId")), number(fd.get("value")), String(fd.get("reason") ?? ""));
    return taskId;
  });
}

export async function clearOverrideAction(_p: AdjustState, fd: FormData): Promise<AdjustState> {
  return run((actor) => {
    const taskId = id(fd.get("taskId"));
    clearOverride(getDb(), actor, taskId, id(fd.get("studentId")));
    return taskId;
  });
}

export async function recomputeAction(fd: FormData): Promise<void> {
  const admin = await requireAdmin();
  const taskId = id(fd.get("taskId"));
  recomputeLatePenalties(getDb(), actorOf(admin), taskId);
  revalidatePath(`/admin/tasks/${taskId}/grades`);
}
