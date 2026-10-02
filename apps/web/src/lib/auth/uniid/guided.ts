import { audit } from "@/lib/audit";
import type { Db } from "@/lib/db/db";
import type { GuidedActionRequest } from "./relay-client";
import type { GuidedStepView } from "./view";

export const GUIDED_STEP_ACTION = "login.guided_step";
export const MAX_GUIDED_VALUE = 200;
const MAX_HANDLE = 100;

/** A guided step was shown to a user. Only the masked title and headings are kept: never the screenshot. */
export function auditGuidedStep(db: Pick<Db, "insert">, step: GuidedStepView, now: Date = new Date()): void {
  audit(db, { actorId: null, action: GUIDED_STEP_ACTION, target: `step:${step.id}`, meta: { title: step.title, headings: step.headings } }, now);
}

/**
 * The body of a guided action from the browser: a step number, a control number and, for text fields, the text.
 * Nothing else is forwarded (no selectors, no URLs): the relay re-finds the control itself.
 */
export function parseGuidedAction(body: Record<string, unknown>): GuidedActionRequest | null {
  const { step, handle, value, ...rest } = body;
  if (Object.keys(rest).length > 0) return null;
  if (typeof step !== "number" || !Number.isInteger(step) || step < 0) return null;
  if (typeof handle !== "number" || !Number.isInteger(handle) || handle < 0 || handle >= MAX_HANDLE) return null;
  if (value === undefined) return { step, handle };
  if (typeof value !== "string" || value.length > MAX_GUIDED_VALUE) return null;
  return { step, handle, value };
}
