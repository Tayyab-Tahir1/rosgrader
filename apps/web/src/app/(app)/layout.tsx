import type { ReactNode } from "react";
import { SafetyBanner } from "@/components/safety/SafetyBanner";
import { GovernanceBanner } from "@/components/governance/GovernanceBanner";
import { ReviewerBanner } from "@/components/review/ReviewerBanner";
import { effectiveReviewer, reviewerFallbacks } from "@/lib/review/reviewer";
import { reviewCount } from "@/lib/review/review";
import { AppShell } from "@/components/shell/AppShell";
import { CourseSwitcher, LiveTaskSwitcher } from "@/components/shell/ContextSwitchers";
import { navFor } from "@/components/shell/nav";
import { SignOutItem } from "@/components/shell/SignOutItem";
import { openProposalsForBanner, recentAdminAdditions } from "@/lib/auth/governance";
import { SyncStoppedBanner, syncStopped } from "@/components/admin/MoodleHealth";
import { hasPassword } from "@/lib/auth/password/accounts";
import { actorOf, currentAuthMethod, homeFor, requireUser } from "@/lib/auth/server";
import { getAppearance } from "@/lib/db/appearance";
import { getDb } from "@/lib/db/db";
import { getSafetyMode } from "@/lib/safety/mode";
import { connectionHealth } from "@/lib/moodle/access/watch";
import { storageAttention } from "@/lib/retention/attention";
import { ensureBackgroundWork } from "./_lib/background";
import { switchCourseAction } from "./_lib/actions";
import { courseLabel, courseTasks, currentCourse, listCourses } from "./_lib/context";

export default async function AppLayout({ children }: { children: ReactNode }) {
  const user = await requireUser();
  // the in-process mail sender starts with the first signed-in page view after a restart
  ensureBackgroundWork();
  const proposals = openProposalsForBanner(getDb(), actorOf(user));
  const additions = recentAdminAdditions(getDb(), actorOf(user));
  const safety = getSafetyMode(getDb());
  const course = await currentCourse();
  const courseOptions = listCourses().map((c) => ({ id: c.id, label: courseLabel(c), archived: c.status === "archived" }));
  const tasks = course ? courseTasks(course.id).map((t) => ({ id: t.id, title: t.title })) : [];
  // the reviewer's badge: grades waiting for them in the course they are looking at
  const waiting = course && user.role === "admin" && effectiveReviewer(getDb(), course.id)?.id === user.id ? reviewCount(getDb(), course.id) : 0;
  const storage = user.role === "admin" ? await storageAttention(getDb()) : null;
  const moodleStopped = user.role === "admin" && syncStopped(connectionHealth(getDb()));
  const badges: Record<string, number> = { review: waiting, storage: storage?.coursesToReview ?? 0 };
  // dev sign-in (dev servers and e2e only) never needs a password
  const needsPassword = !hasPassword(getDb(), user.id) && (await currentAuthMethod()) !== "dev";
  const nav = navFor(user.role).map((item) => (badges[item.key] > 0 ? { ...item, badge: badges[item.key] } : item));
  return (
    <AppShell
      user={{ name: user.fullName, email: user.email, role: user.role }}
      appearance={getAppearance(getDb(), user.id)}
      nav={nav}
      homeHref={homeFor(user)}
      profileHref="/profile"
      aboutHref="/about"
      signOut={<SignOutItem />}
      banner={<SafetyBanner mode={safety.mode} forcedByEnv={safety.forcedByEnv} isAdmin={user.role === "admin"} />}
      context={
        <>
          <CourseSwitcher
            label={course ? courseLabel(course) : "No course yet"}
            courses={courseOptions}
            currentId={course?.id}
            action={switchCourseAction}
          />
          <LiveTaskSwitcher tasks={tasks} />
        </>
      }
    >
      {moodleStopped && <SyncStoppedBanner />}
      {needsPassword && (
        <p role="status" data-testid="password-banner" className="mx-5 mt-4 rounded-[var(--panel-radius)] border border-accent/40 bg-accent-soft px-3 py-2 text-[0.8125rem]">
          Sign-in now uses email and password.{" "}
          <a href="/profile#security" className="font-medium underline">
            Create your password in Profile → Sign-in &amp; security
          </a>
          .
        </p>
      )}
      <GovernanceBanner proposals={proposals} additions={additions} />
      {user.role === "admin" && <ReviewerBanner fallbacks={reviewerFallbacks(getDb())} />}
      {storage?.diskPercent != null && (
        <p role="alert" data-testid="disk-banner" className="mx-5 mt-4 rounded-[var(--panel-radius)] border border-fail/40 bg-fail-bg px-3 py-2 text-[0.8125rem] text-fail">
          The server disk is {storage.diskPercent}% full. See{" "}
          <a href="/admin/storage" className="font-medium underline">
            Admin → Storage
          </a>
          .
        </p>
      )}
      {children}
    </AppShell>
  );
}
