import Link from "next/link";
import type { ReactNode } from "react";
import { Logo } from "@/components/brand/Logo";
import { MakerCredit } from "@/components/brand/MakerCredit";
import { appVersion, formatVersion } from "@/lib/version";
import { AppearanceScript } from "@/components/theme/AppearanceScript";
import { AppearanceSync } from "@/components/theme/AppearanceSync";
import { ThemeToggle } from "@/components/theme/ThemeToggle";
import type { Appearance } from "@/lib/db/appearance-values";
import type { NavItem } from "./nav";
import { NotificationsBell } from "./NotificationsBell";
import { SideNav } from "./SideNav";
import { type ShellUser, UserMenu } from "./UserMenu";

export interface AppShellProps {
  user: ShellUser;
  /** The user's saved text size and code zoom (applied before the content paints). */
  appearance?: Appearance;
  nav: NavItem[];
  activeKey?: string;
  homeHref: string;
  profileHref: string;
  aboutHref: string;
  context?: ReactNode;
  signOut: ReactNode;
  footerNote?: string;
  /** Safe-mode banner / live chip, shown above the header on every page. */
  banner?: ReactNode;
  children: ReactNode;
}

export function AppShell(props: AppShellProps) {
  const { user, appearance, nav, activeKey, homeHref, profileHref, aboutHref, context, signOut, footerNote, banner, children } = props;
  return (
    <div className="flex min-h-dvh flex-col">
      {appearance && (
        <>
          <AppearanceScript appearance={appearance} />
          <AppearanceSync textSize={appearance.textSize} codeZoom={appearance.codeZoom} />
        </>
      )}
      <a
        href="#main"
        className="sr-only z-50 rounded-[var(--control-radius)] bg-accent px-3 py-2 text-on-accent focus:not-sr-only focus:absolute focus:top-2 focus:left-2"
      >
        Skip to content
      </a>
      {banner}
      <header className="sticky top-0 z-40 flex h-[var(--bar-h)] items-center gap-2 border-b border-rule bg-surface px-3">
        <Link href={homeHref} className="rounded-[var(--control-radius)] px-1 py-1" aria-label="ROSGrader home">
          <Logo />
        </Link>
        <span aria-hidden className="mx-1 hidden h-5 w-px bg-rule sm:block" />
        <div className="hidden items-center gap-0.5 sm:flex">{context}</div>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          <NotificationsBell />
          <ThemeToggle />
          <UserMenu user={user} profileHref={profileHref} aboutHref={aboutHref} signOut={signOut} />
        </div>
      </header>
      <div className="flex flex-1 flex-col md:flex-row">
        <aside className="border-b border-rule bg-bg md:sticky md:top-[var(--bar-h)] md:max-h-[calc(100dvh-var(--bar-h))] md:self-start md:w-[3.25rem] md:shrink-0 xl:w-[var(--nav-w)] md:border-r md:border-b-0">
          <SideNav items={nav} activeKey={activeKey} label={user.role === "admin" ? "Admin navigation" : "Grader navigation"} />
        </aside>
        <main id="main" className="min-w-0 flex-1">
          {children}
        </main>
      </div>
      <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-rule bg-surface px-4 py-1.5">
        <MakerCredit />
        <span className="text-xs text-ink-3">
          {footerNote && <>{footerNote} · </>}
          <span data-testid="app-version">{formatVersion(appVersion())}</span>
        </span>
      </footer>
    </div>
  );
}

export function PageHeader({ title, description, actions }: { title: string; description?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3 border-b border-rule px-5 pt-5 pb-4">
      <div className="min-w-0">
        <h1 className="text-xl font-semibold tracking-[-0.01em]">{title}</h1>
        {description && <p className="mt-0.5 max-w-[72ch] text-[0.8125rem] text-ink-2">{description}</p>}
      </div>
      {actions && <div className="flex items-center gap-2">{actions}</div>}
    </div>
  );
}
