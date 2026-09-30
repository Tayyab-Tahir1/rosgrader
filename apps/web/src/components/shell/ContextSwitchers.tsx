"use client";

import { Check, ChevronsUpDown, GraduationCap } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

const trigger =
  "flex h-8 items-center gap-1.5 rounded-[var(--control-radius)] px-2 text-[0.8125rem] outline-none hover:bg-sunken focus-visible:outline-2 focus-visible:outline-focus disabled:cursor-default disabled:hover:bg-transparent [&_svg]:size-3.5 [&_svg]:text-ink-3";

export function CourseSwitcher({ label }: { label: string }) {
  return (
    <button type="button" className={trigger} disabled title="Only one course is configured">
      <GraduationCap aria-hidden />
      <span className="font-medium">{label}</span>
    </button>
  );
}

export interface TaskOption {
  id: string;
  title: string;
  hint?: string;
}

export function TaskSwitcher({ tasks, currentId }: { tasks: TaskOption[]; currentId?: string }) {
  const current = tasks.find((t) => t.id === currentId);
  if (tasks.length === 0) {
    return (
      <button type="button" className={trigger} disabled>
        <span className="text-ink-3">No tasks synced yet</span>
      </button>
    );
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className={trigger} aria-label="Switch task">
        <span className="font-medium">{current?.title ?? "All tasks"}</span>
        <ChevronsUpDown aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-56">
        <DropdownMenuLabel className="text-xs text-ink-3">Tasks</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {tasks.map((t) => (
          <DropdownMenuItem key={t.id} className="justify-between">
            <span>{t.title}</span>
            <span className="flex items-center gap-2 text-xs text-ink-3">
              {t.hint}
              {t.id === currentId && <Check className="!text-accent" aria-label="current" />}
            </span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
