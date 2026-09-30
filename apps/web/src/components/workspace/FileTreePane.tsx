"use client";

import { ChevronDown, FileCode2, FileImage, FileQuestion, FileText, Folder } from "lucide-react";
import { useMemo, useState } from "react";
import { cn } from "@/lib/utils";
import type { WsEntry } from "./types";

interface Dir {
  name: string;
  path: string;
  dirs: Map<string, Dir>;
  files: WsEntry[];
}

function build(entries: WsEntry[]): Dir {
  const root: Dir = { name: "", path: "", dirs: new Map(), files: [] };
  for (const e of entries) {
    const parts = e.path.split("/");
    let d = root;
    for (const part of parts.slice(0, -1)) {
      const p = d.path ? `${d.path}/${part}` : part;
      if (!d.dirs.has(part)) d.dirs.set(part, { name: part, path: p, dirs: new Map(), files: [] });
      d = d.dirs.get(part)!;
    }
    d.files.push(e);
  }
  return root;
}

function Icon({ e }: { e: WsEntry }) {
  const cls = "size-3.5 shrink-0 text-ink-3";
  if (e.kind === "image") return <FileImage className={cls} aria-hidden />;
  if (e.kind === "binary") return <FileQuestion className={cls} aria-hidden />;
  if (/\.(py|xml|xacro|urdf|launch|cfg|ya?ml)$/i.test(e.path)) return <FileCode2 className={cls} aria-hidden />;
  return <FileText className={cls} aria-hidden />;
}

function DirNode({ dir, depth, selected, onSelect }: { dir: Dir; depth: number; selected: string | null; onSelect: (e: WsEntry) => void }) {
  const [open, setOpen] = useState(true);
  return (
    <li role="treeitem" aria-expanded={open} aria-selected={false}>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        style={{ paddingLeft: `${depth * 12 + 8}px` }}
        className="flex h-7 w-full items-center gap-1.5 text-left text-[0.8125rem] text-ink-2 hover:bg-sunken"
      >
        <ChevronDown className={cn("size-3.5 shrink-0 transition-transform", !open && "-rotate-90")} aria-hidden />
        <Folder className="size-3.5 shrink-0 text-ink-3" aria-hidden />
        <span className="truncate">{dir.name}</span>
      </button>
      {open && <Children dir={dir} depth={depth + 1} selected={selected} onSelect={onSelect} />}
    </li>
  );
}

function Children({ dir, depth, selected, onSelect }: { dir: Dir; depth: number; selected: string | null; onSelect: (e: WsEntry) => void }) {
  return (
    <ul role="group">
      {[...dir.dirs.values()].map((d) => (
        <DirNode key={d.path} dir={d} depth={depth} selected={selected} onSelect={onSelect} />
      ))}
      {dir.files.map((f) => {
        const active = selected === f.path;
        return (
          <li key={f.path} role="treeitem" aria-selected={active}>
            <button
              type="button"
              onClick={() => onSelect(f)}
              style={{ paddingLeft: `${depth * 12 + 22}px` }}
              data-path={f.path}
              className={cn("flex h-7 w-full items-center gap-1.5 pr-2 text-left font-mono text-xs", active ? "bg-accent-soft text-ink" : "text-ink-2 hover:bg-sunken")}
            >
              <Icon e={f} />
              <span className="truncate">{f.path.split("/").pop()}</span>
              {f.flag && (
                <span
                  className={cn("ml-auto size-1.5 shrink-0 rounded-full", f.flag === "fail" ? "bg-fail" : "bg-warn")}
                  role="img"
                  aria-label={f.flag === "fail" ? "A failing check points here" : "Worth a look"}
                />
              )}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** The student's submission as a tree; flagged files carry a dot. */
export function FileTreePane({ entries, selected, onSelect }: { entries: WsEntry[]; selected: string | null; onSelect: (e: WsEntry) => void }) {
  const root = useMemo(() => build(entries), [entries]);
  return (
    <ul role="tree" aria-label="Submission files" className="py-1">
      {[...root.dirs.values()].map((d) => (
        <DirNode key={d.path} dir={d} depth={0} selected={selected} onSelect={onSelect} />
      ))}
      <Children dir={{ ...root, dirs: new Map() }} depth={0} selected={selected} onSelect={onSelect} />
    </ul>
  );
}
