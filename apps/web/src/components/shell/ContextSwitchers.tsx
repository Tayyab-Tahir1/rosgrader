"use client";

import { Archive, Check, ChevronsUpDown, GraduationCap } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTransition } from "react";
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

export interface CourseOption {
  id: number;
  label: string;
  archived: boolean;
}

/**
 * Top-bar course switcher. With one course (or in the mockup) it is a static label; with several it posts the
 * chosen course to `action` (a Server Action that stores it and returns to the role's home).
 */
export function CourseSwitcher({
  label,
  courses = [],
  currentId,
  action,
}: {
  label: string;
  courses?: CourseOption[];
  currentId?: number;
  action?: (formData: FormData) => void | Promise<void>;
}) {
  const [pending, startTransition] = useTransition();
  if (courses.length < 2 || !action) {
    return (
      <button type="button" className={trigger} disabled title={courses.length === 0 ? "No course added yet" : "Only one course is configured"}>
        <GraduationCap aria-hidden />
        <span className="font-medium">{label}</span>
      </button>
    );
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className={trigger} aria-label={`Course: ${label}. Switch course`}>
        <GraduationCap aria-hidden />
        <span className="font-medium">{label}</span>
        <ChevronsUpDown aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-64">
        <DropdownMenuLabel className="text-xs text-ink-3">Courses</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {courses.map((c) => (
          <DropdownMenuItem
            key={c.id}
            className="justify-between"
            disabled={pending}
            onSelect={() => {
              const data = new FormData();
              data.set("courseId", String(c.id));
              startTransition(() => action(data));
            }}
          >
            <span className="flex items-center gap-1.5">
              {c.label}
              {c.archived && <Archive className="!size-3.5" aria-label="archived" />}
            </span>
            {c.id === currentId && <Check className="!text-accent" aria-label="current" />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export interface LiveTaskOption {
  id: number;
  title: string;
  hint?: string;
}

/** Where picking a task leads from the current page: stay on the same per-task screen, else the queue. */
export function taskHref(pathname: string, taskId: number): string {
  const admin = /^\/admin\/tasks\/\d+(\/[\w-]+)?/.exec(pathname);
  if (admin) return `/admin/tasks/${taskId}${admin[1] ?? ""}`;
  if (/^\/admin\/similarity\/\d+/.test(pathname)) return `/admin/similarity/${taskId}`;
  return `/queue/${taskId}`;
}

export function currentTaskId(pathname: string): number | undefined {
  const m = /^\/(?:queue|review|admin\/tasks|admin\/similarity)\/(\d+)/.exec(pathname);
  return m ? Number(m[1]) : undefined;
}

/** Task switcher for the real app: tasks of the current course, current one read from the URL. */
export function LiveTaskSwitcher({ tasks }: { tasks: LiveTaskOption[] }) {
  const pathname = usePathname();
  const currentId = currentTaskId(pathname);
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
        <span className="font-medium">{current?.title ?? "Choose a task"}</span>
        <ChevronsUpDown aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-56">
        <DropdownMenuLabel className="text-xs text-ink-3">Tasks</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {tasks.map((t) => (
          <DropdownMenuItem key={t.id} asChild className="justify-between">
            <Link href={taskHref(pathname, t.id)}>
              <span>{t.title}</span>
              <span className="flex items-center gap-2 text-xs text-ink-3">
                {t.hint}
                {t.id === currentId && <Check className="!text-accent" aria-label="current" />}
              </span>
            </Link>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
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
