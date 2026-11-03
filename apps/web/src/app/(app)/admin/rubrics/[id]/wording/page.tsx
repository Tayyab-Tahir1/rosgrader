import { ArrowLeft } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { PageHeader } from "@/components/shell/AppShell";
import { actorOf, requireAdmin } from "@/lib/auth/server";
import { DomainError } from "@/lib/auth/types";
import { getDb } from "@/lib/db/db";
import { getRubricDetail, getVersion } from "@/lib/rubrics/repo";
import { gradesOnVersion } from "@/lib/rubrics/text-fix";
import { fixWordingAction } from "../../actions";
import { WordingClient } from "./WordingClient";

export const metadata: Metadata = { title: "Fix wording" };

/** "Fix wording" (S51): correct typos in a published or frozen version without starting a new one. */
export default async function FixWordingPage({ params, searchParams }: PageProps<"/admin/rubrics/[id]/wording">) {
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
  const version = detail.versions.find((v) => v.id === requested) ?? detail.versions.find((v) => v.status !== "draft");
  if (!version || version.status === "draft") redirect(`/admin/rubrics/${rubricId}/edit${version ? `?v=${version.id}` : ""}`);
  const back = `/admin/rubrics/${rubricId}/edit?v=${version.id}`;
  return (
    <>
      <PageHeader
        title={`Fix wording · v${version.version}`}
        description={
          <>
            Correct typos in v{version.version} itself — no new version, so grades already given with it stay as they are and need no re-score. Only text can change here; points, options
            and questions stay. For anything else use “Edit (new version)”.
          </>
        }
        actions={
          <Link href={back} className="inline-flex items-center gap-1 text-sm text-accent hover:underline">
            <ArrowLeft className="size-4" aria-hidden /> Back to the builder
          </Link>
        }
      />
      <WordingClient key={version.updatedAt.toISOString()} versionId={version.id} openedAt={version.updatedAt.toISOString()} content={getVersion(db, actor, version.id)} graded={gradesOnVersion(db, version.id)} backHref={back} save={fixWordingAction} />
    </>
  );
}
