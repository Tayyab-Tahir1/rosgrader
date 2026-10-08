import { ShieldCheck } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Section } from "@/components/admin/UserTables";
import { GoLiveDialog } from "@/components/safety/GoLiveDialog";
import { PageHeader } from "@/components/shell/AppShell";
import { Button } from "@/components/ui/button";
import { actorOf, requireAdmin } from "@/lib/auth/server";
import type { Actor } from "@/lib/auth/types";
import type { Course } from "@/lib/db/schema";
import { getDb } from "@/lib/db/db";
import { formatDateTime } from "@/lib/format";
import { maskEmail, maskValue, safeMailTo, safeMoodleCourses, safeSheetIds } from "@/lib/safety/config";
import { safetyOverview } from "@/lib/safety/mode";
import { NativeSelect } from "@/components/ui/native-select";
import { Input } from "@/components/ui/input";
import { PRESETS } from "@/lib/ai/providers";
import { getAiDefaults } from "@/lib/ai/vault";
import { activeAdmins, seniorAdminId } from "@/lib/auth/admin-rules";
import { effectiveReviewer } from "@/lib/review/reviewer";
import { signInOptions } from "@/lib/auth/signin-options";
import { taltechSignInEnabled } from "@/lib/auth/taltech";
import { manualLoginEnabled } from "@/lib/auth/uniid/settings";
import { courseLabel, listCourses } from "../../_lib/context";
import { waitingForDistribution } from "@/lib/allocation/auto";
import { referenceStatus } from "@/lib/reference/store";
import {
  goLiveAction,
  goSafeAction,
  refreshReferenceAction,
  setAiDefaultsAction,
  setAutoDistributeAction,
  setReferenceTokenAction,
  setReferenceUrlAction,
  setReviewerAction,
  setSignInOptionAction,
} from "./actions";

export const metadata: Metadata = { title: "Settings" };

/** S41: a course's reference-solution repository — the link, what was downloaded, and "Refresh now". */
function ReferenceCourse({ course }: { course: Course }) {
  const status = referenceStatus(getDb(), course.id);
  return (
    <div className="grid gap-2 border-b border-rule pb-3 last:border-b-0 last:pb-0" data-testid="reference-course" data-course-id={course.id}>
      <form action={setReferenceUrlAction} className="flex flex-wrap items-end gap-2">
        <input type="hidden" name="courseId" value={course.id} />
        <label className="grid min-w-0 flex-1 gap-1">
          <span>
            <strong className="font-medium">{courseLabel(course)}</strong>: GitHub repository
          </span>
          <Input name="url" defaultValue={status.url} placeholder="https://github.com/<owner>/<repository> — empty: no reference" className="w-full max-w-[60ch]" autoComplete="off" spellCheck={false} data-testid="reference-url" />
        </label>
        <Button type="submit" variant="outline" size="sm" aria-label={`Save link for ${courseLabel(course)}`}>
          Save link
        </Button>
      </form>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-2">
        <span data-testid="reference-status">
          {!status.enabled
            ? "Off: the AI check works without a reference for this course."
            : status.fetchedAt
              ? `${status.fileCount} file${status.fileCount === 1 ? "" : "s"}${status.skipped ? ` (${status.skipped} too big, left out)` : ""} · updated ${formatDateTime(status.fetchedAt)}${status.checkedAt ? ` · checked ${formatDateTime(status.checkedAt)}` : ""}`
              : "Not downloaded yet: it is read within 15 minutes, or now."}
        </span>
        {status.enabled && (
          <form action={refreshReferenceAction}>
            <input type="hidden" name="courseId" value={course.id} />
            <Button type="submit" variant="ghost" size="xs" aria-label={`Refresh ${courseLabel(course)}`} data-testid="reference-refresh">
              Refresh now
            </Button>
          </form>
        )}
      </div>
      {status.enabled && (
        <div className="flex flex-wrap items-end gap-2" data-testid="reference-token">
          <form action={setReferenceTokenAction} className="flex flex-wrap items-end gap-2">
            <input type="hidden" name="courseId" value={course.id} />
            <label className="grid gap-1">
              <span className="text-xs text-ink-2">
                Access token, for a private repository:{" "}
                <span data-testid="reference-token-status">{status.hasToken ? "saved (it is never shown again)" : "none — the repository must be public"}</span>
              </span>
              <Input
                name="token"
                type="password"
                placeholder={status.hasToken ? "Paste a new token to replace it" : "github_pat_…"}
                className="w-[34ch] max-w-full"
                autoComplete="off"
                spellCheck={false}
                data-testid="reference-token-input"
              />
            </label>
            <Button type="submit" variant="outline" size="sm" aria-label={`Save access token for ${courseLabel(course)}`}>
              {status.hasToken ? "Replace token" : "Save token"}
            </Button>
          </form>
          {status.hasToken && (
            <form action={setReferenceTokenAction}>
              <input type="hidden" name="courseId" value={course.id} />
              <input type="hidden" name="remove" value="1" />
              <Button type="submit" variant="ghost" size="sm" aria-label={`Remove access token for ${courseLabel(course)}`} data-testid="reference-token-remove">
                Remove token
              </Button>
            </form>
          )}
        </div>
      )}
      {status.enabled && status.error && (
        <p role="alert" className="text-xs text-danger" data-testid="reference-error">
          Last check failed: {status.error}
          {status.fetchedAt ? " The files from the earlier download are still used." : ""} It is tried again within the hour.
        </p>
      )}
    </div>
  );
}

function Allowlist({ label, env, values, testId }: { label: string; env: string; values: string[]; testId: string }) {
  return (
    <div className="grid gap-0.5 text-[0.8125rem]" data-testid={testId}>
      <div className="flex flex-wrap items-baseline gap-x-2">
        <strong className="font-medium">{label}</strong>
        <span className="text-ink-2">{values.length} {values.length === 1 ? "entry" : "entries"}</span>
        <code className="text-xs text-ink-3">{env}</code>
      </div>
      {values.length > 0 && <p className="font-mono text-xs text-ink-2">{values.join(" · ")}</p>}
    </div>
  );
}

function SignInSwitch({ option, on, locked, label, help }: { option: "password" | "guided"; on: boolean; locked: boolean; label: string; help: string }) {
  return (
    <form action={setSignInOptionAction} className="flex flex-wrap items-start justify-between gap-3 border-b border-rule pb-3" data-testid={`signin-${option}`}>
      <input type="hidden" name="option" value={option} />
      <input type="hidden" name="enabled" value={on ? "0" : "1"} />
      <span className="grid max-w-[60ch] gap-0.5">
        <span>
          <strong className="font-medium">{label}</strong> is <strong data-testid={`signin-${option}-status`}>{on ? "on" : "off"}</strong>
        </span>
        <span className="text-xs text-ink-2">{help}</span>
      </span>
      {!locked && (
        <Button type="submit" variant="outline" size="sm">
          {on ? "Turn off" : "Turn on"}
        </Button>
      )}
    </form>
  );
}

function AutoDistributeCourse({ course, me }: { course: Course; me: Actor }) {
  const on = course.autoDistribute;
  const waiting = on ? null : waitingForDistribution(getDb(), me, course.id);
  return (
    <form action={setAutoDistributeAction} className="flex flex-wrap items-start justify-between gap-3 border-b border-rule pb-3 last:border-b-0 last:pb-0" data-testid="auto-course">
      <input type="hidden" name="courseId" value={course.id} />
      <input type="hidden" name="enabled" value={on ? "0" : "1"} />
      <span className="grid max-w-[64ch] gap-0.5">
        <span>
          <strong className="font-medium">{courseLabel(course)}</strong>: automatic distribution is{" "}
          <strong data-testid="auto-status">{on ? "on" : "off"}</strong>
        </span>
        <span className="text-xs text-ink-2">
          {on
            ? "New submissions are handed out within 15 minutes of arriving, until the grade-by date. A busy grader joins in once they are down to 2 students on the earlier task or its grade-by date passes. Dropped students still wait for an admin."
            : "Admins distribute on each task's allocation page and are reminded an hour after the deadline while submissions wait."}
        </span>
        {waiting && waiting.ready > 0 && (
          <span className="text-xs text-ink-2" data-testid="auto-waiting">
            Waiting now: {waiting.ready} submission{waiting.ready === 1 ? "" : "s"} — {waiting.tasks.map((t) => `${t.title} (${t.ready})`).join(", ")}. Turning it
            on starts handing them out (before a deadline, within the rules above).
          </span>
        )}
      </span>
      <Button type="submit" variant="outline" size="sm">
        {on ? "Turn off" : "Turn on"}
      </Button>
    </form>
  );
}

export default async function SettingsPage({ searchParams }: PageProps<"/admin/settings">) {
  const me = await requireAdmin();
  const { switched, ai, aierror, reviewer, reviewerror, signin: signinSaved, auto, assigned, autoerror, ref, files, referror } = await searchParams;
  const db = getDb();
  const signin = signInOptions(db);
  const manualLogin = manualLoginEnabled(db);
  const admins = activeAdmins(db);
  const firstAdminId = seniorAdminId(db);
  const courseRows = listCourses().map((c) => ({ course: c, effective: effectiveReviewer(db, c.id) }));
  const defaults = getAiDefaults(getDb());
  const o = safetyOverview(getDb());
  const live = o.mode === "live";
  return (
    <>
      <PageHeader title="Settings" description="Safe mode keeps testing away from real students. The server configuration decides whether it can be switched off here." />
      {typeof switched === "string" && (
        <p role="status" data-testid="mode-switched" className="mx-5 mt-4 rounded-[var(--panel-radius)] border border-pass/40 bg-pass-bg px-3 py-2 text-[0.8125rem] text-pass">
          {switched === "live" ? "The app is live." : "Back in safe mode."}
        </p>
      )}
      <section id="signin" data-testid="signin-options">
        {taltechSignInEnabled() ? (
          <Section
            title="Sign-in options"
            description={
              signin.microsoft
                ? "Sign in with Microsoft is configured. People can always use it; these switch the Uni-ID password form and the guided step on or off."
                : "Sign in with Microsoft is not configured on this server (MS_TENANT_ID, MS_CLIENT_ID, MS_CLIENT_SECRET), so the password form and the guided step stay on."
            }
          >
            <div className="grid gap-3 px-5 pb-5 text-[0.8125rem]">
              {signinSaved === "saved" && <p role="status" className="text-pass">Saved.</p>}
              <SignInSwitch
                option="password"
                on={signin.password}
                locked={!signin.microsoft}
                label="Password sign-in"
                help="Uni-ID email + password on the sign-in page, relayed to Microsoft; when Microsoft needs a step only the user's browser can do, it hands over to Microsoft. Off: the password form is hidden and password attempts are refused. Manual token sign-in is a separate switch (below)."
              />
              <p className="border-b border-rule pb-3" data-testid="signin-manual">
                Manual token sign-in is <strong data-testid="signin-manual-status">{manualLogin ? "on" : "off"}</strong>
                <span className="text-ink-2">
                  {" "}
                  — the escape hatch with a pasted Moodle token link, switched in{" "}
                  <Link href="/admin/users" className="font-medium text-accent hover:underline">
                    Admin → Users → Sign-in options
                  </Link>
                  {manualLogin ? ". While it is on, turning password sign-in off does not make sign-in Microsoft-only." : "."}
                </span>
              </p>
              <SignInSwitch
                option="guided"
                on={signin.guided}
                locked={!signin.microsoft}
                label="Guided step"
                help="Show a Microsoft page the relay doesn't know to the user and let them click through it. Off: hand over to Microsoft instead."
              />
              <p className="text-ink-2">
                Moodle access is connected separately, by admins:{" "}
                <Link href="/admin/moodle" className="font-medium text-accent hover:underline">
                  Admin → Moodle connection
                </Link>
                .
              </p>
            </div>
          </Section>
        ) : (
          <Section title="Sign-in" description="How people get into ROSGrader.">
            <p className="px-5 pb-5 text-[0.8125rem] text-ink-2" data-testid="signin-summary">
              People sign in with their email and a password; two-step with an authenticator app is optional. Manage people in{" "}
              <Link href="/admin/users" className="font-medium text-accent hover:underline">
                Admin → Users
              </Link>
              . Moodle access is connected in{" "}
              <Link href="/admin/moodle" className="font-medium text-accent hover:underline">
                Admin → Moodle connection
              </Link>
              .
            </p>
          </Section>
        )}
      </section>
      <Section title="Safe mode" description="While it is on, ROSGrader reads Moodle but never writes to it, never writes to Google Sheets and emails only the allowlist.">
        <div className="grid gap-3 px-5 pb-5 text-[0.8125rem]">
          <p data-testid="mode-status" className="flex flex-wrap items-center gap-2">
            <ShieldCheck className="size-4 text-ink-3" aria-hidden />
            Mode: <strong>{live ? "Live" : "Safe"}</strong>
            {o.forcedByEnv && <span className="text-ink-2">— forced by server config (ROSGRADER_SAFE_MODE is not 0)</span>}
          </p>
          <p className="text-ink-2" data-testid="mode-last-switch">
            {o.lastSwitch ? (
              <>
                Last switched to <strong>{o.lastSwitch.to}</strong> by {o.lastSwitch.by ?? "an admin"}, {formatDateTime(o.lastSwitch.at)}.
              </>
            ) : (
              "Never switched; safe by default."
            )}
          </p>
          <p className="text-ink-2">
            {o.testGrades} test grade{o.testGrades === 1 ? "" : "s"} · {o.testAdjustments} test adjustment/override{o.testAdjustments === 1 ? "" : "s"} · {o.queuedMails} queued · {o.suppressedMails} suppressed email{o.suppressedMails === 1 ? "" : "s"}
          </p>
          <div className="flex flex-wrap gap-2">
            {o.forcedByEnv ? (
              <p className="text-xs text-ink-3">Going live needs the server&apos;s ROSGRADER_SAFE_MODE=0 (see docs/runbooks/safe-mode.md); nothing in the app can override it.</p>
            ) : live ? (
              <form action={goSafeAction}>
                <Button variant="outline">Back to safe mode</Button>
              </form>
            ) : (
              <GoLiveDialog testGrades={o.testGrades} testAdjustments={o.testAdjustments} queuedMails={o.queuedMails} suppressedMails={o.suppressedMails} action={goLiveAction} />
            )}
          </div>
        </div>
      </Section>
      <Section title="Sandbox allowlists" description="The only targets that receive real writes while safe mode is on. Values are shortened here; set them in the server environment.">
        <div className="grid gap-3 px-5 pb-5">
          <Allowlist label="Moodle courses" env="ROSGRADER_SAFE_MOODLE_COURSES" values={[...safeMoodleCourses()].map((c) => maskValue(String(c)))} testId="allow-moodle" />
          <Allowlist label="Google spreadsheets" env="ROSGRADER_SAFE_SHEET_IDS" values={[...safeSheetIds()].map(maskValue)} testId="allow-sheets" />
          <Allowlist label="Email recipients" env="ROSGRADER_SAFE_MAIL_TO" values={[...safeMailTo()].map(maskEmail)} testId="allow-mail" />
        </div>
      </Section>
      <section id="reviewer" data-testid="reviewer-settings">
        <Section title="Reviewing admin" description="Grades graders submit wait for this admin, who approves, returns or edits them. Only approved grades can be published, and only the reviewing admin can publish. Only the first admin can change it; without a choice the first admin reviews.">
          <div className="grid gap-3 px-5 pb-5 text-[0.8125rem]">
            {reviewer === "saved" && <p role="status" className="text-pass">Saved.</p>}
            {typeof reviewerror === "string" && <p role="alert" className="text-danger">{reviewerror}</p>}
            {courseRows.length === 0 && <p className="text-ink-2">No course yet.</p>}
            {courseRows.map(({ course, effective }) => (
              <form key={course.id} action={setReviewerAction} className="flex flex-wrap items-end gap-3" data-testid="reviewer-course">
                <input type="hidden" name="courseId" value={course.id} />
                <div className="grid min-w-56 gap-0.5">
                  <strong className="font-medium">{courseLabel(course)}{course.status === "archived" ? " (archived)" : ""}</strong>
                  <span className="text-ink-2" data-testid="reviewer-current">
                    Reviewer: {effective?.fullName ?? "none"}
                    {effective && effective.chosenId === null && " (first admin)"}
                    {effective?.fallback && " — the chosen admin stopped being an admin after being chosen"}
                  </span>
                </div>
                {me.id === firstAdminId && course.status === "active" ? (
                  <>
                    <label className="grid gap-1">
                      Reviewing admin
                      <NativeSelect name="reviewer" defaultValue={course.reviewerUserId !== null && admins.some((a) => a.id === course.reviewerUserId) ? String(course.reviewerUserId) : ""} className="w-64">
                        <option value="">First admin (default)</option>
                        {admins.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.fullName}
                          </option>
                        ))}
                      </NativeSelect>
                    </label>
                    <Button variant="outline">Save</Button>
                  </>
                ) : (
                  <span className="text-xs text-ink-3">{course.status === "archived" ? "Archived courses are read-only." : "Only the first admin can change this."}</span>
                )}
              </form>
            ))}
          </div>
        </Section>
      </section>
      <section id="distribution" data-testid="auto-settings">
        <Section
          title="Automatic distribution"
          description="Hand submissions out to graders as they arrive, with the same fair split and rotation as Distribute. Before a deadline each grader takes at most their share of the course's usual number of submissions, and graders with more than 2 students left on an earlier task wait; at the deadline everything goes out to everyone and the split is evened out once (only students their grader has not opened move). Off: fully manual. Any admin can switch it."
        >
          <div className="grid gap-3 px-5 pb-5 text-[0.8125rem]">
            {auto === "on" && (
              <p role="status" className="text-pass" data-testid="auto-saved">
                Automatic distribution is on{Number(assigned) > 0 ? ` — ${assigned} submission${assigned === "1" ? "" : "s"} handed out now` : ""}.
              </p>
            )}
            {auto === "off" && (
              <p role="status" className="text-pass" data-testid="auto-saved">
                Automatic distribution is off: distribution is manual again.
              </p>
            )}
            {typeof autoerror === "string" && <p role="alert" className="text-danger">{autoerror}</p>}
            {courseRows.filter(({ course }) => course.status === "active").length === 0 && <p className="text-ink-2">No active course.</p>}
            {courseRows
              .filter(({ course }) => course.status === "active")
              .map(({ course }) => (
                <AutoDistributeCourse key={course.id} course={course} me={actorOf(me)} />
              ))}
          </div>
        </Section>
      </section>
      <section id="reference" data-testid="reference-settings">
        <Section
          title="Reference solutions"
          description="The AI check compares a student's files with the course's model solution to choose the options that the files settle. It reads the repository's text files and checks it once a day; graders don't see it. A private repository needs a read-only access token (see the runbook). Each task uses the files that match its number — adjust them in the task's settings."
        >
          <div className="grid gap-3 px-5 pb-5 text-[0.8125rem]">
            {ref === "saved" && (
              <p role="status" className="text-pass" data-testid="reference-saved">
                Saved. A new link is read within 15 minutes, or now with Refresh now.
              </p>
            )}
            {ref === "token-removed" && (
              <p role="status" className="text-pass" data-testid="reference-saved">
                Token removed. The repository is read without one from now on.
              </p>
            )}
            {ref === "refreshed" && (
              <p role="status" className="text-pass" data-testid="reference-saved">
                Up to date: {files} file{files === "1" ? "" : "s"}.
              </p>
            )}
            {typeof referror === "string" && <p role="alert" className="text-danger">{referror}</p>}
            {courseRows.filter(({ course }) => course.status === "active").length === 0 && <p className="text-ink-2">No active course.</p>}
            {courseRows
              .filter(({ course }) => course.status === "active")
              .map(({ course }) => (
                <ReferenceCourse key={course.id} course={course} />
              ))}
          </div>
        </Section>
      </section>
      <Section title="AI assistant" description="A default provider and model for the suggestions. Graders add their own free key under Profile; nobody else can see or use it.">
        <form action={setAiDefaultsAction} className="flex flex-wrap items-end gap-3 px-5 pb-5 text-[0.8125rem]" data-testid="ai-defaults">
          <label className="grid gap-1">
            Default provider
            <NativeSelect name="provider" defaultValue={defaults.provider ?? ""} className="w-56">
              <option value="">None</option>
              {PRESETS.filter((p) => !p.disabled).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </NativeSelect>
          </label>
          <label className="grid gap-1">
            Default model
            <Input name="model" defaultValue={defaults.model ?? ""} placeholder="preset default" className="w-64" autoComplete="off" />
          </label>
          <Button variant="outline">Save default</Button>
          {ai === "saved" && <span role="status" className="text-pass">Saved.</span>}
          {typeof aierror === "string" && <span role="alert" className="text-danger">{aierror}</span>}
        </form>
      </Section>
    </>
  );
}
