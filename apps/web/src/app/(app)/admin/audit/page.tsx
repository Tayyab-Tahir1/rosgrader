import type { Metadata } from "next";
import { Table, Td, Th, Tr } from "@/components/data/DataTable";
import { PageHeader } from "@/components/shell/AppShell";
import { listAudit } from "@/lib/audit";
import { actorOf, requireAdmin } from "@/lib/auth/server";
import { getDb } from "@/lib/db/db";
import { formatDateTime } from "@/lib/format";

export const metadata: Metadata = { title: "Audit log" };

export default async function AuditPage() {
  const admin = await requireAdmin();
  const rows = listAudit(getDb(), actorOf(admin), 300);
  return (
    <>
      <PageHeader title="Audit log" description="Every sign-in, refusal and change, newest first. Latest 300 entries." />
      <Table aria-label="Audit log">
        <thead>
          <tr>
            <Th>When</Th>
            <Th>Who</Th>
            <Th>Action</Th>
            <Th>Target</Th>
            <Th>Details</Th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <Tr key={r.id}>
              <Td className="whitespace-nowrap text-ink-2">{formatDateTime(r.at)}</Td>
              <Td>{r.actorName ?? <span className="text-ink-3">system</span>}</Td>
              <Td className="font-mono text-xs">{r.action}</Td>
              <Td className="font-mono text-xs text-ink-2">{r.target ?? "—"}</Td>
              <Td className="max-w-md truncate font-mono text-xs text-ink-3">{r.meta ? JSON.stringify(r.meta) : ""}</Td>
            </Tr>
          ))}
        </tbody>
      </Table>
    </>
  );
}
