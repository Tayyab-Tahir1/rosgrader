import type { Metadata } from "next";
import { TaskSettingsForms } from "@/components/admin/TaskSettingsForms";
import { PageHeader } from "@/components/shell/AppShell";
import { loadTask } from "@/lib/allocation/access";
import { requireAdmin } from "@/lib/auth/server";
import { getDb } from "@/lib/db/db";
import { taskSettingsOf } from "@/lib/grades/settings";
import { effectiveGradeBy, tallinnDay } from "@/lib/notify/grade-by";
import { shortDate } from "../../../../_lib/view";
import { notFoundOn, taskIdParam } from "../../../../_lib/context";
import { availableSpecs } from "../../../../_lib/specs";
import { TaskTabs } from "../TaskTabs";
import { previewFormAction, saveGradeByAction, saveMappingAction, saveSettingsAction } from "./actions";
import { GradeByForm } from "./GradeByForm";
import { SheetPanel } from "./SheetPanel";
import { loadSheetAction, updateFromLinkAction, putInUseAction } from "../../sheet-actions";
import { eq } from "drizzle-orm";
import { rubricVersions } from "@/lib/db/schema";
import { getTaskRubricVersionId } from "@/lib/rubrics/repo";
import { taskSheetStatuses } from "@/lib/rubrics/task-sheet";

export const metadata: Metadata = { title: "Task settings" };

export default async function TaskSettingsPage({ params }: PageProps<"/admin/tasks/[task]/settings">) {
  await requireAdmin();
  const taskId = taskIdParam((await params).task);
  let task;
  try {
    task = loadTask(getDb(), taskId);
  } catch (error) {
    notFoundOn(error);
  }
  const settings = taskSettingsOf(getDb(), taskId);
  const status = taskSheetStatuses(getDb(), [taskId]).get(taskId) ?? { kind: "not_loaded" as const };
  const inUse = getTaskRubricVersionId(getDb(), taskId);
  const rubricId = inUse ? getDb().select({ rubricId: rubricVersions.rubricId }).from(rubricVersions).where(eq(rubricVersions.id, inUse)).get()?.rubricId : undefined;
  const readOnly = task.courseStatus === "archived";
  return (
    <>
      <PageHeader
        title={`Settings · ${task.title}`}
        description={task.courseStatus === "archived" ? "The course is archived: settings are read-only." : "Links to the grading form, responses sheet and check spec; grading options."}
      />
      <TaskTabs taskId={taskId} active="settings" />
      <TaskSettingsForms
        taskId={taskId}
        readOnly={task.courseStatus === "archived"}
        mapping={{ formUrl: task.formUrl ?? "", responsesSheetId: task.responsesSheetId ?? "", specId: task.specId ?? "" }}
        settings={settings}
        specs={availableSpecs()}
        saveMapping={saveMappingAction}
        saveSettings={saveSettingsAction}
        previewForm={previewFormAction}
        loadSheet={loadSheetAction}
        putInUse={putInUseAction}
        sheetPanel={
          <SheetPanel
            taskId={taskId}
            readOnly={readOnly}
            status={status}
            hasLink={!!task.formUrl}
            editHref={rubricId ? `/admin/rubrics/${rubricId}/edit?v=${inUse}&task=${taskId}` : null}
            update={updateFromLinkAction}
            putInUse={putInUseAction}
          />
        }
      />
      <GradeByForm
        taskId={taskId}
        readOnly={task.courseStatus === "archived"}
        value={task.gradeByAt ? tallinnDay(task.gradeByAt) : ""}
        defaultLabel={task.dueAt ? shortDate(effectiveGradeBy({ dueAt: task.dueAt, gradeByAt: null })) : null}
        save={saveGradeByAction}
      />
    </>
  );
}
