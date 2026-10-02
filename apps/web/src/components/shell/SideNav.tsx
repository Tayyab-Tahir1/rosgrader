"use client";

import { ListChecks } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";
import { NAV_ICONS, type NavItem } from "./nav";

const itemClass =
  "flex h-8 items-center gap-2.5 rounded-[var(--p-radius-1)] px-2.5 text-[0.8125rem] whitespace-nowrap transition-colors md:max-xl:justify-center md:max-xl:px-0 [&_svg]:size-4 [&_svg]:shrink-0";

export function SideNav({ items, activeKey, label }: { items: NavItem[]; activeKey?: string; label: string }) {
  const pathname = usePathname();
  const isActive = (item: NavItem) =>
    activeKey ? item.key === activeKey : item.href !== null && (pathname === item.href || pathname.startsWith(`${item.href}/`));
  return (
    <nav aria-label={label} className="flex gap-0.5 overflow-x-auto p-2 md:flex-col md:overflow-visible md:max-xl:px-1.5 xl:p-3">
      {items.map((item) => {
        const Icon = NAV_ICONS[item.key] ?? ListChecks;
        if (!item.href) {
          return (
            <span key={item.key} aria-disabled="true" title={`${item.label} (not part of this mockup)`} className={cn(itemClass, "cursor-not-allowed text-ink-3/70")}>
              <Icon aria-hidden />
              <span className="md:max-xl:sr-only">{item.label}</span>
            </span>
          );
        }
        const active = isActive(item);
        return (
          <Link
            key={item.key}
            href={item.href}
            aria-current={active ? "page" : undefined}
            title={item.label}
            className={cn(
              itemClass,
              active ? "bg-surface font-medium text-ink shadow-[inset_2px_0_0_var(--accent)] md:shadow-[inset_2px_0_0_var(--accent)]" : "text-ink-2 hover:bg-sunken hover:text-ink",
            )}
          >
            <Icon aria-hidden className={active ? "text-accent" : undefined} />
            <span className="md:max-xl:sr-only">{item.label}</span>
            {item.badge ? (
              <span data-testid={`nav-badge-${item.key}`} aria-label={`${item.badge} waiting`} className="ml-auto inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-accent px-1 text-[0.6875rem] font-semibold leading-none text-bg tabular-nums md:max-xl:hidden">
                {item.badge}
              </span>
            ) : null}
          </Link>
        );
      })}
    </nav>
  );
}
