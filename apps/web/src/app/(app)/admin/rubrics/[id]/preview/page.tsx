import { ArrowLeft } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/shell/AppShell";
import { actorOf, requireAdmin } from "@/lib/auth/server";
import { DomainError } from "@/lib/auth/types";
import { getDb } from "@/lib/db/db";
import { getRubricDetail, getVersion } from "@/lib/rubrics/repo";
import { PreviewClient } from "./PreviewClient";

export const metadata: Metadata = { title: "Preview grading sheet" };

export default async function PreviewRubricPage({ params, searchParams }: PageProps<"/admin/rubrics/[id]/preview">) {
  const admin = await requireAdmin();
  const actor = actorOf(admin);
  const db = getDb();
  const rubricId = Number((await params).id);
  if (!Number.isInteger(rubricId) || rubricId <= 0) notFound();
  let detail;
  try {
    detail = getRubricDetail(db, actor, rubricId);
  } catch (error) {
    if (error instanceof DomainError) notFound();
    throw error;
  }
  const requested = Number((await searchParams).v);
  const version = detail.versions.find((v) => v.id === requested) ?? detail.versions[0];
  const rubric = getVersion(db, actor, version.id);
  return (
    <>
      <PageHeader
        title={`Preview as grader · v${version.version}`}
        description="Answer the sheet as a grader would. Submit unlocks only when every required item is answered; nothing is saved."
        actions={
          <Link href={`/admin/rubrics/${rubricId}/edit?v=${version.id}`} className="inline-flex items-center gap-1 text-sm text-accent hover:underline">
            <ArrowLeft className="size-4" aria-hidden /> Back to the builder
          </Link>
        }
      />
      <PreviewClient rubric={rubric} />
    </>
  );
}
