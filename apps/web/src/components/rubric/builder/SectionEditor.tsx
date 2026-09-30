"use client";

import { Plus } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ITEM_LABELS } from "@/lib/rubrics/builder-ops";
import { ITEM_TYPES, type Item, type ItemType, type Media, type Section } from "@/lib/rubrics/model";
import { cn } from "@/lib/utils";
import type { MediaUrl } from "../SheetMedia";
import { AreaField, DragHandle, Field, MoveButtons } from "./fields";
import { ItemEditor } from "./ItemEditor";
import { MediaEditor, type Uploader } from "./MediaEditor";

export interface SectionEditorProps {
  section: Section;
  index: number;
  count: number;
  disabled?: boolean;
  upload?: Uploader;
  mediaUrl?: MediaUrl;
  highlightedItemId?: string | null;
  onChange: (patch: Partial<Omit<Section, "id" | "items">>) => void;
  onMove: (to: number) => void;
  onRemove: () => void;
  onAddItem: (type: ItemType) => void;
  onItemChange: (item: Item) => void;
  /** Appends uploaded media against the latest state (uploads take seconds; other edits may land meanwhile). */
  onItemAddMedia: (itemId: string, media: Media) => void;
  onAddSectionMedia: (media: Media) => void;
  onItemMove: (itemId: string, to: number) => void;
  onItemRemove: (itemId: string) => void;
  onItemDuplicate: (itemId: string) => void;
  /** Drag and drop: an item or section started dragging / was dropped here. */
  onDragItem: (itemId: string) => void;
  onDropAt: (index: number) => void;
  onDragSection: () => void;
  onDropSection: () => void;
}

export function SectionEditor(props: SectionEditorProps) {
  const { section, disabled } = props;
  const [armed, setArmed] = useState(false);
  const [over, setOver] = useState(false);
  return (
    <section
      id={`section-${section.id}`}
      aria-label={`Section ${props.index + 1}: ${section.title || "untitled"}`}
      draggable={armed && !disabled}
      onDragStart={(e) => {
        if (e.target !== e.currentTarget) return;
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", section.id);
        props.onDragSection();
      }}
      onDragEnd={() => setArmed(false)}
      className={cn("grid gap-3 rounded-[var(--panel-radius)] border border-rule-strong bg-sunken/50 p-3", over && "outline-2 outline-accent")}
      data-testid="section-editor"
    >
      <header
        className="flex items-center gap-2"
        onDragOver={(e) => {
          if (disabled) return;
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          props.onDropSection();
        }}
      >
        {!disabled && <DragHandle label="section" onArm={setArmed} />}
        <span className="font-mono text-xs text-ink-3">§{props.index + 1}</span>
        <Field label="Section title" className="flex-1" value={section.title} disabled={disabled} onChange={(e) => props.onChange({ title: e.target.value })} />
        {!disabled && <MoveButtons what="section" index={props.index} count={props.count} onMove={props.onMove} onRemove={props.onRemove} />}
      </header>
      <AreaField label="Section text (optional)" value={section.description ?? ""} disabled={disabled} onChange={(e) => props.onChange({ description: e.target.value || undefined })} />
      {(!disabled || (section.media?.length ?? 0) > 0) && (
        <MediaEditor label={section.title || "section"} media={section.media ?? []} disabled={disabled} upload={props.upload} mediaUrl={props.mediaUrl} onAdd={props.onAddSectionMedia} onChange={(media) => props.onChange({ media: media.length ? media : undefined })} />
      )}
      <div className="grid gap-2">
        {section.items.map((item, i) => (
          <ItemEditor
            key={item.id}
            item={item}
            index={i}
            count={section.items.length}
            disabled={disabled}
            upload={props.upload}
            mediaUrl={props.mediaUrl}
            highlighted={props.highlightedItemId === item.id}
            onChange={props.onItemChange}
            onAddMedia={(m) => props.onItemAddMedia(item.id, m)}
            onMove={(to) => props.onItemMove(item.id, to)}
            onRemove={() => props.onItemRemove(item.id)}
            onDuplicate={() => props.onItemDuplicate(item.id)}
            onDragStart={() => props.onDragItem(item.id)}
            onDropBefore={() => props.onDropAt(i)}
          />
        ))}
        {section.items.length === 0 && (
          <p
            className="rounded-[var(--panel-radius)] border border-dashed border-rule-strong px-3 py-4 text-center text-xs text-ink-3"
            onDragOver={(e) => !disabled && e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              props.onDropAt(0);
            }}
          >
            No items yet — add one below or drag one here.
          </p>
        )}
      </div>
      {!disabled && (
        <div>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="sm">
                <Plus aria-hidden /> Add item
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              {ITEM_TYPES.map((t) => (
                <DropdownMenuItem key={t} onSelect={() => props.onAddItem(t)}>
                  {ITEM_LABELS[t]}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      )}
    </section>
  );
}
