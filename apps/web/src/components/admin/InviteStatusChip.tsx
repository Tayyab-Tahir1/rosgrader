import { StatusChip } from "@/components/status/StatusChip";

export type InviteStatus = "pending" | "used" | "expired" | "revoked";

const MAP = {
  pending: { status: "in-progress", label: "Pending" },
  used: { status: "graded", label: "Used" },
  expired: { status: "missing", label: "Expired" },
  revoked: { status: "fail", label: "Revoked" },
} as const;

export function InviteStatusChip({ status }: { status: InviteStatus }) {
  const m = MAP[status];
  return <StatusChip status={m.status} label={m.label} />;
}
