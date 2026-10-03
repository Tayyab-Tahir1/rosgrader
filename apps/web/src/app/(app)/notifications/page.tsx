import { BellOff, CheckCheck } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/shell/AppShell";
import { EmptyState } from "@/components/shell/EmptyState";
import { Button } from "@/components/ui/button";
import { requireUser } from "@/lib/auth/server";
import { getDb } from "@/lib/db/db";
import { formatDateTime } from "@/lib/format";
import { listNotifications } from "@/lib/notify/inbox";
import { KIND_LABEL } from "@/lib/notify/kinds";
import { cn } from "@/lib/utils";
import { markAllReadAction } from "./actions";

export const metadata: Metadata = { title: "Notifications" };

export default async function NotificationsPage() {
  const user = await requireUser();
  const items = listNotifications(getDb(), user.id);
  const unread = items.filter((n) => !n.readAt).length;
  return (
    <>
      <PageHeader
        title="Notifications"
        description="What concerns you: new students, resubmissions, returned grades and deadlines. Which of these are also emailed is set in your profile."
        actions={
          unread > 0 && (
            <form action={markAllReadAction}>
              <Button type="submit" size="sm" variant="outline">
                <CheckCheck aria-hidden /> Mark all read
              </Button>
            </form>
          )
        }
      />
      {items.length === 0 ? (
        <EmptyState icon={BellOff} title="Nothing yet">
          You&apos;ll see it here when an admin assigns you students, a student resubmits, or a deadline comes up.
        </EmptyState>
      ) : (
        <ol className="mx-5 my-4 grid max-w-3xl divide-y divide-rule border-y border-rule" aria-label="Your notifications" data-testid="notification-list">
          {items.map((n) => (
            <li key={n.id} data-testid="notification" data-unread={n.readAt ? undefined : "true"} className={cn("grid gap-0.5 py-2.5 pl-3", !n.readAt && "border-l-2 border-accent bg-sunken/40")}>
              <div className="flex flex-wrap items-baseline gap-x-2">
                <span className="text-xs font-medium tracking-[0.02em] text-ink-3 uppercase">{KIND_LABEL[n.kind]}</span>
                <Link href={n.link} className="text-[0.875rem] font-semibold underline-offset-2 hover:underline">
                  {n.title}
                </Link>
                {!n.readAt && <span className="sr-only">(unread)</span>}
              </div>
              <p className="text-[0.8125rem] text-ink-2">{n.body}</p>
              <time dateTime={n.createdAt.toISOString()} className="text-xs text-ink-3">
                {formatDateTime(n.createdAt)}
              </time>
            </li>
          ))}
        </ol>
      )}
      <p className="mx-5 mb-6 text-xs text-ink-3">
        Email settings: <Link href="/profile#notifications-title" className="text-accent underline-offset-2 hover:underline">Profile → Notifications</Link>.
      </p>
    </>
  );
}
