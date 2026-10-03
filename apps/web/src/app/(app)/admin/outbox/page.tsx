import { RotateCw } from "lucide-react";
import type { Metadata } from "next";
import { Section } from "@/components/admin/UserTables";
import { Table, Td, Th, Tr } from "@/components/data/DataTable";
import { PageHeader } from "@/components/shell/AppShell";
import { StatusChip } from "@/components/status/StatusChip";
import { Button } from "@/components/ui/button";
import { actorOf, requireAdmin } from "@/lib/auth/server";
import { getDb } from "@/lib/db/db";
import { formatDateTime } from "@/lib/format";
import { capturedMessage, listOutbox, outboxSummary } from "@/lib/mail/outbox";
import { getSafetyMode } from "@/lib/safety/mode";
import { chooseTransport } from "@/lib/mail/transport";
import { retryMailAction } from "./actions";
import { OutboxAutoRefresh } from "./OutboxAutoRefresh";

export const metadata: Metadata = { title: "Outbox" };

const STATUS = {
  queued: { status: "in-progress", label: "Queued" },
  sending: { status: "in-progress", label: "Sending" },
  sent: { status: "graded", label: "Sent" },
  failed: { status: "fail", label: "Failed" },
  suppressed: { status: "warn", label: "Suppressed — safe mode" },
} as const;

const TEMPLATE_LABEL: Record<string, string> = {
  invite: "Invitation",
  governance_opened: "Admin vote opened",
  governance_decided: "Admin vote decided",
  grading_reminder: "Grading reminder",
  reviewer_assigned: "Reviewer assigned",
  review_returned: "Grade returned",
  review_edited: "Grade edited by reviewer",
  review_digest: "Review digest",
  students_assigned: "Students assigned",
  submission_resubmitted: "Resubmitted / reopened",
  review_waiting: "Grades waiting for review",
  grade_due: "Grading deadline",
};

function SuppressedMessage({ message }: { message: { subject: string; text: string } | null }) {
  if (!message) return null;
  return (
    <details data-testid="suppressed-message" className="mt-1 whitespace-normal">
      <summary className="cursor-pointer text-accent">What would have been sent</summary>
      <p className="mt-1 font-semibold text-ink">{message.subject}</p>
      <pre className="mt-1 max-h-64 overflow-auto rounded-[var(--p-radius-1)] bg-sunken p-2 font-sans text-xs whitespace-pre-wrap text-ink-2">{message.text}</pre>
    </details>
  );
}

export default async function OutboxPage({ searchParams }: PageProps<"/admin/outbox">) {
  const admin = await requireAdmin();
  const { error } = await searchParams;
  const db = getDb();
  const actor = actorOf(admin);
  const rows = listOutbox(db, actor);
  const summary = outboxSummary(db, actor);
  const choice = chooseTransport();
  const safety = getSafetyMode(db);
  const mode = choice.transport === null ? "off" : choice.transport.kind;
  return (
    <>
      <PageHeader title="Outbox" description="Every email ROSGrader sends: invitations, admin votes, notifications and grading reminders. Failed mails can be retried." />
      {typeof error === "string" && (
        <p role="alert" className="mx-5 mt-4 rounded-[var(--panel-radius)] border border-fail/40 bg-fail-bg px-3 py-2 text-[0.8125rem] text-fail">
          That mail can&apos;t be retried (it was already sent or no longer exists).
        </p>
      )}
      <Section title="Delivery" description="Sent through the dedicated no-reply Gmail account.">
        <div className="grid gap-1.5 px-5 pb-5 text-[0.8125rem]" data-testid="outbox-summary">
          {safety.mode === "safe" && (
            <p role="status" data-testid="outbox-safe-note" className="text-warn">
              Safe mode: only addresses in ROSGRADER_SAFE_MAIL_TO get real mail. Everything else is kept here as &ldquo;suppressed&rdquo; so you can see what would have gone out.
            </p>
          )}
          {mode === "off" && (
            <p role="status" className="text-fail">
              {choice.transport === null && choice.reason}
            </p>
          )}
          {mode === "dev" && (
            <p role="status" className="text-warn">
              Dev mode: mails are captured in the database and not delivered. Set SMTP_USER and SMTP_APP_PASSWORD to send real mail.
            </p>
          )}
          {mode === "smtp" && <p className="text-ink-2">Mail is delivered through smtp.gmail.com.</p>}
          <OutboxAutoRefresh active={rows.some((r) => r.status === "queued" || r.status === "sending")} />
          <p className="text-ink-2">
            {summary.queued} queued · {summary.sent} sent · {summary.suppressed} suppressed · {summary.failed} failed · {summary.sentLast24h} of {summary.cap} daily sends used (last 24 h)
          </p>
        </div>
      </Section>
      <Section title="Mails" description="Newest first. Mail contents are not shown here.">
        <Table aria-label="Outbox">
          <thead>
            <tr>
              <Th>Created</Th>
              <Th>To</Th>
              <Th>Kind</Th>
              <Th>Status</Th>
              <Th>Attempts</Th>
              <Th>Last error</Th>
              <Th className="text-right">Actions</Th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <tr>
                <Td colSpan={7} className="h-16 text-ink-3">
                  Nothing sent yet.
                </Td>
              </tr>
            )}
            {rows.map((r) => (
              <Tr key={r.id} data-testid="outbox-row">
                <Td className="whitespace-nowrap text-ink-2">{formatDateTime(r.createdAt)}</Td>
                <Td className="font-mono text-xs">{r.to}</Td>
                <Td>{TEMPLATE_LABEL[r.template] ?? r.template}</Td>
                <Td>
                  <StatusChip status={STATUS[r.status].status} label={STATUS[r.status].label} />
                  {r.status === "queued" && r.nextAttemptAt && <span className="ml-1.5 text-xs text-ink-3">next try {formatDateTime(r.nextAttemptAt)}</span>}
                  {r.status === "sent" && <span className="ml-1.5 text-xs text-ink-3">{formatDateTime(r.sentAt)}</span>}
                </Td>
                <Td>{r.attempts}</Td>
                <Td className="max-w-xs text-xs text-ink-2" title={r.lastError ?? undefined}>
                  <span className="block truncate">{r.lastError ?? "—"}</span>
                  {r.status === "suppressed" && <SuppressedMessage message={capturedMessage(db, actor, r.id)} />}
                </Td>
                <Td className="text-right">
                  {r.status !== "sent" && r.status !== "suppressed" && r.status !== "sending" && (
                    <form action={retryMailAction}>
                      <input type="hidden" name="id" value={r.id} />
                      <Button size="xs" variant="outline">
                        <RotateCw aria-hidden /> Retry
                      </Button>
                    </form>
                  )}
                </Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      </Section>
    </>
  );
}
