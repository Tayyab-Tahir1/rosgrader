import { and, desc, eq, like, or, type SQL } from "drizzle-orm";
import { Search } from "lucide-react";
import type { Metadata } from "next";
import { Table, Td, Th, Tr } from "@/components/data/DataTable";
import { PageHeader } from "@/components/shell/AppShell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { requireAdmin } from "@/lib/auth/server";
import { getDb } from "@/lib/db/db";
import { auditLog, users } from "@/lib/db/schema";
import { formatDateTime } from "@/lib/format";

export const metadata: Metadata = { title: "Audit log" };

const LIMIT = 300;
const AREAS = ["auth", "invite", "user", "governance", "course", "task", "allocation", "grade", "excel", "mail", "publish", "ai"] as const;

export default async function AuditPage({ searchParams }: PageProps<"/admin/audit">) {
  await requireAdmin();
  const sp = await searchParams;
  const q = typeof sp.q === "string" ? sp.q.trim().slice(0, 100) : "";
  const area = AREAS.find((a) => a === sp.area) ?? "";
  const actorId = Number(sp.actor) || null;
  const db = getDb();
  const where: SQL[] = [];
  if (q) where.push(or(like(auditLog.action, `%${q}%`), like(auditLog.target, `%${q}%`))!);
  if (area) where.push(like(auditLog.action, `${area}.%`));
  if (actorId) where.push(eq(auditLog.actorId, actorId));
  const rows = db
    .select({ id: auditLog.id, at: auditLog.at, action: auditLog.action, target: auditLog.target, meta: auditLog.meta, actorName: users.fullName })
    .from(auditLog)
    .leftJoin(users, eq(users.id, auditLog.actorId))
    .where(where.length ? and(...where) : undefined)
    .orderBy(desc(auditLog.at), desc(auditLog.id))
    .limit(LIMIT)
    .all();
  const people = db.select({ id: users.id, name: users.fullName }).from(users).all().sort((a, b) => a.name.localeCompare(b.name));
  return (
    <>
      <PageHeader title="Audit log" description={`Every sign-in, refusal and change, newest first. Latest ${LIMIT} matching entries.`} />
      <form className="flex flex-wrap items-center gap-2 px-5 py-3" role="search" aria-label="Filter audit log">
        <div className="relative w-64">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-ink-3" aria-hidden />
          <Input name="q" defaultValue={q} aria-label="Action or target contains" placeholder="Action or target, e.g. student:12" className="h-8 pl-8" />
        </div>
        <NativeSelect name="area" aria-label="Area" className="w-40" defaultValue={area}>
          <option value="">All areas</option>
          {AREAS.map((a) => (
            <option key={a} value={a}>
              {a}
            </option>
          ))}
        </NativeSelect>
        <NativeSelect name="actor" aria-label="Who" className="w-48" defaultValue={actorId ? String(actorId) : ""}>
          <option value="">Anyone</option>
          {people.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </NativeSelect>
        <Button type="submit" size="sm" variant="outline">
          Filter
        </Button>
      </form>
      <div className="border-t border-rule bg-surface">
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
              <Tr key={r.id} data-testid="audit-row">
                <Td className="whitespace-nowrap text-ink-2">{formatDateTime(r.at)}</Td>
                <Td>{r.actorName ?? <span className="text-ink-3">system</span>}</Td>
                <Td className="font-mono text-xs">{r.action}</Td>
                <Td className="font-mono text-xs text-ink-2">{r.target ?? "—"}</Td>
                <Td className="max-w-md truncate font-mono text-xs text-ink-3" title={r.meta ? JSON.stringify(r.meta) : undefined}>
                  {r.meta ? JSON.stringify(r.meta) : ""}
                </Td>
              </Tr>
            ))}
          </tbody>
        </Table>
        {rows.length === 0 && <p className="px-5 py-6 text-[0.8125rem] text-ink-2">No entries match.</p>}
      </div>
    </>
  );
}
