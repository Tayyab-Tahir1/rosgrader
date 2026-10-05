import type { ReactNode } from "react";
import { Table, Td, Th, Tr } from "@/components/data/DataTable";
import { RoleBadge } from "@/components/shell/RoleBadge";
import { StatusChip } from "@/components/status/StatusChip";
import { InviteStatusChip, type InviteStatus } from "./InviteStatusChip";

export interface UserRow {
  key: string | number;
  name: string;
  email: string;
  role: "admin" | "grader";
  active: boolean;
  lastLogin: string;
  code?: string | null;
  /** S19: the workbook grader name(s) this user claimed through their invite. */
  excelNames?: string[];
  /** S33: has a password / two-step on. The column shows when any row has it. */
  signIn?: { password: boolean; twoStep: boolean };
}

function SignInCell({ signIn }: { signIn: { password: boolean; twoStep: boolean } }) {
  return (
    <span className="grid text-xs whitespace-nowrap" data-testid="signin-status">
      <span className={signIn.password ? undefined : "text-ink-3"}>Password {signIn.password ? "✓" : "—"}</span>
      <span className={signIn.twoStep ? "text-pass" : "text-ink-3"}>Two-step {signIn.twoStep ? "on" : "off"}</span>
    </span>
  );
}

export function UsersTable({ rows, actions }: { rows: UserRow[]; actions?: (row: UserRow) => ReactNode }) {
  const signInColumn = rows.some((r) => r.signIn);
  return (
    <Table aria-label="Users">
      <thead>
        <tr>
          <Th>Name</Th>
          <Th>Email</Th>
          <Th>Role</Th>
          <Th>Code</Th>
          <Th>Excel name</Th>
          <Th>Status</Th>
          {signInColumn && <Th>Sign-in</Th>}
          <Th>Last sign-in</Th>
          {actions && <Th className="text-right">Actions</Th>}
        </tr>
      </thead>
      <tbody>
        {rows.map((u) => (
          <Tr key={u.key} data-testid={`user-row-${u.email}`} className={u.active ? undefined : "text-ink-3"}>
            <Td className="font-medium">{u.name}</Td>
            <Td className="font-mono text-xs">{u.email}</Td>
            <Td>
              <RoleBadge role={u.role} />
            </Td>
            <Td className="font-mono text-xs">{u.code ?? "—"}</Td>
            <Td className="text-xs text-ink-2">{u.excelNames?.length ? u.excelNames.join(", ") : "—"}</Td>
            <Td>{u.active ? <StatusChip status="pass" label="Active" /> : <StatusChip status="missing" label="Deactivated" />}</Td>
            {signInColumn && <Td>{u.signIn ? <SignInCell signIn={u.signIn} /> : "—"}</Td>}
            <Td className="whitespace-nowrap text-ink-2">{u.lastLogin}</Td>
            {actions && <Td className="text-right">{actions(u)}</Td>}
          </Tr>
        ))}
      </tbody>
    </Table>
  );
}

export interface InviteRow {
  key: string | number;
  role: "admin" | "grader";
  boundEmail?: string | null;
  createdBy: string;
  created: string;
  expires: string;
  status: InviteStatus;
  usedBy?: string | null;
}

export function InvitesTable({ rows, actions }: { rows: InviteRow[]; actions?: (row: InviteRow) => ReactNode }) {
  return (
    <Table aria-label="Invites">
      <thead>
        <tr>
          <Th>Role</Th>
          <Th>Bound to</Th>
          <Th>Status</Th>
          <Th>Created</Th>
          <Th>Expires</Th>
          <Th>Used by</Th>
          {actions && <Th className="text-right">Actions</Th>}
        </tr>
      </thead>
      <tbody>
        {rows.length === 0 && (
          <tr>
            <Td colSpan={7} className="h-16 text-ink-3">
              No invites yet. Use Invite to create a one-time link.
            </Td>
          </tr>
        )}
        {rows.map((i) => (
          <Tr key={i.key} data-testid="invite-row">
            <Td>
              <RoleBadge role={i.role} />
            </Td>
            <Td className="font-mono text-xs">{i.boundEmail ?? <span className="font-sans text-ink-3">No email</span>}</Td>
            <Td>
              <InviteStatusChip status={i.status} />
            </Td>
            <Td className="whitespace-nowrap text-ink-2">
              {i.created} <span className="text-ink-3">by {i.createdBy}</span>
            </Td>
            <Td className="whitespace-nowrap text-ink-2">{i.expires}</Td>
            <Td className="text-ink-2">{i.usedBy ?? "—"}</Td>
            {actions && <Td className="text-right">{actions(i)}</Td>}
          </Tr>
        ))}
      </tbody>
    </Table>
  );
}

export function Section({ title, description, actions, children }: { title: string; description?: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="border-b border-rule">
      <div className="flex flex-wrap items-end justify-between gap-2 px-5 pt-5 pb-3">
        <div>
          <h2 className="text-[0.9375rem] font-semibold">{title}</h2>
          {description && <p className="text-xs text-ink-2">{description}</p>}
        </div>
        {actions}
      </div>
      {children}
    </section>
  );
}
