"use client";

import { RubricBuilder } from "@/components/rubric/builder/RubricBuilder";
import { VersionStatus } from "@/components/rubric/VersionStatus";
import { DEMO_IMAGE_SHA, DEMO_RUBRIC, DEMO_VIDEO_SHA } from "@/lib/rubrics/demo";

const mediaUrl = (id: string) => `/mockup/rubric-media/${id}`;

/** Simulated upload: the demo has no session, so files never leave the browser — it attaches the demo media. */
async function fakeUpload(file: File, onProgress: (f: number) => void) {
  for (let i = 1; i <= 5; i++) {
    await new Promise((r) => setTimeout(r, 120));
    onProgress(i / 5);
  }
  const video = file.type.startsWith("video/");
  return { id: video ? DEMO_VIDEO_SHA : DEMO_IMAGE_SHA, kind: video ? ("video" as const) : ("image" as const) };
}

export function BuilderDemo() {
  return (
    <RubricBuilder
      initial={{ ...DEMO_RUBRIC, status: "draft", version: 2 }}
      editable
      onSave={async () => {
        await new Promise((r) => setTimeout(r, 250));
        return { ok: true, savedAt: new Date().toISOString() };
      }}
      onPublish={async () => "Demo only — publishing needs the real admin area (/admin/rubrics)."}
      upload={fakeUpload}
      mediaUrl={mediaUrl}
      statusLabel={
        <span className="inline-flex items-center gap-2">
          <VersionStatus status="draft" version={2} /> Task 3.1 · demo, nothing is saved
        </span>
      }
    />
  );
}
