import { and, desc, eq, gt, inArray, lte } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import { audit } from "@/lib/audit";
import type { Db } from "@/lib/db/db";
import {
  type AdminRemovalProposal,
  adminRemovalProposals,
  adminRemovalVotes,
  appSettings,
  auditLog,
  REMOVAL_ACTIONS,
  type ProposalStatus,
  type RemovalAction,
  users,
  type Vote,
  VOTES,
} from "@/lib/db/schema";
import { activeAdmins, applyAdminRemoval, assertNotLastAdmin, type Tx } from "./admin-rules";
import { assertAdmin } from "./authorize";
import { type Actor, DomainError } from "./types";

/**
 * Admin governance (PLAN §3 "Admin governance"): no admin removes or demotes another alone.
 * A proposal passes with yes ≥ max(2, ⌊eligible/2⌋ + 1), eligible = active admins except the target;
 * it is rejected once that is out of reach and expires after 7 days. The proposer's yes is recorded at creation.
 */
export const PROPOSAL_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function votesNeeded(eligible: number): number {
  return Math.max(2, Math.floor(eligible / 2) + 1);
}

interface Tally {
  eligible: number[];
  needed: number;
  yes: number;
  no: number;
  votes: Map<number, Vote>;
}

/** Electorate: admins who were already admins when the proposal opened, still active, minus the target. */
function tally(tx: Tx, proposal: AdminRemovalProposal): Tally {
  const eligible = activeAdmins(tx, proposal.createdAt)
    .map((a) => a.id)
    .filter((id) => id !== proposal.targetId);
  const votes = new Map<number, Vote>();
  for (const v of tx.select().from(adminRemovalVotes).where(eq(adminRemovalVotes.proposalId, proposal.id)).all()) {
    // Admins who were deactivated or demoted since voting lose their vote.
    if (eligible.includes(v.voterId)) votes.set(v.voterId, v.vote);
  }
  const yes = [...votes.values()].filter((v) => v === "yes").length;
  return { eligible, needed: votesNeeded(eligible.length), yes, no: votes.size - yes, votes };
}

function close(tx: Tx, proposal: AdminRemovalProposal, status: Exclude<ProposalStatus, "open">, now: Date, meta: Record<string, unknown> = {}): void {
  tx.update(adminRemovalProposals).set({ status, closedAt: now }).where(eq(adminRemovalProposals.id, proposal.id)).run();
  audit(tx, { actorId: null, action: `governance.${status}`, target: `proposal:${proposal.id}`, meta: { targetId: proposal.targetId, action: proposal.action, ...meta } }, now);
}

/** Settle one open proposal if it has passed, failed, expired or lost its target. Returns the resulting status. */
function resolve(tx: Tx, proposal: AdminRemovalProposal, now: Date): ProposalStatus {
  if (proposal.status !== "open") return proposal.status;
  if (proposal.expiresAt.getTime() <= now.getTime()) {
    close(tx, proposal, "expired", now);
    return "expired";
  }
  const target = tx.select().from(users).where(eq(users.id, proposal.targetId)).get();
  if (!target || target.role !== "admin" || !target.active) {
    close(tx, proposal, "cancelled", now, { reason: "target_changed" });
    return "cancelled";
  }
  const t = tally(tx, proposal);
  if (t.yes >= t.needed) {
    applyAdminRemoval(tx, proposal.proposerId, proposal.targetId, proposal.action, now);
    close(tx, proposal, "passed", now, { yes: t.yes, no: t.no, eligible: t.eligible.length });
    audit(tx, { actorId: null, action: proposal.action === "demote" ? "user.role" : "user.deactivate", target: `user:${proposal.targetId}`, meta: { via: `proposal:${proposal.id}` } }, now);
    return "passed";
  }
  const pending = t.eligible.length - t.yes - t.no;
  if (t.yes + pending < t.needed) {
    close(tx, proposal, "rejected", now, { yes: t.yes, no: t.no, eligible: t.eligible.length });
    return "rejected";
  }
  return "open";
}

/** Re-check every open proposal (expiry, eligibility changes). Runs on reads and after every admin change. */
export function resolveOpenProposals(tx: Tx, now: Date = new Date()): void {
  for (const proposal of tx.select().from(adminRemovalProposals).where(eq(adminRemovalProposals.status, "open")).all()) {
    resolve(tx, proposal, now);
  }
}

function loadOpen(tx: Tx, proposalId: number, now: Date): AdminRemovalProposal {
  const proposal = tx.select().from(adminRemovalProposals).where(eq(adminRemovalProposals.id, proposalId)).get();
  if (!proposal) throw new DomainError("not_found", "Proposal not found");
  if (resolve(tx, proposal, now) !== "open") throw new DomainError("proposal_closed", "This proposal is already closed.");
  return proposal;
}

export function proposeAdminRemoval(db: Db, actor: Actor, targetId: number, action: RemovalAction, now: Date = new Date()): AdminRemovalProposal {
  if (!REMOVAL_ACTIONS.includes(action)) throw new DomainError("invalid_action", "Unknown action");
  return db.transaction(
    (tx) => {
      assertAdmin(tx, actor);
      resolveOpenProposals(tx, now);
      const target = tx.select().from(users).where(eq(users.id, targetId)).get();
      if (!target || target.role !== "admin" || !target.active) throw new DomainError("not_admin", "Only an active admin can be proposed for removal.");
      if (target.id === actor.id) throw new DomainError("use_step_down", "Use “Step down” to give up your own admin role.");
      assertNotLastAdmin(tx, target.id);
      const eligible = activeAdmins(tx, now).filter((a) => a.id !== target.id).length;
      if (eligible < 2) {
        throw new DomainError("senior_only", "With two admins, only the senior admin can remove or demote the other.");
      }
      const open = tx
        .select({ id: adminRemovalProposals.id })
        .from(adminRemovalProposals)
        .where(and(eq(adminRemovalProposals.targetId, target.id), eq(adminRemovalProposals.status, "open")))
        .get();
      if (open) throw new DomainError("proposal_exists", "There is already an open proposal for this admin.");
      const [proposal] = tx
        .insert(adminRemovalProposals)
        .values({ targetId: target.id, proposerId: actor.id, action, status: "open", createdAt: now, expiresAt: new Date(now.getTime() + PROPOSAL_TTL_MS) })
        .returning()
        .all();
      tx.insert(adminRemovalVotes).values({ proposalId: proposal.id, voterId: actor.id, vote: "yes", at: now }).run();
      audit(tx, { actorId: actor.id, action: "governance.propose", target: `proposal:${proposal.id}`, meta: { targetId: target.id, action } }, now);
      audit(tx, { actorId: actor.id, action: "governance.vote", target: `proposal:${proposal.id}`, meta: { vote: "yes" } }, now);
      resolve(tx, proposal, now);
      return tx.select().from(adminRemovalProposals).where(eq(adminRemovalProposals.id, proposal.id)).get() as AdminRemovalProposal;
    },
    { behavior: "immediate" },
  );
}

/** Cast a vote (one per admin, final). Returns the proposal status after the vote. */
export function voteOnProposal(db: Db, actor: Actor, proposalId: number, vote: Vote, now: Date = new Date()): ProposalStatus {
  if (!VOTES.includes(vote)) throw new DomainError("invalid_vote", "Vote yes or no");
  return db.transaction(
    (tx) => {
      assertAdmin(tx, actor);
      const proposal = loadOpen(tx, proposalId, now);
      if (proposal.targetId === actor.id) throw new DomainError("target_cannot_vote", "You can't vote on a proposal about yourself.");
      if (!tally(tx, proposal).eligible.includes(actor.id)) {
        throw new DomainError("not_eligible", "Only admins who were admins when the proposal opened can vote on it.");
      }
      const existing = tx
        .select({ id: adminRemovalVotes.id })
        .from(adminRemovalVotes)
        .where(and(eq(adminRemovalVotes.proposalId, proposalId), eq(adminRemovalVotes.voterId, actor.id)))
        .get();
      if (existing) throw new DomainError("already_voted", "You have already voted on this proposal.");
      tx.insert(adminRemovalVotes).values({ proposalId, voterId: actor.id, vote, at: now }).run();
      audit(tx, { actorId: actor.id, action: "governance.vote", target: `proposal:${proposalId}`, meta: { vote } }, now);
      return resolve(tx, proposal, now);
    },
    { behavior: "immediate" },
  );
}

export function cancelProposal(db: Db, actor: Actor, proposalId: number, now: Date = new Date()): void {
  db.transaction(
    (tx) => {
      assertAdmin(tx, actor);
      const proposal = loadOpen(tx, proposalId, now);
      if (proposal.proposerId !== actor.id) throw new DomainError("not_proposer", "Only the admin who proposed this can cancel it.");
      tx.update(adminRemovalProposals).set({ status: "cancelled", closedAt: now }).where(eq(adminRemovalProposals.id, proposalId)).run();
      audit(tx, { actorId: actor.id, action: "governance.cancelled", target: `proposal:${proposalId}`, meta: { targetId: proposal.targetId } }, now);
    },
    { behavior: "immediate" },
  );
}

/** An admin gives up their own rights: back to grader, or deactivate the account. Never the last admin. */
export function stepDown(db: Db, actor: Actor, mode: "grader" | "deactivate", now: Date = new Date()): void {
  db.transaction(
    (tx) => {
      assertAdmin(tx, actor);
      applyAdminRemoval(tx, actor.id, actor.id, mode === "grader" ? "demote" : "remove", now);
      audit(tx, { actorId: actor.id, action: "governance.step_down", target: `user:${actor.id}`, meta: { mode } }, now);
      resolveOpenProposals(tx, now);
    },
    { behavior: "immediate" },
  );
}

export interface ProposalView {
  id: number;
  targetId: number;
  targetName: string;
  proposerId: number;
  proposerName: string;
  action: RemovalAction;
  status: ProposalStatus;
  createdAt: Date;
  expiresAt: Date;
  closedAt: Date | null;
  yes: number;
  no: number;
  needed: number;
  eligible: number;
  myVote: Vote | null;
  canVote: boolean;
  canCancel: boolean;
}

/** Proposals for the admin UI (open first, then the latest closed ones). Resolves expiry on read. */
export function listProposals(db: Db, actor: Actor, now: Date = new Date(), limit = 20): ProposalView[] {
  return db.transaction(
    (tx) => {
      assertAdmin(tx, actor);
      resolveOpenProposals(tx, now);
      const target = alias(users, "target");
      const proposer = alias(users, "proposer");
      const rows = tx
        .select({ p: adminRemovalProposals, targetName: target.fullName, proposerName: proposer.fullName })
        .from(adminRemovalProposals)
        .innerJoin(target, eq(target.id, adminRemovalProposals.targetId))
        .innerJoin(proposer, eq(proposer.id, adminRemovalProposals.proposerId))
        .orderBy(desc(adminRemovalProposals.createdAt), desc(adminRemovalProposals.id))
        .limit(limit)
        .all();
      const views = rows.map(({ p, targetName, proposerName }) => {
        const t = tally(tx, p);
        const myVote = t.votes.get(actor.id) ?? null;
        const open = p.status === "open";
        return {
          id: p.id,
          targetId: p.targetId,
          targetName,
          proposerId: p.proposerId,
          proposerName,
          action: p.action,
          status: p.status,
          createdAt: p.createdAt,
          expiresAt: p.expiresAt,
          closedAt: p.closedAt,
          yes: t.yes,
          no: t.no,
          needed: t.needed,
          eligible: t.eligible.length,
          myVote,
          canVote: open && myVote === null && t.eligible.includes(actor.id),
          canCancel: open && p.proposerId === actor.id,
        };
      });
      return views.sort((a, b) => Number(b.status === "open") - Number(a.status === "open"));
    },
    { behavior: "immediate" },
  );
}

/** Open proposals for the banner shown to every admin; empty for graders. */
export function openProposalsForBanner(db: Db, actor: Actor, now: Date = new Date()): ProposalView[] {
  if (actor.role !== "admin") return [];
  return listProposals(db, actor, now, 50).filter((p) => p.status === "open");
}

export interface AdminAddition {
  id: number;
  at: Date;
  text: string;
}

const ADDITION_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Admin additions of the last 7 days for the banner: any single admin may promote a grader or send an admin
 * invite, but every admin sees it happen ("Grader Beta was made admin by Grader Alpha"). Admin-only.
 */
export function recentAdminAdditions(db: Db, actor: Actor, now: Date = new Date()): AdminAddition[] {
  if (actor.role !== "admin") return [];
  const since = new Date(now.getTime() - ADDITION_WINDOW_MS);
  const dismissed = dismissedUpTo(db, actor.id);
  const actorUser = alias(users, "actor_user");
  const rows = db
    .select({ entry: auditLog, actorName: actorUser.fullName })
    .from(auditLog)
    .leftJoin(actorUser, eq(actorUser.id, auditLog.actorId))
    .where(and(inArray(auditLog.action, ["user.role", "invite.create", "invite.redeem"]), gt(auditLog.at, since), lte(auditLog.at, now), gt(auditLog.id, dismissed)))
    .orderBy(desc(auditLog.at), desc(auditLog.id))
    .all();
  const nameOf = (target: string | null) => {
    const id = Number(target?.startsWith("user:") ? target.slice(5) : NaN);
    return Number.isInteger(id) ? (db.select({ n: users.fullName }).from(users).where(eq(users.id, id)).get()?.n ?? "someone") : "someone";
  };
  const additions: AdminAddition[] = [];
  for (const { entry, actorName } of rows) {
    const meta = entry.meta ?? {};
    const by = actorName ?? "an admin";
    if (entry.action === "user.role" && meta.to === "admin") {
      additions.push({ id: entry.id, at: entry.at, text: `${nameOf(entry.target)} was made admin by ${by}` });
    } else if (entry.action === "invite.create" && meta.role === "admin") {
      additions.push({ id: entry.id, at: entry.at, text: `${by} created an admin invite` });
    } else if (entry.action === "invite.redeem" && meta.role === "admin") {
      additions.push({ id: entry.id, at: entry.at, text: `${by} joined as admin through an invite` });
    }
  }
  return additions;
}

/** Per admin: the newest admin-addition entry they dismissed from the banner (S32). Each admin dismisses for themselves. */
const dismissKey = (userId: number) => `governance.additions-dismissed.${userId}`;

function dismissedUpTo(db: Pick<Db, "select">, userId: number): number {
  const value = db.select({ value: appSettings.value }).from(appSettings).where(eq(appSettings.key, dismissKey(userId))).get()?.value;
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
}

/**
 * Hide the admin additions this admin has seen, up to the newest one shown to them (`upToId`). Additions logged after
 * that keep showing, so a new admin or admin invite is never hidden unseen. Only for this admin; others still see them.
 */
export function dismissAdminAdditions(db: Db, actor: Actor, upToId: number, now: Date = new Date()): void {
  assertAdmin(db, actor);
  if (!Number.isSafeInteger(upToId) || upToId < 1) throw new DomainError("invalid_dismiss", "Nothing to dismiss.");
  const seen = recentAdminAdditions(db, actor, now).filter((a) => a.id <= upToId);
  if (seen.length === 0) return;
  const upTo = String(Math.max(...seen.map((a) => a.id)));
  db.insert(appSettings)
    .values({ key: dismissKey(actor.id), value: upTo, updatedBy: actor.id, updatedAt: now })
    .onConflictDoUpdate({ target: appSettings.key, set: { value: upTo, updatedBy: actor.id, updatedAt: now } })
    .run();
}
