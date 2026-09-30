import type { Metadata } from "next";
import { MockShell } from "@/components/mockup/MockShell";
import { mockRole, withRole } from "@/components/mockup/mock-nav";
import { ReviewWorkspace } from "@/components/review/ReviewWorkspace";

export const metadata: Metadata = { title: "Mockup · Review" };

export default async function MockReviewPage({ searchParams }: PageProps<"/mockup/review">) {
  const params = await searchParams;
  const role = mockRole(params.as, "grader");
  return (
    <MockShell role={role} activeKey="queue" params={params}>
      <ReviewWorkspace queueHref={withRole("/mockup/queue", role)} confirmRotation={params.confirm === "1"} />
    </MockShell>
  );
}
