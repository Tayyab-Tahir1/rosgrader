"use client";

import { useState } from "react";
import { GradingSheet, type SheetLayout } from "@/components/rubric/GradingSheet";
import type { Answers, Rubric } from "@/lib/rubrics/model";

/** Complete the sheet exactly as a grader would; Submit only confirms that the gate opened. */
export function PreviewClient({ rubric }: { rubric: Rubric }) {
  const [answers, setAnswers] = useState<Answers>({});
  const [layout, setLayout] = useState<SheetLayout>("full");
  const [submitted, setSubmitted] = useState(false);
  return (
    <div className="grid gap-3 px-5 py-5">
      {submitted && (
        <p role="status" className="mx-auto w-full max-w-3xl rounded-[var(--panel-radius)] bg-graded-bg px-3 py-2 text-sm text-graded" data-testid="preview-notice">
          Preview only — every required item is answered, so a grader could submit now. Nothing was saved.
        </p>
      )}
      <GradingSheet
        rubric={rubric}
        answers={answers}
        mode="complete"
        layout={layout}
        onLayoutChange={setLayout}
        onChange={(a) => {
          setAnswers(a);
          setSubmitted(false);
        }}
        onSubmit={() => setSubmitted(true)}
        submitLabel="Submit (preview)"
        showPoints
        className={layout === "panel" ? "mx-auto w-full max-w-md rounded-[var(--panel-radius)] border border-rule bg-surface" : undefined}
      />
    </div>
  );
}
