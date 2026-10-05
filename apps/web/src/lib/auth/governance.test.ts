import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/lib/db/db";
import { adminRemovalProposals, auditLog, invites, sessions, users } from "@/lib/db/schema";
import { insertUser, memoryDb, testEnv } from "@/test/helpers";
import { createInvite } from "./invites";
import { createSession } from "./session";
import {
  cancelProposal,
  dismissAdminAdditions,
  listProposals,
  recentAdminAdditions,
  openProposalsForBanner,
  PROPOSAL_TTL_MS,
  proposeAdminRemoval,
  stepDown,
  voteOnProposal,
  votesNeeded,
} from "./governance";
import { type Actor, DomainError } from "./types";
import { changeRole, setActive } from "./users";

let db: Db;
const T0 = new Date("2026-10-01T10:00:00Z");
const later = (ms: number) => new Date(T0.getTime() + ms);

/** n admins, most senior first (adminSince one day apart). */
function admins(n: number): Actor[] {
  return Array.from({ length: n }, (_, i) => {
    const u = insertUser(db, "admin", { adminSince: new Date(T0.getTime() - (n - i) * 86_400_000), createdAt: T0 });
    return { id: u.id, role: "admin" as const };
  });
}

const row = (id: number) => db.select().from(users).where(eq(users.id, id)).get()!;
const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    if (error instanceof DomainError) return error.code;
    throw error;
  }
  return "ok";
};

beforeEach(() => {
  testEnv();
  db = memoryDb();
});

describe("vote threshold", () => {
  it("is max(2, floor(eligible/2)+1)", () => {
    expect([1, 2, 3, 4, 5, 6].map(votesNeeded)).toEqual([2, 2, 2, 3, 3, 4]);
  });
});

describe("1 admin", () => {
  it("cannot be removed, demoted or step down (last-admin rule)", () => {
    const [a] = admins(1);
    expect(code(() => stepDown(db, a, "grader"))).toBe("last_admin");
    expect(code(() => changeRole(db, a, a.id, "grader"))).toBe("last_admin");
    expect(code(() => setActive(db, a, a.id, false))).toBe("last_admin");
    expect(row(a.id).role).toBe("admin");
  });
});

describe("2 admins", () => {
  it("the senior admin may remove the junior directly (sessions killed, invites revoked, audited)", () => {
    const [senior, junior] = admins(2);
    createSession(db, junior.id);
    createInvite(db, junior, { role: "grader" });
    setActive(db, senior, junior.id, false, T0);
    expect(row(junior.id).active).toBe(false);
    expect(db.select().from(sessions).where(eq(sessions.userId, junior.id)).all()).toHaveLength(0);
    expect(db.select().from(invites).all().every((i) => i.revokedAt)).toBe(true);
    expect(db.select().from(auditLog).all().map((e) => e.action)).toContain("user.deactivate");
  });

  it("the senior admin may demote the junior directly; adminSince is cleared", () => {
    const [senior, junior] = admins(2);
    changeRole(db, senior, junior.id, "grader");
    expect(row(junior.id)).toMatchObject({ role: "grader", adminSince: null });
  });

  it("the junior admin is refused (no direct removal, no proposal possible)", () => {
    const [senior, junior] = admins(2);
    expect(code(() => setActive(db, junior, senior.id, false))).toBe("senior_only");
    expect(code(() => changeRole(db, junior, senior.id, "grader"))).toBe("senior_only");
    expect(code(() => proposeAdminRemoval(db, junior, senior.id, "remove"))).toBe("senior_only");
    expect(row(senior.id)).toMatchObject({ role: "admin", active: true });
  });

  it("seniority resets when an admin is demoted and promoted again", () => {
    const [senior, junior] = admins(2);
    changeRole(db, senior, junior.id, "grader", T0);
    const g = insertUser(db, "admin", { adminSince: later(1000) });
    changeRole(db, { id: g.id, role: "admin" }, junior.id, "admin", later(2000));
    // Now three admins; demote/promote the old senior via step-down and re-promotion.
    stepDown(db, senior, "grader", later(3000));
    changeRole(db, { id: g.id, role: "admin" }, senior.id, "admin", later(4000));
    expect(row(senior.id).adminSince?.getTime()).toBe(later(4000).getTime());
  });

  it("either admin may step down; the remaining one is the last admin", () => {
    const [senior, junior] = admins(2);
    stepDown(db, senior, "grader");
    expect(row(senior.id).role).toBe("grader");
    expect(code(() => stepDown(db, junior, "deactivate"))).toBe("last_admin");
  });

  it("graders are still deactivated by any admin", () => {
    const [, junior] = admins(2);
    const g = insertUser(db, "grader");
    setActive(db, junior, g.id, false);
    expect(row(g.id).active).toBe(false);
  });
});

describe("3 admins", () => {
  it("direct removal is refused; a proposal passes with 2 yes (proposer + one)", () => {
    const [a, b, c] = admins(3);
    expect(code(() => setActive(db, a, c.id, false))).toBe("proposal_required");
    const p = proposeAdminRemoval(db, a, c.id, "remove", T0);
    expect(p.status).toBe("open");
    expect(voteOnProposal(db, b, p.id, "yes", later(1000))).toBe("passed");
    expect(row(c.id).active).toBe(false);
    const actions = db.select().from(auditLog).all().map((e) => e.action);
    expect(actions).toEqual(expect.arrayContaining(["governance.propose", "governance.vote", "governance.passed", "user.deactivate"]));
  });

  it("is rejected once a pass is impossible", () => {
    const [a, b, c] = admins(3);
    const p = proposeAdminRemoval(db, a, c.id, "demote", T0);
    expect(voteOnProposal(db, b, p.id, "no", later(1))).toBe("rejected");
    expect(row(c.id).role).toBe("admin");
  });

  it("the target cannot vote", () => {
    const [a, , c] = admins(3);
    const p = proposeAdminRemoval(db, a, c.id, "remove", T0);
    expect(code(() => voteOnProposal(db, c, p.id, "no", later(1)))).toBe("target_cannot_vote");
  });

  it("allows one open proposal per target and one vote per admin", () => {
    const [a, b, c] = admins(3);
    proposeAdminRemoval(db, a, c.id, "remove", T0);
    expect(code(() => proposeAdminRemoval(db, b, c.id, "demote", T0))).toBe("proposal_exists");
    const [open] = listProposals(db, a, T0);
    expect(code(() => voteOnProposal(db, a, open.id, "yes", T0))).toBe("already_voted");
  });

  it("expires after 7 days, checked on read and on vote", () => {
    const [a, b, c] = admins(3);
    const p = proposeAdminRemoval(db, a, c.id, "remove", T0);
    expect(openProposalsForBanner(db, b, later(PROPOSAL_TTL_MS - 1))).toHaveLength(1);
    expect(openProposalsForBanner(db, b, later(PROPOSAL_TTL_MS))).toHaveLength(0);
    expect(db.select().from(adminRemovalProposals).get()?.status).toBe("expired");
    expect(code(() => voteOnProposal(db, b, p.id, "yes", later(PROPOSAL_TTL_MS + 1)))).toBe("proposal_closed");
    expect(row(c.id).active).toBe(true);
  });

  it("can be cancelled by the proposer only", () => {
    const [a, b, c] = admins(3);
    const p = proposeAdminRemoval(db, a, c.id, "remove", T0);
    expect(code(() => cancelProposal(db, b, p.id, T0))).toBe("not_proposer");
    cancelProposal(db, a, p.id, T0);
    expect(listProposals(db, a, T0)[0].status).toBe("cancelled");
    expect(code(() => voteOnProposal(db, b, p.id, "yes", T0))).toBe("proposal_closed");
  });

  it("concurrent votes apply the action once; the late vote finds the proposal closed", () => {
    const [a, b, c, d] = admins(4);
    const p = proposeAdminRemoval(db, a, d.id, "demote", T0);
    // eligible = 3 → needed 2: b's yes passes it; c's vote arrives just after and must not re-apply.
    expect(voteOnProposal(db, b, p.id, "yes", later(1))).toBe("passed");
    expect(code(() => voteOnProposal(db, c, p.id, "yes", later(1)))).toBe("proposal_closed");
    expect(db.select().from(auditLog).where(eq(auditLog.action, "governance.passed")).all()).toHaveLength(1);
    expect(row(d.id).role).toBe("grader");
  });

  it("a proposal about someone who stepped down meanwhile is cancelled", () => {
    const [a, , c] = admins(3);
    proposeAdminRemoval(db, a, c.id, "remove", T0);
    stepDown(db, c, "grader", later(1));
    expect(listProposals(db, a, later(2))[0]).toMatchObject({ status: "cancelled" });
  });
});

describe("4 and 5 admins", () => {
  it("4 admins: eligible 3 → needs 2 yes", () => {
    const [a, b, , d] = admins(4);
    const p = proposeAdminRemoval(db, a, d.id, "remove", T0);
    expect(listProposals(db, a, T0)[0]).toMatchObject({ needed: 2, eligible: 3, yes: 1 });
    expect(voteOnProposal(db, b, p.id, "yes", later(1))).toBe("passed");
  });

  it("5 admins: eligible 4 → needs 3 yes; 2 no makes it impossible", () => {
    const [a, b, c, d, e] = admins(5);
    const p = proposeAdminRemoval(db, a, e.id, "remove", T0);
    expect(listProposals(db, b, T0)[0]).toMatchObject({ needed: 3, eligible: 4, canVote: true });
    expect(voteOnProposal(db, b, p.id, "yes", later(1))).toBe("open");
    expect(voteOnProposal(db, c, p.id, "no", later(2))).toBe("open");
    expect(voteOnProposal(db, d, p.id, "no", later(3))).toBe("rejected");
    expect(row(e.id).active).toBe(true);
  });

  it("5 admins: passes with 3 yes", () => {
    const [a, b, c, , e] = admins(5);
    const p = proposeAdminRemoval(db, a, e.id, "demote", T0);
    voteOnProposal(db, b, p.id, "yes", later(1));
    expect(voteOnProposal(db, c, p.id, "yes", later(2))).toBe("passed");
    expect(row(e.id).role).toBe("grader");
  });

  it("admins deactivated meanwhile lose their vote (and shrink the electorate)", () => {
    const [a, b, c, , e] = admins(5);
    const p = proposeAdminRemoval(db, a, e.id, "remove", T0);
    voteOnProposal(db, b, p.id, "yes", later(1)); // yes = a, b (needs 3 of 4)
    // b steps down: b's yes no longer counts; eligible = a, c, d → needs 2; yes = a only.
    stepDown(db, b, "deactivate", later(2));
    expect(listProposals(db, a, later(3))[0]).toMatchObject({ status: "open", yes: 1, needed: 2, eligible: 3 });
    expect(voteOnProposal(db, c, p.id, "yes", later(4))).toBe("passed");
  });

  it("step down to grader keeps the account active; deactivate turns it off", () => {
    const [a, b] = admins(3);
    stepDown(db, a, "grader");
    expect(row(a.id)).toMatchObject({ role: "grader", active: true, adminSince: null });
    stepDown(db, b, "deactivate");
    // Seniority never survives deactivation: the account reverts to grader (fix round 1, item 3).
    expect(row(b.id)).toMatchObject({ role: "grader", active: false, adminSince: null });
  });

  it("the banner lists open proposals to admins only", () => {
    const [a, , c] = admins(3);
    const g = insertUser(db, "grader");
    proposeAdminRemoval(db, a, c.id, "remove", T0);
    expect(openProposalsForBanner(db, c, T0)).toHaveLength(1);
    expect(openProposalsForBanner(db, { id: g.id, role: "grader" }, T0)).toEqual([]);
  });
});

describe("fix round 1 — item 3: governance can't be bypassed by adding admins", () => {
  it("(a) a colluder promoted while a proposal is open can't vote on it or count", () => {
    // Three admins a (senior), b, c; a proposes removing c; c then promotes a friend g (allowed, but too late).
    const [a, b, c] = admins(3);
    const g = insertUser(db, "grader");
    const p = proposeAdminRemoval(db, a, c.id, "remove", T0);
    changeRole(db, c, g.id, "admin", later(1000));
    const colluder: Actor = { id: g.id, role: "admin" };
    expect(code(() => voteOnProposal(db, colluder, p.id, "no", later(2000)))).toBe("not_eligible");
    // Electorate is still a and b only (needs 2): b's yes passes it.
    expect(listProposals(db, a, later(2000))[0]).toMatchObject({ eligible: 2, needed: 2, canVote: false });
    expect(listProposals(db, colluder, later(2000))[0]).toMatchObject({ canVote: false });
    expect(voteOnProposal(db, b, p.id, "yes", later(3000))).toBe("passed");
  });

  it("(b) a removed admin reactivated by a dissenter comes back as a grader", () => {
    const [a, b, c] = admins(3);
    const p = proposeAdminRemoval(db, a, c.id, "remove", T0);
    voteOnProposal(db, b, p.id, "yes", later(1));
    expect(row(c.id)).toMatchObject({ active: false, role: "grader", adminSince: null });
    setActive(db, b, c.id, true, later(2));
    expect(row(c.id)).toMatchObject({ active: true, role: "grader", adminSince: null });
  });

  it("(b') direct removal by the senior of two also reverts to grader; reactivation brings a grader back", () => {
    const [senior, junior] = admins(2);
    setActive(db, senior, junior.id, false, T0);
    expect(row(junior.id)).toMatchObject({ active: false, role: "grader", adminSince: null });
    setActive(db, senior, junior.id, true, later(1));
    expect(row(junior.id).role).toBe("grader");
  });

  it("(b'') a legacy deactivated admin is reactivated as a grader", () => {
    const [a] = admins(1);
    const old = insertUser(db, "admin", { active: false, adminSince: new Date(T0.getTime() - 99_999_999) });
    setActive(db, a, old.id, true, T0);
    expect(row(old.id)).toMatchObject({ active: true, role: "grader", adminSince: null });
  });

  it("(c) the target promotes allies after a proposal opens: they don't count toward eligibility or votes", () => {
    const [a, b, c, d] = admins(4); // eligible for removing d: a, b, c → needs 2
    const p = proposeAdminRemoval(db, a, d.id, "remove", T0);
    const allies = [insertUser(db, "grader"), insertUser(db, "grader"), insertUser(db, "grader")];
    for (const ally of allies) changeRole(db, d, ally.id, "admin", later(500));
    expect(listProposals(db, a, later(600))[0]).toMatchObject({ eligible: 3, needed: 2 });
    for (const ally of allies) {
      expect(code(() => voteOnProposal(db, { id: ally.id, role: "admin" }, p.id, "no", later(700)))).toBe("not_eligible");
    }
    expect(voteOnProposal(db, b, p.id, "yes", later(800))).toBe("passed");
    void c;
  });

  it("proposeAdminRemoval counts only admins who were admins before now", () => {
    const [a, , c] = admins(3);
    const late = insertUser(db, "admin", { adminSince: T0 });
    // At T0 `late` became admin in the same instant: not eligible, so eligible = a, b → needs 2.
    proposeAdminRemoval(db, a, c.id, "remove", T0);
    expect(listProposals(db, a, T0)[0]).toMatchObject({ eligible: 2 });
    void late;
  });

  it("any admin may add admins; promotions and admin invites show in the banner feed for 7 days", () => {
    const [a, b] = admins(2);
    const g = insertUser(db, "grader", { fullName: "Grader Beta" });
    changeRole(db, b, g.id, "admin", T0);
    expect(row(g.id).adminSince?.getTime()).toBe(T0.getTime());
    createInvite(db, a, { role: "admin" }, later(1000));
    const feed = recentAdminAdditions(db, a, later(2000));
    expect(feed.map((x) => x.text)).toEqual([
      expect.stringMatching(/created an admin invite/),
      expect.stringMatching(/Grader Beta was made admin by/),
    ]);
    expect(recentAdminAdditions(db, a, later(8 * 86_400_000))).toEqual([]);
    expect(recentAdminAdditions(db, { id: g.id, role: "grader" }, later(2000))).toEqual([]);
  });
});

describe("dismissing the admin-additions banner (S32)", () => {
  it("hides what this admin has seen, only for them; anything added later still shows", () => {
    const [a, b] = admins(2);
    createInvite(db, a, { role: "admin" }, later(1000));
    createInvite(db, a, { role: "admin" }, later(2000));
    const seen = recentAdminAdditions(db, a, later(3000));
    expect(seen).toHaveLength(2);
    dismissAdminAdditions(db, a, Math.max(...seen.map((x) => x.id)), later(3000));
    expect(recentAdminAdditions(db, a, later(4000))).toEqual([]);
    expect(recentAdminAdditions(db, b, later(4000))).toHaveLength(2);
    createInvite(db, b, { role: "admin" }, later(5000));
    expect(recentAdminAdditions(db, a, later(6000)).map((x) => x.text)).toEqual([expect.stringMatching(/created an admin invite/)]);
  });

  it("hides only up to the newest addition the admin was shown; one logged since then stays", () => {
    const [a, b] = admins(2);
    createInvite(db, a, { role: "admin" }, later(1000));
    const shown = recentAdminAdditions(db, a, later(2000))[0].id;
    // b adds an admin invite after the banner was rendered for a, before a clicks Dismiss
    createInvite(db, b, { role: "admin" }, later(3000));
    dismissAdminAdditions(db, a, shown, later(4000));
    expect(recentAdminAdditions(db, a, later(4000)).map((x) => x.id)).not.toContain(shown);
    expect(recentAdminAdditions(db, a, later(4000))).toHaveLength(1);
    // a later dismissal with an older id never brings the hidden ones back
    const newest = recentAdminAdditions(db, a, later(4000))[0].id;
    dismissAdminAdditions(db, a, newest, later(4000));
    dismissAdminAdditions(db, a, shown, later(4000));
    expect(recentAdminAdditions(db, a, later(4000))).toEqual([]);
  });

  it("refuses graders and malformed ids", () => {
    const [a] = admins(1);
    const g = insertUser(db, "grader");
    createInvite(db, a, { role: "admin" }, later(1000));
    expect(() => dismissAdminAdditions(db, { id: g.id, role: "grader" }, 1, later(2000))).toThrow();
    for (const bad of [0, -1, Number.NaN, 1.5]) expect(() => dismissAdminAdditions(db, a, bad, later(2000))).toThrow(DomainError);
    expect(recentAdminAdditions(db, a, later(2000))).toHaveLength(1);
  });
});
