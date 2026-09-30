import type { Metadata } from "next";
import { MockShell } from "@/components/mockup/MockShell";
import { mockRole } from "@/components/mockup/mock-nav";
import { BuilderDemo } from "./BuilderDemo";

export const metadata: Metadata = { title: "Mockup · Rubric builder" };

export default async function MockRubricBuilderPage({ searchParams }: PageProps<"/mockup/rubric-builder">) {
  const params = await searchParams;
  return (
    <MockShell role={mockRole(params.as, "admin")} activeKey="rubrics" params={params}>
      <h1 className="sr-only">Rubric builder (demo)</h1>
      <BuilderDemo />
    </MockShell>
  );
}
