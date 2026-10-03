"use client";

import { Copy, Plus, X } from "lucide-react";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { addColumn, addRow, ITEM_LABELS, move, newId, quickFillGrid, removeColumn } from "@/lib/rubrics/builder-ops";
import { type ChoiceItem, FIELD_ROLES, type FieldRole, type GridItem, isAnswerable, type Item, type Media, type TextItem } from "@/lib/rubrics/model";
import { cn } from "@/lib/utils";
import type { MediaUrl } from "../SheetMedia";
import { AreaField, Checkbox, DragHandle, Field, IconButton, MoveButtons, PointsInput } from "./fields";
import { MediaEditor, type Uploader } from "./MediaEditor";

const ROLE_LABELS: Record<FieldRole, string> = {
  grader_code: "Grader's code (filled by the app)",
  student_code: "Student's code (filled by the app)",
  student_comment: "Comment to the student",
  teacher_comment: "Comment to the teachers",
};

/** "Yes = +x / No = 0" for every row of a grid at once. */
function QuickFill({ item, onChange, disabled }: { item: GridItem; onChange: (i: GridItem) => void; disabled?: boolean }) {
  const id = useId();
  const [x, setX] = useState(1);
  const yes = item.columns.find((c) => /^\s*yes\s*$/i.test(c.label))?.label ?? item.columns[0]?.label ?? "first option";
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-xs text-ink-2" data-testid="quick-fill">
      <label htmlFor={id}>
        Quick fill: “{yes}” =
      </label>
      <PointsInput label={`Quick fill points for ${yes}`} value={x} disabled={disabled} onChange={setX} id={id} />
      <span>, every other option = 0, on all rows</span>
      <Button variant="outline" size="xs" disabled={disabled || item.columns.length === 0} onClick={() => onChange(quickFillGrid(item, x))}>
        Fill
      </Button>
    </div>
  );
}

function GridEditor({ item, onChange, disabled }: { item: GridItem; onChange: (i: GridItem) => void; disabled?: boolean }) {
  const setRow = (i: number, patch: Partial<GridItem["rows"][number]>) => onChange({ ...item, rows: item.rows.map((r, j) => (j === i ? { ...r, ...patch } : r)) });
  return (
    <div className="grid gap-3">
      <QuickFill item={item} onChange={onChange} disabled={disabled} />
      <div className="grid gap-1.5">
        <p className="text-xs text-ink-2">Options (columns)</p>
        <div className="flex flex-wrap items-center gap-1.5">
          {item.columns.map((c, i) => (
            <span key={c.id} className="inline-flex items-center gap-0.5 rounded-[var(--control-radius)] border border-rule-strong bg-surface pl-1">
              <input
                value={c.label}
                aria-label={`Option ${i + 1} label`}
                disabled={disabled}
                onChange={(e) => onChange({ ...item, columns: item.columns.map((x) => (x.id === c.id ? { ...x, label: e.target.value } : x)) })}
                className="h-7 w-36 bg-transparent px-1 text-xs outline-none"
              />
              <IconButton label={`Move option ${i + 1} left`} disabled={disabled || i === 0} onClick={() => onChange({ ...item, columns: move(item.columns, i, i - 1) })} className="size-6">
                <span aria-hidden>‹</span>
              </IconButton>
              <IconButton label={`Remove option ${c.label || i + 1}`} disabled={disabled || item.columns.length <= 1} onClick={() => onChange(removeColumn(item, c.id))} className="size-6">
                <X aria-hidden />
              </IconButton>
            </span>
          ))}
          <Button variant="ghost" size="xs" onClick={() => onChange(addColumn(item))} disabled={disabled}>
            <Plus aria-hidden /> Option
          </Button>
        </div>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[36rem] border-collapse text-xs">
          <thead>
            <tr className="text-left text-ink-3">
              <th className="py-1 pr-2 font-normal">Row</th>
              <th className="px-1 py-1 font-normal">Required</th>
              {item.columns.map((c) => (
                <th key={c.id} className="px-1 py-1 text-right font-normal">
                  {c.label || "—"} <span className="sr-only">points</span>
                </th>
              ))}
              <th className="py-1 font-normal">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {item.rows.map((row, i) => (
              <tr key={row.id} className="border-t border-rule" data-testid="grid-row-editor">
                <td className="py-1 pr-2">
                  <input
                    value={row.label}
                    aria-label={`Row ${i + 1} text`}
                    disabled={disabled}
                    onChange={(e) => setRow(i, { label: e.target.value })}
                    className="h-8 w-full min-w-48 rounded-[var(--control-radius)] border border-rule-strong bg-surface px-2 outline-none focus-visible:border-accent"
                  />
                </td>
                <td className="px-1 py-1 text-center">
                  <input type="checkbox" aria-label={`Row ${i + 1} required`} checked={row.required} disabled={disabled} onChange={(e) => setRow(i, { required: e.target.checked })} className="size-4 accent-[var(--accent)]" />
                </td>
                {item.columns.map((c) => (
                  <td key={c.id} className="px-1 py-1 text-right">
                    <PointsInput label={`Row ${i + 1} points for ${c.label || "option"}`} value={row.points[c.id] ?? 0} disabled={disabled} onChange={(v) => setRow(i, { points: { ...row.points, [c.id]: v } })} />
                  </td>
                ))}
                <td className="py-1">
                  <MoveButtons what={`row ${i + 1}`} index={i} count={item.rows.length} disabled={disabled} onMove={(to) => onChange({ ...item, rows: move(item.rows, i, to) })} onRemove={item.rows.length > 1 ? () => onChange({ ...item, rows: item.rows.filter((_, j) => j !== i) }) : undefined} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div>
        <Button variant="outline" size="sm" onClick={() => onChange(addRow(item))} disabled={disabled}>
          <Plus aria-hidden /> Add row
        </Button>
      </div>
    </div>
  );
}

function ChoiceEditor({ item, onChange, disabled }: { item: ChoiceItem; onChange: (i: ChoiceItem) => void; disabled?: boolean }) {
  const set = (i: number, patch: Partial<ChoiceItem["options"][number]>) => onChange({ ...item, options: item.options.map((o, j) => (j === i ? { ...o, ...patch } : o)) });
  return (
    <div className="grid gap-1.5">
      <p className="text-xs text-ink-2">Options and points {item.type === "multi_choice" && "(each ticked option adds its points)"}</p>
      {item.options.map((o, i) => (
        <div key={o.id} className="flex items-center gap-2" data-testid="option-editor">
          <input
            value={o.label}
            aria-label={`Option ${i + 1} label`}
            disabled={disabled}
            onChange={(e) => set(i, { label: e.target.value })}
            className="h-8 min-w-0 flex-1 rounded-[var(--control-radius)] border border-rule-strong bg-surface px-2 text-xs outline-none focus-visible:border-accent"
          />
          <PointsInput label={`Option ${i + 1} points`} value={o.points} disabled={disabled} onChange={(v) => set(i, { points: v })} />
          {o.media?.length ? <span className="text-[0.6875rem] text-ink-3">+ picture</span> : null}
          <MoveButtons what={`option ${i + 1}`} index={i} count={item.options.length} disabled={disabled} onMove={(to) => onChange({ ...item, options: move(item.options, i, to) })} onRemove={() => onChange({ ...item, options: item.options.filter((_, j) => j !== i) })} />
        </div>
      ))}
      <div>
        <Button variant="ghost" size="xs" disabled={disabled} onClick={() => onChange({ ...item, options: [...item.options, { id: newId("o"), label: `Option ${item.options.length + 1}`, points: 0 }] })}>
          <Plus aria-hidden /> Option
        </Button>
      </div>
    </div>
  );
}

export interface ItemEditorProps {
  item: Item;
  index: number;
  count: number;
  disabled?: boolean;
  upload?: Uploader;
  mediaUrl?: MediaUrl;
  highlighted?: boolean;
  onChange: (item: Item) => void;
  onAddMedia: (media: Media) => void;
  onMove: (to: number) => void;
  onRemove: () => void;
  onDuplicate: () => void;
  onDragStart: () => void;
  onDropBefore: () => void;
}

/** One item card: title, description, required, role, the type's own editor, and media. */
export function ItemEditor(props: ItemEditorProps) {
  const { item, disabled } = props;
  const [armed, setArmed] = useState(false);
  const [over, setOver] = useState(false);
  const roleId = useId();
  const answerable = isAnswerable(item);
  const roleCapable = item.type === "short_text" || item.type === "long_text" || item.type === "dropdown";
  return (
    <article
      id={`item-${item.id}`}
      draggable={armed && !disabled}
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", item.id);
        props.onDragStart();
      }}
      onDragEnd={() => setArmed(false)}
      onDragOver={(e) => {
        if (disabled) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        props.onDropBefore();
      }}
      onKeyDown={(e) => {
        if (!e.altKey || disabled) return;
        if (e.key === "ArrowUp" && props.index > 0) {
          e.preventDefault();
          props.onMove(props.index - 1);
        } else if (e.key === "ArrowDown" && props.index < props.count - 1) {
          e.preventDefault();
          props.onMove(props.index + 1);
        }
      }}
      aria-label={`${ITEM_LABELS[item.type]}: ${item.title || "untitled"}`}
      className={cn("grid gap-3 rounded-[var(--panel-radius)] border border-rule bg-surface p-3", over && "border-t-2 border-t-accent", props.highlighted && "border-danger")}
      data-testid="item-editor"
    >
      <header className="flex items-center gap-2">
        {!disabled && <DragHandle label="item" onArm={setArmed} />}
        <span className="rounded-[var(--p-radius-1)] bg-sunken px-1.5 py-0.5 text-[0.6875rem] font-medium text-ink-2">{ITEM_LABELS[item.type]}</span>
        <span className="flex-1" />
        {!disabled && (
          <>
            <IconButton label="Duplicate item" onClick={props.onDuplicate}>
              <Copy aria-hidden />
            </IconButton>
            <MoveButtons what="item" index={props.index} count={props.count} onMove={props.onMove} onRemove={props.onRemove} />
          </>
        )}
      </header>
      <Field
        label={item.type === "grid" ? "Criterion title" : item.type === "text_block" ? "Heading" : item.type === "media_block" ? "Title" : "Question"}
        value={item.title}
        disabled={disabled}
        onChange={(e) => props.onChange({ ...item, title: e.target.value } as Item)}
      />
      <AreaField
        label={item.type === "text_block" ? "Text" : "Description (optional)"}
        value={item.description ?? ""}
        disabled={disabled}
        onChange={(e) => props.onChange({ ...item, description: e.target.value || undefined } as Item)}
      />
      {(answerable || roleCapable) && (
        <div className="flex flex-wrap items-center gap-4">
          {item.type !== "grid" && answerable && (
            <Checkbox label="Required" checked={(item as TextItem | ChoiceItem).required} disabled={disabled} onChange={(v) => props.onChange({ ...item, required: v } as Item)} />
          )}
          {roleCapable && (
            <span className="inline-flex items-center gap-2">
              <Label htmlFor={roleId} className="text-xs text-ink-2">
                Role
              </Label>
              <NativeSelect
                id={roleId}
                value={(item as TextItem | ChoiceItem).role ?? ""}
                disabled={disabled}
                onChange={(e) => props.onChange({ ...item, role: (e.target.value || undefined) as FieldRole | undefined } as Item)}
                className="w-64"
              >
                <option value="">None</option>
                {FIELD_ROLES.filter((r) => item.type === "long_text" || r === "grader_code" || r === "student_code").map((r) => (
                  <option key={r} value={r}>
                    {ROLE_LABELS[r]}
                  </option>
                ))}
              </NativeSelect>
            </span>
          )}
        </div>
      )}
      {item.type === "grid" && <GridEditor item={item} disabled={disabled} onChange={props.onChange} />}
      {(item.type === "single_choice" || item.type === "multi_choice" || item.type === "dropdown") && <ChoiceEditor item={item} disabled={disabled} onChange={props.onChange} />}
      {(item.type === "media_block" || (item.media?.length ?? 0) > 0 || !disabled) && (
        <MediaEditor
          label={item.title || ITEM_LABELS[item.type]}
          media={item.media ?? []}
          disabled={disabled}
          upload={props.upload}
          mediaUrl={props.mediaUrl}
          onAdd={props.onAddMedia}
          onChange={(media) => props.onChange({ ...item, media: media.length ? media : undefined } as Item)}
        />
      )}
    </article>
  );
}
