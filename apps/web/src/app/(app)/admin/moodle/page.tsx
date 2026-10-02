import { eq } from "drizzle-orm";
import { CircleCheck, CircleAlert, Unplug } from "lucide-react";
import type { Metadata } from "next";
import { Section } from "@/components/admin/UserTables";
import { PageHeader } from "@/components/shell/AppShell";
import { Button } from "@/components/ui/button";
import { requireAdmin } from "@/lib/auth/server";
import { loginMode, moodleUrl } from "@/lib/auth/uniid/config";
import { launchUrl, newPassport, signPassport } from "@/lib/auth/uniid/launch-token";
import { getDb } from "@/lib/db/db";
import { users } from "@/lib/db/schema";
import { formatDateTime } from "@/lib/format";
import { connectionView } from "@/lib/moodle/access/connections";
import { serviceAccess } from "@/lib/moodle/access/service";
import { RelayLogin } from "../../../login/RelayLogin";
import { courseLabel, listCourses } from "../../_lib/context";
import { disconnectAction } from "./actions";
import { PasteConnect } from "./PasteConnect";

export const metadata: Metadata = { title: "Moodle connection" };

const FORM_TTL_MS = 15 * 60 * 1000;

function Status({ ok, children }: { ok: boolean; children: React.ReactNode }) {
  const Icon = ok ? CircleCheck : CircleAlert;
  return (
    <p data-testid="moodle-status" className={`flex items-center gap-2 text-[0.8125rem] font-medium ${ok ? "text-pass" : "text-warn"}`}>
      <Icon className="size-4 shrink-0" aria-hidden /> {children}
    </p>
  );
}

export default async function MoodleConnectionPage({ searchParams }: PageProps<"/admin/moodle">) {
  const me = await requireAdmin();
  const { connected, disconnected } = await searchParams;
  const db = getDb();
  const connection = connectionView(db, me.id);
  const working = connection?.status === "ok";
  const courses = listCourses().filter((c) => c.status === "active");
  const usedBy = courses.map((course) => {
    const access = serviceAccess(db, course.id);
    const name = access ? db.select({ name: users.fullName }).from(users).where(eq(users.id, access.userId)).get()?.name : null;
    return { course, name: name ?? null, mine: access?.userId === me.id };
  });
  const passport = newPassport();
  // eslint-disable-next-line react-hooks/purity -- a fresh expiry per request is the point (dynamic page).
  const expiresAt = Date.now() + FORM_TTL_MS;
  const launch = launchUrl(moodleUrl(), passport);

  return (
    <>
      <PageHeader
        title="Moodle connection"
        description="ROSGrader reads Moodle with an admin's own Moodle access: sync and file downloads use any connected admin's, publishing uses the reviewer's own. Signing in to ROSGrader no longer needs Moodle; graders never do."
      />
      {typeof connected === "string" && (
        <p role="status" data-testid="moodle-connected" className="mx-5 mt-4 rounded-[var(--panel-radius)] border border-pass/40 bg-pass-bg px-3 py-2 text-[0.8125rem] text-pass">
          Moodle connected.
        </p>
      )}
      {disconnected === "1" && (
        <p role="status" className="mx-5 mt-4 rounded-[var(--panel-radius)] border border-rule bg-sunken px-3 py-2 text-[0.8125rem] text-ink-2">
          Your Moodle access was removed from ROSGrader.
        </p>
      )}
      <Section title="Your Moodle access" description="Stored encrypted; never shown, logged or shared with graders. It must be your own Moodle account.">
        <div className="grid gap-3 px-5 pb-5 text-[0.8125rem]" data-testid="moodle-connection">
          {connection ? (
            <>
              <Status ok={working}>{working ? "Connected" : "Expired: Moodle no longer accepts it. Reconnect below."}</Status>
              <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1">
                <dt className="text-ink-3">Moodle account</dt>
                <dd className="font-mono text-xs">
                  {connection.username} · #{connection.moodleUserId}
                </dd>
                <dt className="text-ink-3">Connected</dt>
                <dd>{formatDateTime(connection.connectedAt)}</dd>
                <dt className="text-ink-3">Last success</dt>
                <dd data-testid="moodle-last-ok">{connection.lastOkAt ? formatDateTime(connection.lastOkAt) : "—"}</dd>
                <dt className="text-ink-3">Capabilities</dt>
                <dd data-testid="moodle-capabilities">
                  {connection.capabilities ? (
                    <>
                      {connection.capabilities.available.length} of {connection.capabilities.available.length + connection.capabilities.missing.length} needed functions
                      {connection.capabilities.missing.length > 0 && (
                        <span className="block text-xs text-warn">Missing: {connection.capabilities.missing.join(", ")}</span>
                      )}
                    </>
                  ) : (
                    "not checked"
                  )}
                </dd>
              </dl>
              <form action={disconnectAction}>
                <Button type="submit" variant="destructive" size="sm">
                  <Unplug aria-hidden /> Disconnect
                </Button>
              </form>
            </>
          ) : (
            <Status ok={false}>Not connected</Status>
          )}
        </div>
      </Section>
      <Section title="Courses" description="Which admin's access each course uses for sync and downloads. Graders without it see “Waiting for an admin to connect Moodle”.">
        <ul className="grid gap-1.5 px-5 pb-5 text-[0.8125rem]" data-testid="moodle-course-access">
          {usedBy.length === 0 && <li className="text-ink-2">No active course yet.</li>}
          {usedBy.map(({ course, name, mine }) => (
            <li key={course.id} className="flex flex-wrap items-baseline justify-between gap-2 border-b border-rule pb-1.5 last:border-0">
              <span className="font-medium">{courseLabel(course)}</span>
              <span className={name ? "text-ink-2" : "text-warn"}>{name ? `${mine ? "Your" : `${name}'s`} access` : "No access: graders are waiting"}</span>
            </li>
          ))}
        </ul>
      </Section>
      <Section title={connection ? "Reconnect" : "Connect my Moodle access"} description="Either way, the Moodle account must be yours: its username or email must be the one your ROSGrader account uses.">
        <div className="grid gap-6 px-5 pb-6 lg:grid-cols-2">
          {loginMode() === "relay" && (
            <div className="grid content-start gap-2">
              <h3 className="text-sm font-semibold">With your Uni-ID password</h3>
              <p className="text-xs text-ink-2">ROSGrader signs in to Moodle for you once (Authenticator steps appear here). If Microsoft asks for a passkey, use the link instead.</p>
              <RelayLogin mode="connect" />
            </div>
          )}
          <div className="grid content-start gap-2">
            <h3 className="text-sm font-semibold">Paste a Moodle link</h3>
            <p className="text-xs text-ink-2">Works with any sign-in method, including passkeys: you sign in to Moodle yourself.</p>
            <PasteConnect launch={launch} hidden={{ passport, expiresAt: String(expiresAt), signature: signPassport(passport, expiresAt) }} />
          </div>
        </div>
      </Section>
    </>
  );
}
