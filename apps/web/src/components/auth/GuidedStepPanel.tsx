import { Loader2 } from "lucide-react";
import type { FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { GuidedControlView, GuidedStepView } from "@/lib/auth/uniid/view";

export interface GuidedStepPanelProps {
  step: GuidedStepView;
  /** Base64 PNG of the page (the step itself carries it only the first time). */
  screenshot: string | null;
  /** Act on a control by its number; `value` for text fields. */
  onAction: (handle: number, value?: string) => void;
  onCancel?: () => void;
  busy?: boolean;
  timeLeft?: string;
}

const FIELD_INPUT_MODE = { text: "text", tel: "tel", number: "numeric" } as const;

function altText(step: GuidedStepView): string {
  const said = step.headings.length > 0 ? step.headings.join(". ") : step.title || "the page";
  return `What Microsoft is asking: ${said}`;
}

function Field({ control, busy, onAction }: { control: GuidedControlView & { kind: "text" | "tel" | "number" }; busy?: boolean; onAction: GuidedStepPanelProps["onAction"] }) {
  const id = `guided-field-${control.handle}`;
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const value = String(new FormData(form).get("value") ?? "");
    if (!value) return;
    onAction(control.handle, value);
    form.reset();
  };
  return (
    <form className="grid gap-1.5" onSubmit={onSubmit}>
      <Label htmlFor={id}>{control.label || "Answer"}</Label>
      <div className="flex gap-2">
        <Input id={id} name="value" inputMode={FIELD_INPUT_MODE[control.kind]} autoComplete="off" maxLength={200} />
        <Button type="submit" disabled={busy}>
          Send
        </Button>
      </div>
    </form>
  );
}

/**
 * A Microsoft page the relay could not handle itself: what the relay sees (password boxes painted over) and the
 * controls it can press for the user. Actions name a control by number only; there is no way to type a password here.
 */
export function GuidedStepPanel({ step, screenshot, onAction, onCancel, busy, timeLeft }: GuidedStepPanelProps) {
  const fields = step.controls.filter((c): c is GuidedControlView & { kind: "text" | "tel" | "number" } => c.kind === "text" || c.kind === "tel" || c.kind === "number");
  const pressable = step.controls.filter((c) => c.kind === "button" || c.kind === "link" || c.kind === "checkbox");
  return (
    <div className="grid gap-4">
      <div>
        <h1 className="text-xl font-semibold tracking-[-0.01em]">Microsoft needs one more step</h1>
        <p className="mt-1 text-[0.8125rem] text-ink-2">
          This is the page Microsoft is showing. Choose an option or answer below; the sign-in continues by itself afterwards. Your password is never shown or typed here.
        </p>
      </div>
      {screenshot ? (
        // eslint-disable-next-line @next/next/no-img-element -- an in-memory PNG that must not be cached or optimised
        <img data-testid="guided-screenshot" src={`data:image/png;base64,${screenshot}`} alt={altText(step)} className="w-full rounded-[var(--panel-radius)] border border-rule" />
      ) : (
        <p className="rounded-[var(--panel-radius)] border border-dashed border-rule-strong p-4 text-sm text-ink-2">The page picture could not be captured. The options below still work.</p>
      )}
      {pressable.length > 0 && (
        <div className="flex flex-wrap gap-2" role="group" aria-label="Options on the page">
          {pressable.map((control) => (
            <Button key={control.handle} type="button" variant={control.kind === "link" ? "outline" : "default"} disabled={busy} onClick={() => onAction(control.handle)}>
              {control.label || (control.kind === "checkbox" ? "Tick the box" : "Continue")}
            </Button>
          ))}
        </div>
      )}
      {fields.map((control) => (
        <Field key={control.handle} control={control} busy={busy} onAction={onAction} />
      ))}
      <p className="flex items-center gap-2 text-xs text-ink-3">
        <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden />
        Updates by itself when the page changes.
        {timeLeft && (
          <span className="ml-auto tabular-nums">
            Time left: <span data-testid="time-left">{timeLeft}</span>
          </span>
        )}
      </p>
      {onCancel && (
        <Button type="button" variant="ghost" size="sm" className="justify-self-start" onClick={onCancel} disabled={busy}>
          Cancel sign-in
        </Button>
      )}
    </div>
  );
}
