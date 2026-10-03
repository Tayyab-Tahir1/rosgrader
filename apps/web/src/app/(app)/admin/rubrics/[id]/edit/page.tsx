import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { actorOf, requireAdmin } from "@/lib/auth/server";
import { DomainError } from "@/lib/auth/types";
import { getDb } from "@/lib/db/db";
import { missingImagesOf } from "@/lib/rubrics/import-google";
import { getRubricDetail, getVersion, listTaskBriefs, tasksGradedWith } from "@/lib/rubrics/repo";
import {
  applyRescoreAction,
  assignAction,
  deleteDraftAction,
  duplicateAction,
  newVersionAction,
  previewRescoreAction,
  publishAction,
  retryImagesAction,
  saveDraftAction,
} from "../../actions";
import { EditorClient } from "./EditorClient";
import { updateFromLinkAction, putInUseAction } from "../../../tasks/sheet-actions";
import { editorTaskFor } from "@/lib/rubrics/task-sheet";

export const metadata: Metadata = { title: "Edit grading sheet" };

export default async function EditRubricPage({ params, searchParams }: PageProps<"/admin/rubrics/[id]/edit">) {
  const admin = await requireAdmin();
  const actor = actorOf(admin);
  const db = getDb();
  const rubricId = Number((await params).id);
  const query = await searchParams;
  if (!Number.isInteger(rubricId) || rubricId <= 0) notFound();
  let detail;
  try {
    detail = getRubricDetail(db, actor, rubricId);
  } catch (error) {
    if (error instanceof DomainError) notFound();
    throw error;
  }
  const requested = Number(query.v);
  const version = detail.versions.find((v) => v.id === requested) ?? detail.versions[0];
  const content = getVersion(db, actor, version.id);
  const openDraft = detail.versions.find((v) => v.status === "draft");
  const graded = tasksGradedWith(db, actor, version.id);
  // The task the admin came from (?task=), only if it is linked to this sheet; else the sheet's own task.
  const sheetTask = editorTaskFor(db, rubricId, typeof query.task === "string" ? query.task : undefined);
  return (
    <EditorClient
      rubricId={rubricId}
      versionId={version.id}
      status={version.status}
      revision={version.updatedAt.toISOString()}
      content={content}
      versions={detail.versions.map((v) => ({ id: v.id, version: v.version, status: v.status }))}
      openDraftId={openDraft && openDraft.id !== version.id ? openDraft.id : null}
      tasks={listTaskBriefs(db, actor)}
      assignedTask={graded.map((t) => t.title).join(", ") || null}
      assignedTasks={graded}
      missingImages={missingImagesOf(content).length}
      notice={typeof query.notice === "string" ? query.notice : null}
      sheetTask={sheetTask}
      actions={{
        save: saveDraftAction,
        publish: publishAction,
        newVersion: newVersionAction,
        assign: assignAction,
        duplicate: duplicateAction,
        deleteDraft: deleteDraftAction,
        retryImages: retryImagesAction,
        rescore: { preview: previewRescoreAction, apply: applyRescoreAction },
        putInUse: putInUseAction,
        updateFromLink: updateFromLinkAction,
      }}
    />
  );
}
