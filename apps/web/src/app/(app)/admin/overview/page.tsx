import { LayoutGrid } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/shell/AppShell";
import { EmptyState } from "@/components/shell/EmptyState";
import { Button } from "@/components/ui/button";
import { requireAdmin } from "@/lib/auth/server";

export const metadata: Metadata = { title: "Overview" };

export default async function OverviewPage() {
  await requireAdmin();
  return (
    <>
      <PageHeader title="Course overview" description="Every student against every task: submitted, late, graded, points and grader." />
      <EmptyState
        icon={LayoutGrid}
        title="No tasks synced yet"
        action={
          <Button asChild variant="outline" size="sm">
            <Link href="/admin/users">Invite graders</Link>
          </Button>
        }
      >
        The matrix fills in once tasks are linked to their Moodle assignments. Meanwhile, invite the grading team.
      </EmptyState>
    </>
  );
}
