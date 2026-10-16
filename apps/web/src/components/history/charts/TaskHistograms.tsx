import { fmtGrade } from "../format";
import { GradeHistogram } from "../GradeHistogram";
import type { TaskPastSummary } from "@/lib/history/responses/past-summary";
import { ChartPanel } from "./Frame";

/** (c) Small multiples: one grade distribution per task, each on its own scale, each titled with its takeaway. */

const title = (t: TaskPastSummary) => (t.graded === 0 ? `${t.taskTitle}: no grades yet` : `${t.taskTitle}: ${t.graded} graded, median ${fmtGrade(t.median)}`);

export function TaskHistograms({ tasks }: { tasks: readonly TaskPastSummary[] }) {
  const graded = tasks.filter((t) => t.graded > 0);
  const takeaway =
    graded.length === 0 ? "No grades to plot yet" : graded.length === 1 ? title(graded[0]) : `${graded.length} tasks, each on its own scale`;
  return (
    <ChartPanel name="Grade distribution per task" takeaway={takeaway} testId="chart-histograms">
      <ul className="grid grid-cols-1 gap-x-6 gap-y-5 sm:grid-cols-2" aria-label="Grade distribution per task">
        {tasks.map((t) => (
          <li key={t.taskId} className="grid min-w-0 gap-1.5" data-testid="history-histogram">
            <h4 className="truncate text-[0.8125rem] font-medium" title={title(t)}>
              {title(t)}
            </h4>
            <GradeHistogram bins={t.bins} median={t.median} scaleMax={t.scaleMax} label={t.taskTitle} />
          </li>
        ))}
      </ul>
    </ChartPanel>
  );
}
