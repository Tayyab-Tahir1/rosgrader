import { ShieldAlert } from "lucide-react";
import Link from "next/link";
import { EmptyState } from "@/components/shell/EmptyState";
import { Button } from "@/components/ui/button";

/** What a grader sees if they reach an admin-only screen. */
export function AdminOnly() {
  return (
    <EmptyState
      icon={ShieldAlert}
      title="Admins only"
      level={1}
      action={
        <Button asChild variant="outline" size="sm">
          <Link href="/mockup/queue?as=grader">Go to my queue</Link>
        </Button>
      }
    >
      Graders see and grade only the students assigned to them. In the real app this page redirects to the grader&apos;s queue.
    </EmptyState>
  );
}
