export interface MockUser {
  name: string;
  email: string;
  role: "admin" | "grader";
  active: boolean;
  lastLogin: string;
  code?: string;
}

export const MOCK_USERS: MockUser[] = [
  { name: "Admin Bootstrap", email: "admin.bootstrap@example.test", role: "admin", active: true, lastLogin: "Today 09:12" },
  { name: "Grader Alpha", email: "grader.alpha@example.test", role: "grader", active: true, lastLogin: "Today 08:47", code: "GA" },
  { name: "Grader Bravo", email: "grader.bravo@example.test", role: "admin", active: true, lastLogin: "Yesterday 17:20", code: "GB" },
  { name: "Grader Charlie", email: "grader.charlie@example.test", role: "grader", active: true, lastLogin: "28 Sep 14:03", code: "GC" },
  { name: "Grader Delta", email: "grader.delta@example.test", role: "grader", active: true, lastLogin: "27 Sep 10:55", code: "GD" },
  { name: "Grader Echo", email: "grader.echo@example.test", role: "grader", active: false, lastLogin: "12 Sep 16:30", code: "GE" },
];

export type MockInviteStatus = "pending" | "used" | "expired" | "revoked";

export interface MockInvite {
  id: number;
  role: "admin" | "grader";
  boundEmail?: string;
  createdBy: string;
  created: string;
  expires: string;
  status: MockInviteStatus;
  usedBy?: string;
}

export const MOCK_INVITES: MockInvite[] = [
  { id: 14, role: "grader", boundEmail: "grader.foxtrot@example.test", createdBy: "Admin Bootstrap", created: "Today 09:15", expires: "7 Oct", status: "pending" },
  { id: 13, role: "grader", createdBy: "Grader Bravo", created: "29 Sep", expires: "6 Oct", status: "pending" },
  { id: 12, role: "grader", boundEmail: "grader.delta@example.test", createdBy: "Admin Bootstrap", created: "26 Sep", expires: "3 Oct", status: "used", usedBy: "Grader Delta" },
  { id: 11, role: "admin", boundEmail: "grader.bravo@example.test", createdBy: "Admin Bootstrap", created: "20 Sep", expires: "27 Sep", status: "used", usedBy: "Grader Bravo" },
  { id: 10, role: "grader", createdBy: "Admin Bootstrap", created: "12 Sep", expires: "19 Sep", status: "expired" },
  { id: 9, role: "grader", boundEmail: "wrong.person@example.test", createdBy: "Admin Bootstrap", created: "11 Sep", expires: "18 Sep", status: "revoked" },
];

export const SAMPLE_INVITE_LINK = "https://rosgrader.example.test/invite/Qm9ndXMtc3ludGhldGljLW1vY2t1cC10b2tlbi0wMDAx";
