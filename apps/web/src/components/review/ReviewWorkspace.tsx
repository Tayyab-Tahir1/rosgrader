"use client";

import { ArrowLeft, ChevronLeft, ChevronRight, Download, FileCode2, History, Image as ImageIcon, Save, Terminal } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { StatusChip } from "@/components/status/StatusChip";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  AUTO_CHECKS,
  BUILD_LOG,
  COMMENT_TEMPLATE,
  type Evidence,
  FILE_TREE,
  type FileNode,
  PACKAGE,
  PREFILL,
  REVIEW_STUDENT,
  SOURCES,
} from "@/mock/review";
import { TASK2_RUBRIC } from "@/mock/rubric-task2";
import { CheckReport } from "./CheckReport";
import { CodeViewer } from "./CodeViewer";
import { FileTree } from "./FileTree";
import { RqtGraphShot, TerminalShot } from "./MockScreenshots";
import { RubricForm } from "./RubricForm";

const DEFAULT_FILE = `${PACKAGE}/${PACKAGE}/random_walker.py`;

function RotationDialog({ open, onOpenChange, queueHref }: { open: boolean; onOpenChange: (v: boolean) => void; queueHref: string }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <History className="size-4 text-warn" aria-hidden /> You graded this student in Task 1 — grade again?
          </DialogTitle>
          <DialogDescription>
            {REVIEW_STUDENT.name} ({REVIEW_STUDENT.code}) was graded by you in Task 1. Rotation spreads students across graders, but
            this is a soft rule: you can go ahead, and the override is recorded.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" asChild>
            <Link href={queueHref}>Back to queue</Link>
          </Button>
          <DialogClose asChild>
            <Button>Grade anyway</Button>
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function WorkspaceHeader({ queueHref }: { queueHref: string }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-rule bg-surface px-4 py-2.5">
      <Link href={queueHref} className="inline-flex items-center gap-1 text-[0.8125rem] text-ink-2 hover:text-ink">
        <ArrowLeft className="size-4" aria-hidden /> Queue
      </Link>
      <div className="flex min-w-0 items-baseline gap-2">
        <h1 className="text-base font-semibold">{REVIEW_STUDENT.name}</h1>
        <span className="font-mono text-xs text-ink-2">{REVIEW_STUDENT.code}</span>
      </div>
      <div className="flex items-center gap-1.5">
        <StatusChip status="submitted" label="Submitted 18 Sep 11:42" />
        <StatusChip status="in-progress" />
        <span className="inline-flex items-center gap-1 text-xs text-warn">
          <History className="size-3.5" aria-hidden /> You, Task 1
        </span>
      </div>
      <div className="ml-auto flex items-center gap-1.5">
        <Button variant="ghost" size="icon-sm" aria-label="Previous student">
          <ChevronLeft />
        </Button>
        <span className="font-mono text-xs text-ink-3 tabular-nums">1 / 10</span>
        <Button variant="ghost" size="icon-sm" aria-label="Next student">
          <ChevronRight />
        </Button>
        <Button variant="outline" size="sm" aria-label="Download original submission">
          <Download aria-hidden /> <span className="max-xl:hidden">Download original</span>
        </Button>
        <Button size="sm">
          <Save aria-hidden /> Save grade
        </Button>
      </div>
    </div>
  );
}

export function ReviewWorkspace({ queueHref, confirmRotation }: { queueHref: string; confirmRotation: boolean }) {
  const [file, setFile] = useState(DEFAULT_FILE);
  const [line, setLine] = useState<number | undefined>(18);
  const [tab, setTab] = useState("code");
  const [rotationOpen, setRotationOpen] = useState(confirmRotation);

  const openEvidence = (e: Evidence) => {
    const path = `${PACKAGE}/${e.file}`;
    setFile(path);
    setLine(e.line);
    setTab(/\.png$/.test(path) ? "screens" : "code");
  };
  const selectNode = (n: FileNode) => {
    setFile(n.path);
    setLine(undefined);
    setTab(n.kind === "image" ? "screens" : "code");
  };
  const source = SOURCES[file];

  return (
    <div className="flex h-[calc(100dvh-var(--bar-h)-2.5rem)] min-h-[36rem] flex-col">
      <WorkspaceHeader queueHref={queueHref} />
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_22rem] lg:grid-cols-[12rem_minmax(0,1fr)_24rem] 2xl:grid-cols-[14rem_minmax(0,1fr)_27rem]">
        <aside className="min-h-0 overflow-auto border-r border-rule bg-bg max-lg:hidden" aria-label="Files">
          <p className="px-3 pt-3 pb-1 text-xs font-medium text-ink-3">Submission · v1 · 11 files</p>
          <FileTree root={FILE_TREE} selected={file} onSelect={selectNode} />
        </aside>
        <Tabs value={tab} onValueChange={setTab} className="min-h-0 bg-surface">
          <TabsList className="px-2">
            <TabsTrigger value="code">
              <FileCode2 aria-hidden /> Code
            </TabsTrigger>
            <TabsTrigger value="screens">
              <ImageIcon aria-hidden /> Screenshots
            </TabsTrigger>
            <TabsTrigger value="build">
              <Terminal aria-hidden /> Build log
            </TabsTrigger>
            <span className="ml-auto self-center truncate px-2 font-mono text-xs text-ink-3">{tab === "code" ? file : ""}</span>
          </TabsList>
          <TabsContent value="code" className="min-h-0 overflow-hidden">
            {source ? (
              <CodeViewer path={file} source={source} highlightLine={line} />
            ) : (
              <p className="p-6 text-[0.8125rem] text-ink-3">Preview of {file.split("/").pop()} is not included in this mockup.</p>
            )}
          </TabsContent>
          <TabsContent value="screens" className="min-h-0 overflow-auto p-4">
            <div className="grid gap-4 xl:grid-cols-2">
              <figure className="border border-rule">
                <RqtGraphShot />
                <figcaption className="border-t border-rule px-2 py-1 font-mono text-xs text-ink-2">data/rqt_graph_screenshot_task3_part1.png</figcaption>
              </figure>
              <figure className="border border-rule">
                <TerminalShot code={REVIEW_STUDENT.code} />
                <figcaption className="border-t border-rule px-2 py-1 font-mono text-xs text-ink-2">data/terminals_screenshot_task3_part1.png</figcaption>
              </figure>
            </div>
          </TabsContent>
          <TabsContent value="build" className="min-h-0 overflow-auto">
            <pre className="p-4 font-mono text-xs leading-5 whitespace-pre-wrap text-ink-2">{BUILD_LOG}</pre>
          </TabsContent>
        </Tabs>
        <aside className="min-h-0 overflow-auto border-l border-rule bg-surface" aria-label="Report and rubric">
          <CheckReport checks={AUTO_CHECKS} onEvidence={openEvidence} />
          <RubricForm
            sections={TASK2_RUBRIC}
            prefill={PREFILL}
            checks={AUTO_CHECKS}
            commentTemplate={COMMENT_TEMPLATE}
            graderCode="GA"
            studentCode={REVIEW_STUDENT.code}
            onEvidence={openEvidence}
          />
          <div className="sticky bottom-0 flex items-center justify-between gap-2 border-t border-rule bg-surface px-4 py-2.5">
            <span className="text-xs text-ink-3">Saves to the Task 2 responses sheet as GA</span>
            <Button size="sm">
              <Save aria-hidden /> Save grade
            </Button>
          </div>
        </aside>
      </div>
      <RotationDialog open={rotationOpen} onOpenChange={setRotationOpen} queueHref={queueHref} />
    </div>
  );
}
