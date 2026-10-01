import type { Metadata } from "next";
import { TaskSettingsForms } from "@/components/admin/TaskSettingsForms";
import { PageHeader } from "@/components/shell/AppShell";
import { loadTask } from "@/lib/allocation/access";
import { requireAdmin } from "@/lib/auth/server";
import { getDb } from "@/lib/db/db";
import { taskSettingsOf } from "@/lib/grades/settings";
import { notFoundOn, taskIdParam } from "../../../../_lib/context";
import { availableSpecs } from "../../../../_lib/specs";
import { TaskTabs } from "../TaskTabs";
import { previewFormAction, saveMappingAction, saveSettingsAction } from "./actions";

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
      />
    </>
  );
}
