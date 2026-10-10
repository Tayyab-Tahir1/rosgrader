"use client";

import { CloudDownload, LoaderCircle } from "lucide-react";
import { useEffect, useRef, useState, useTransition } from "react";
import { Input } from "@/components/ui/input";
import type { AnswerValue, Unit } from "@/lib/rubrics/model";
import { cn } from "@/lib/utils";

/** "Get from Moodle": the code and where it was found, or why there is none. */
export interface StudentCodeLookupResult {
  code?: string;
  from?: "record" | "moodle" | "files";
  error?: string;
}

/** S44: what the sheet knows about the student's code, for the Student item. */
export interface StudentCodeAssist {
  /** The code on the student's record (from Moodle, the workbook, a package name or an admin); null: none yet. */
  recorded: string | null;
  lookup?: () => Promise<StudentCodeLookupResult>;
}

const SIX_DIGITS = /^\d{6}$/;
const sixDigitRuns = (value: string): string[] => value.match(/(?<!\d)\d{6}(?!\d)/g) ?? [];
const holdsCode = (value: string, code: string) => value === code || sixDigitRuns(value).includes(code);
const FOUND_IN: Record<NonNullable<StudentCodeLookupResult["from"]>, string> = {
  record: "on the student's record",
  moodle: "in Moodle (the student's ID number)",
  files: "in the student's submitted ias0220_ file name",
};

interface StudentCodeFieldProps {
  unit: Unit;
  name: string;
  labelId: string;
  value: AnswerValue | undefined;
  assist: StudentCodeAssist;
  onChange: (v: AnswerValue) => void;
}

/**
 * S44: the sheet's Student item while grading — the student's code from their record, editable: the grader may correct
 * it, type it when the record has none, or fetch it from Moodle. The form's list (a dropdown) is offered as suggestions
 * but doesn't limit it: a code the list lacks (a late enrolment) is fine.
 */
export function StudentCodeField({ unit, name, labelId, value, assist, onChange }: StudentCodeFieldProps) {
  const current = typeof value === "string" ? value : "";
  const typed = current.trim();
  const [looking, startLookup] = useTransition();
  const [lookupNote, setLookupNote] = useState<{ ok: boolean; text: string } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // the lookup lands after other rows may have changed: answer through the latest onChange, not the one clicked
  const latestOnChange = useRef(onChange);
  useEffect(() => {
    latestOnChange.current = onChange;
  });
  const listId = `${name}-codes`;
  const onList = unit.options.some((o) => o.label.trim() === typed);
  const recorded = assist.recorded;
  const wellFormed = typed === "" || onList || SIX_DIGITS.test(typed) || typed === recorded;
  const fromRecord = wellFormed && recorded !== null && typed !== "" && holdsCode(typed, recorded);
  const message = !wellFormed
    ? "A student code is six digits."
    : fromRecord
      ? `From the student's record${unit.options.length > 0 && !onList ? " — not on the form's list, which is fine" : ""}.`
      : recorded !== null
        ? `${typed === "" ? "Empty —" : "Changed from"} the student's record (${recorded}).`
        : typed === ""
          ? "No code on record for this student — type it."
          : "Typed by you (no code on record).";

  const getFromMoodle = () => {
    const lookup = assist.lookup;
    if (!lookup) return;
    setLookupNote(null);
    startLookup(async () => {
      const r = await lookup().catch((): StudentCodeLookupResult => ({ error: "Moodle could not be asked — try again." }));
      if (r.code) {
        latestOnChange.current(r.code);
        setLookupNote({ ok: true, text: `Found ${FOUND_IN[r.from ?? "moodle"]}: ${r.code}.` });
        // the button goes once the record has the code: keep the keyboard in the field
        inputRef.current?.focus();
      } else setLookupNote({ ok: false, text: r.error ?? "Moodle has no code for this student — type it in." });
    });
  };

  return (
    <div className="grid gap-1" data-testid="student-code-field">
      <Input
        ref={inputRef}
        id={name}
        aria-labelledby={labelId}
        aria-describedby={`${name}-note`}
        aria-invalid={!wellFormed || undefined}
        value={current}
        list={unit.options.length > 0 ? listId : undefined}
        inputMode="numeric"
        autoComplete="off"
        spellCheck={false}
        placeholder="six digits"
        onChange={(e) => onChange(e.target.value)}
        className="w-full max-w-xs font-mono"
        data-testid="student-code-input"
      />
      {unit.options.length > 0 && (
        <datalist id={listId}>
          {unit.options.map((o) => (
            <option key={o.label} value={o.label} />
          ))}
        </datalist>
      )}
      <p id={`${name}-note`} className={cn("flex flex-wrap items-center gap-x-1.5 text-xs", wellFormed ? "text-ink-2" : "text-danger")} data-testid="student-code-note">
        <span aria-live="polite">{message}</span>
        {recorded !== null && !fromRecord && (
          <button
            type="button"
            onClick={() => onChange(recorded)}
            aria-label={`Use the code on the student's record, ${recorded}`}
            className="rounded-[var(--p-radius-1)] px-1 text-accent hover:bg-accent-soft hover:text-accent-hover"
            data-testid="student-code-use-record"
          >
            Use {recorded}
          </button>
        )}
        {recorded === null && assist.lookup && (
          <button
            type="button"
            onClick={getFromMoodle}
            disabled={looking}
            className="inline-flex items-center gap-1 rounded-[var(--p-radius-1)] px-1 text-accent hover:bg-accent-soft hover:text-accent-hover disabled:opacity-60"
            data-testid="student-code-moodle"
          >
            {looking ? <LoaderCircle className="size-3 animate-spin motion-reduce:animate-none" aria-hidden /> : <CloudDownload className="size-3" aria-hidden />}
            {looking ? "Asking Moodle…" : "Get from Moodle"}
          </button>
        )}
      </p>
      {/* always in the page, so screen readers announce what the lookup found */}
      <p role="status" className={cn("text-xs", lookupNote?.ok ? "text-pass" : "text-warn")} data-testid="student-code-lookup-note">
        {lookupNote?.text}
      </p>
    </div>
  );
}
