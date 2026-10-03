import { Bell } from "lucide-react";
import Link from "next/link";
import { getCurrentUser } from "@/lib/auth/server";
import { getDb } from "@/lib/db/db";
import { unreadCount } from "@/lib/notify/inbox";

/** Top-bar link to /notifications with the unread count (one indexed count per page view; the user lookup is cached). */
export async function NotificationsBell() {
  const user = await getCurrentUser();
  if (!user) return null;
  const n = unreadCount(getDb(), user.id);
  const shown = n > 99 ? "99+" : String(n);
  return (
    <Link
      href="/notifications"
      data-testid="notifications-bell"
      aria-label={n > 0 ? `Notifications, ${n} unread` : "Notifications"}
      className="relative flex size-9 items-center justify-center rounded-[var(--control-radius)] text-ink-2 hover:bg-sunken hover:text-ink focus-visible:outline-2 focus-visible:outline-focus"
    >
      <Bell className="size-4" aria-hidden />
      {n > 0 && (
        <span aria-hidden data-testid="unread-count" className="absolute top-1 right-0.5 min-w-4 rounded-full bg-accent px-1 text-center text-[0.625rem] leading-4 font-semibold text-on-accent tabular-nums">
          {shown}
        </span>
      )}
    </Link>
  );
}
