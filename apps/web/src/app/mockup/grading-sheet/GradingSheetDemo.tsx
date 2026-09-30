"use client";

import { useState } from "react";
import { GradingSheet, type SheetLayout } from "@/components/rubric/GradingSheet";
import { DEMO_RUBRIC } from "@/lib/rubrics/demo";
import { type Answers, unitsOf } from "@/lib/rubrics/model";
import { type AutoAnswers, seedAnswers } from "@/lib/rubrics/sheet";

const units = unitsOf(DEMO_RUBRIC);
const byRow = (row: string) => units.find((u) => u.row === row || u.title === row)!.key;

/** Synthetic checker suggestions in the shape S4 will pass from the S3 report. */
export const DEMO_AUTO: AutoAnswers = {
  [byRow("The package folder is named ias0220_xxxxxx")]: { answer: "Yes", confidence: 0.97, evidence: "ias0220_900107/ at archive root" },
  [byRow("The robot description is in urdf/robot.urdf.xacro")]: { answer: "Yes", confidence: 0.93, evidence: "urdf/robot.urdf.xacro found" },
  [byRow("There are only desired files")]: { answer: "Almost, with slight error", confidence: 0.66, evidence: "build/ folder included (1 extra dir)" },
  [byRow("Wheel spacing is 0.35 m")]: { answer: "No", confidence: 0.72, evidence: "robot.urdf.xacro:42 wheel_separation = 0.30" },
  [byRow("Wheel diameter is 0.10 m")]: { answer: "Yes", confidence: 0.3, basis: "needs_human", hint: "Radius is set by a xacro property — confirm in RViz." },
  [byRow("Criterion 3. Joints: both wheels are continuous around the axle")]: { answer: "All correct", confidence: 0.9, evidence: "2 continuous joints, axis 0 1 0" },
};

const IDENTITY: Answers = {
  [byRow("Code of the student grading (your student code)")]: "900001",
  [byRow("Code of the student to grade")]: "900107",
};

const mediaUrl = (id: string) => `/mockup/rubric-media/${id}`;

function MockCodePane() {
  const lines = [
    '<robot name="diffbot" xmlns:xacro="http://www.ros.org/wiki/xacro">',
    '  <xacro:property name="wheel_radius" value="0.05"/>',
    '  <xacro:property name="wheel_separation" value="0.30"/>',
    '  <link name="base_link">',
    "    <visual>",
    '      <geometry><box size="0.40 0.30 0.10"/></geometry>',
    "    </visual>",
    "  </link>",
    '  <joint name="base_to_left_wheel" type="continuous">',
    '    <origin xyz="0 ${wheel_separation/2} 0"/>',
    '    <axis xyz="0 1 0"/>',
    "  </joint>",
  ];
  return (
    <div className="min-w-0 border-r border-rule bg-surface" aria-label="Submission file (synthetic)">
      <p className="border-b border-rule px-4 py-2 font-mono text-xs text-ink-2">ias0220_900107/urdf/robot.urdf.xacro</p>
      <pre className="overflow-auto p-4 font-mono text-[0.8125rem] leading-6">
        {lines.map((l, i) => (
          <div key={i} className={i === 2 ? "-mx-4 bg-fail-bg px-4" : undefined}>
            <span className="mr-4 inline-block w-5 text-right text-ink-3 select-none">{i + 40}</span>
            {l}
          </div>
        ))}
      </pre>
    </div>
  );
}

export function GradingSheetDemo({ mode, initialLayout }: { mode: "view" | "complete"; initialLayout: SheetLayout }) {
  const [layout, setLayout] = useState<SheetLayout>(initialLayout);
  const [answers, setAnswers] = useState<Answers>(() => {
    const seeded = seedAnswers(DEMO_RUBRIC, DEMO_AUTO, IDENTITY);
    if (mode === "complete") return seeded;
    return Object.fromEntries(
      units.map((u) => [u.key, seeded[u.key] ?? (u.options.length ? (u.kind === "multi_choice" ? [u.options[0].label] : u.options[0].label) : u.role === "student_comment" ? "Wheel spacing is 0.30 m instead of 0.35 m (−3). Otherwise a clean, well-structured package — well done." : "")]),
    );
  });
  const [submitted, setSubmitted] = useState(false);
  const sheet = (
    <GradingSheet
      rubric={DEMO_RUBRIC}
      answers={answers}
      autoAnswers={DEMO_AUTO}
      mode={submitted ? "view" : mode}
      layout={layout}
      onLayoutChange={mode === "complete" ? setLayout : undefined}
      onChange={setAnswers}
      onSubmit={() => setSubmitted(true)}
      lockedKeys={Object.keys(IDENTITY)}
      mediaUrl={mediaUrl}
      showPoints
      submittedInfo={submitted || mode === "view" ? <>Submitted by Grader Alpha · 1 Oct 2026, 10:12 · sheet row 14</> : undefined}
      footerNote="Saves to the Task 3.1 responses sheet as GA (demo — nothing is saved)."
    />
  );
  if (layout === "full" || mode === "view" || submitted) {
    return <div className="px-5 py-6">{sheet}</div>;
  }
  return (
    <div className="grid min-h-[calc(100dvh-var(--bar-h)-5rem)] lg:grid-cols-[minmax(0,1fr)_28rem]">
      <MockCodePane />
      <aside aria-label="Grading sheet panel" className="min-w-0 bg-surface lg:sticky lg:top-[var(--bar-h)] lg:max-h-[calc(100dvh-var(--bar-h))] lg:overflow-auto">
        {sheet}
      </aside>
    </div>
  );
}
