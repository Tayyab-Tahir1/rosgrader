"use client";

import { LoaderCircle, Save } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { Item, Rubric, Section } from "@/lib/rubrics/model";
import { cn } from "@/lib/utils";
import type { FixWordingResult } from "../../actions";

interface WordingClientProps {
  versionId: number;
  /** The version's `updatedAt` this page was rendered from; the server refuses a save over a newer fix. */
  openedAt: string;
  content: Rubric;
  /** Current grades made with this version (their answers follow a relabelled option). */
  graded: number;
  backHref: string;
  save: (versionId: number, openedAt: string, content: Rubric) => Promise<FixWordingResult>;
}

interface FieldProps {
  label: string;
  value: string;
  original: string;
  onChange: (value: string) => void;
  multiline?: boolean;
  disabled?: boolean;
  hint?: string;
}

/** One text, with what it was when it differs from the saved version. */
function Field({ label, value, original, onChange, multiline, disabled, hint }: FieldProps) {
  const id = useId();
  const changed = value !== original;
  return (
    <div className="grid gap-1" data-testid="wording-field" data-changed={changed || undefined}>
      <Label htmlFor={id} className="text-xs text-ink-2">
        {label}
      </Label>
      {multiline ? (
        <Textarea id={id} value={value} onChange={(e) => onChange(e.target.value)} rows={2} disabled={disabled} className={cn(changed && "border-accent")} />
      ) : (
        <Input id={id} value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled} title={hint} className={cn(changed && "border-accent")} />
      )}
      {changed && (
        <p className="text-xs text-ink-3">
          was: <span className="line-through">{original || "(empty)"}</span>
        </p>
      )}
    </div>
  );
}

type ItemPatch = (item: Item) => Item;

const labelsChanged = (a: Rubric, b: Rubric) => JSON.stringify(a) !== JSON.stringify(b);

function ItemFields({ item, original, onChange }: { item: Item; original: Item; onChange: (patch: ItemPatch) => void }) {
  const identity = "role" in item && (item.role === "grader_code" || item.role === "student_code");
  return (
    <li className="grid gap-2 rounded-[var(--p-radius-2)] border border-rule p-3">
      <Field label="Question" value={item.title} original={original.title} onChange={(title) => onChange((i) => ({ ...i, title }))} multiline={item.title.length > 80} />
      {(item.description !== undefined || original.description !== undefined) && (
        <Field label="Description" value={item.description ?? ""} original={original.description ?? ""} onChange={(description) => onChange((i) => ({ ...i, description }))} multiline />
      )}
      {item.type === "grid" && original.type === "grid" && (
        <div className="grid gap-2 sm:grid-cols-2">
          <div className="grid content-start gap-2">
            {item.columns.map((c, ci) => (
              <Field
                key={c.id}
                label={`Column ${ci + 1}`}
                value={c.label}
                original={original.columns[ci].label}
                onChange={(label) => onChange((i) => (i.type === "grid" ? { ...i, columns: i.columns.map((x, k) => (k === ci ? { ...x, label } : x)) } : i))}
              />
            ))}
          </div>
          <div className="grid content-start gap-2">
            {item.rows.map((r, ri) => (
              <Field
                key={r.id}
                label={`Row ${ri + 1}`}
                value={r.label}
                original={original.rows[ri].label}
                onChange={(label) => onChange((i) => (i.type === "grid" ? { ...i, rows: i.rows.map((x, k) => (k === ri ? { ...x, label } : x)) } : i))}
              />
            ))}
          </div>
        </div>
      )}
      {(item.type === "single_choice" || item.type === "multi_choice" || item.type === "dropdown") && original.type === item.type && (
        <div className="grid gap-2 sm:grid-cols-2">
          {item.options.map((o, oi) => (
            <Field
              key={o.id}
              label={`Option ${oi + 1}`}
              value={o.label}
              original={original.options[oi].label}
              disabled={identity}
              hint={identity ? "Grader and student lists change with “Edit (new version)”" : undefined}
              onChange={(label) =>
                onChange((i) => (i.type === "single_choice" || i.type === "multi_choice" || i.type === "dropdown" ? { ...i, options: i.options.map((x, k) => (k === oi ? { ...x, label } : x)) } : i))
              }
            />
          ))}
        </div>
      )}
    </li>
  );
}

function SectionFields({ section, original, index, onChange }: { section: Section; original: Section; index: number; onChange: (next: Section) => void }) {
  return (
    <section aria-label={`Section ${index + 1}`} className="grid gap-3 rounded-[var(--panel-radius)] border border-rule bg-surface p-4">
      <Field label={`Section ${index + 1}`} value={section.title} original={original.title} onChange={(title) => onChange({ ...section, title })} />
      {(section.description !== undefined || original.description !== undefined) && (
        <Field label="Section description" value={section.description ?? ""} original={original.description ?? ""} onChange={(description) => onChange({ ...section, description })} multiline />
      )}
      <ul className="grid gap-2">
        {section.items.map((item, ii) => (
          <ItemFields key={item.id} item={item} original={original.items[ii]} onChange={(patch) => onChange({ ...section, items: section.items.map((x, k) => (k === ii ? patch(x) : x)) })} />
        ))}
      </ul>
    </section>
  );
}

/** Every text of the version as a field; Save stores only what changed (the server refuses anything but wording). */
export function WordingClient({ versionId, openedAt, content, graded, backHref, save }: WordingClientProps) {
  const router = useRouter();
  const [draft, setDraft] = useState<Rubric>(content);
  const [result, setResult] = useState<FixWordingResult | null>(null);
  const [pending, start] = useTransition();
  const dirty = labelsChanged(draft, content);

  const submit = () =>
    start(async () => {
      const out = await save(versionId, openedAt, draft);
      setResult(out);
      if ("ok" in out) router.refresh();
    });

  return (
    <div className="mx-auto grid w-full max-w-4xl gap-4 px-5 py-5">
      <div className="grid gap-2 rounded-[var(--panel-radius)] border border-rule bg-surface p-4">
        <Field label="Sheet title" value={draft.title} original={content.title} onChange={(title) => setDraft({ ...draft, title })} />
        <Field label="Sheet description" value={draft.description} original={content.description} onChange={(description) => setDraft({ ...draft, description })} multiline />
      </div>
      {draft.sections.map((section, si) => (
        <SectionFields key={section.id} section={section} original={content.sections[si]} index={si} onChange={(next) => setDraft({ ...draft, sections: draft.sections.map((x, k) => (k === si ? next : x)) })} />
      ))}
      <div className="sticky bottom-0 grid gap-2 border-t border-rule bg-bg py-3">
        <p className="text-xs text-ink-2">
          {graded > 0 ? `${graded} grade${graded === 1 ? " uses" : "s use"} this version. ` : ""}A fixed option or column label also updates the answers stored with those grades (and open drafts);
          scores don&apos;t change, and the checker&apos;s suggestions keep matching. A sheet loaded from a Google Form keeps the form&apos;s own wording — “Update from link” will show the
          difference until the form is fixed too.
        </p>
        {result && (
          <p role={"error" in result ? "alert" : "status"} className={cn("text-[0.8125rem]", "error" in result ? "text-danger" : "text-pass")} data-testid="wording-result">
            {"error" in result ? result.error : result.ok}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={submit} disabled={!dirty || pending} data-testid="wording-save">
            {pending ? <LoaderCircle className="animate-spin" aria-hidden /> : <Save aria-hidden />} Save wording fixes
          </Button>
          <Button variant="outline" onClick={() => setDraft(content)} disabled={!dirty || pending}>
            Undo changes
          </Button>
          <Button variant="ghost" asChild>
            <Link href={backHref}>Done</Link>
          </Button>
        </div>
      </div>
    </div>
  );
}
