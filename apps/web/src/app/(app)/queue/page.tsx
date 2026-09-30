import { Inbox } from "lucide-react";
import type { Metadata } from "next";
import { PageHeader } from "@/components/shell/AppShell";
import { EmptyState } from "@/components/shell/EmptyState";
import { requireUser } from "@/lib/auth/server";

export const metadata: Metadata = { title: "My queue" };

export default async function QueuePage() {
  const user = await requireUser();
  return (
    <>
      <PageHeader title="My queue" description={`Students assigned to ${user.fullName} for the selected task.`} />
      <EmptyState icon={Inbox} title="Nothing to grade yet">
        Students appear here once an admin syncs a task&apos;s submissions from Moodle and assigns them to you.
      </EmptyState>
    </>
  );
}
