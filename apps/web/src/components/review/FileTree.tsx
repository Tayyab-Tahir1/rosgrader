"use client";

import { ChevronDown, FileCode2, FileImage, FileText, Folder } from "lucide-react";
import { useState } from "react";
import { cn } from "@/lib/utils";
import type { FileNode } from "@/mock/review";

function FileIcon({ node }: { node: FileNode }) {
  const className = "size-3.5 shrink-0 text-ink-3";
  if (node.kind === "image") return <FileImage className={className} aria-hidden />;
  if (/\.(py|xml|cfg)$/.test(node.name)) return <FileCode2 className={className} aria-hidden />;
  return <FileText className={className} aria-hidden />;
}

function Node({ node, depth, selected, onSelect }: { node: FileNode; depth: number; selected: string; onSelect: (n: FileNode) => void }) {
  const [open, setOpen] = useState(true);
  const pad = { paddingLeft: `${depth * 12 + 8}px` };
  if (node.kind === "dir") {
    return (
      <li role="treeitem" aria-expanded={open} aria-selected={false}>
        <button type="button" onClick={() => setOpen(!open)} style={pad} className="flex h-7 w-full items-center gap-1.5 text-left text-[0.8125rem] text-ink-2 hover:bg-sunken">
          <ChevronDown className={cn("size-3.5 shrink-0 transition-transform", !open && "-rotate-90")} aria-hidden />
          <Folder className="size-3.5 shrink-0 text-ink-3" aria-hidden />
          <span className="truncate">{node.name}</span>
        </button>
        {open && (
          <ul role="group">
            {node.children?.map((c) => <Node key={c.path} node={c} depth={depth + 1} selected={selected} onSelect={onSelect} />)}
          </ul>
        )}
      </li>
    );
  }
  const active = selected === node.path;
  return (
    <li role="treeitem" aria-selected={active}>
      <button
        type="button"
        onClick={() => onSelect(node)}
        style={{ paddingLeft: `${depth * 12 + 22}px` }}
        className={cn("flex h-7 w-full items-center gap-1.5 pr-2 text-left font-mono text-xs", active ? "bg-accent-soft text-ink" : "text-ink-2 hover:bg-sunken")}
      >
        <FileIcon node={node} />
        <span className="truncate">{node.name}</span>
        {node.flag && (
          <span className={cn("ml-auto size-1.5 shrink-0 rounded-full", node.flag === "fail" ? "bg-fail" : "bg-warn")} title={node.flag === "fail" ? "Failing check points here" : "Worth a look"} />
        )}
      </button>
    </li>
  );
}

export function FileTree({ root, selected, onSelect }: { root: FileNode; selected: string; onSelect: (n: FileNode) => void }) {
  return (
    <ul role="tree" aria-label="Submission files" className="py-1">
      <Node node={root} depth={0} selected={selected} onSelect={onSelect} />
    </ul>
  );
}
