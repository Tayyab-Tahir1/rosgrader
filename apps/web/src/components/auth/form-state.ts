/** What the small account forms' server actions answer (useActionState). */
export interface FormState {
  error?: string;
  saved?: boolean;
}

/** A form that also asks for a name: a refusal echoes it, so the person doesn't type it again. */
export interface NamedFormState extends FormState {
  fullName?: string;
}

/** The two new passwords differ (checked in the browser and again on the server). */
export const MISMATCH = "The two passwords don't match. Type the same password twice.";

export type FormAction<S = FormState> = (prev: S, formData: FormData) => Promise<S>;

/** The alert box the auth pages use for refusals. */
export const ALERT_CLASS = "rounded-[var(--panel-radius)] border border-fail/40 bg-fail-bg px-3 py-2 text-[0.8125rem] text-fail";
/** The matching confirmation box. */
export const OK_CLASS = "rounded-[var(--panel-radius)] border border-pass/40 bg-pass-bg px-3 py-2 text-[0.8125rem] text-pass";
export const PANEL_CLASS = "rounded-[var(--panel-radius)] border border-rule bg-surface p-6";
