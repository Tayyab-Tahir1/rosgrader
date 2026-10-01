import { describe, expect, it } from "vitest";
import { FOOTER_NOTE, parsePayload, renderTemplate } from "./templates";

const invite = {
  link: "https://rosgrader.example.test/invite/abc123",
  courseName: "IAS0220 <Autumn>",
  inviterName: "Admin \"One\"",
  role: "grader" as const,
  expiresAt: "2026-10-08T08:00:00.000Z",
};

describe("mail templates", () => {
  it("renders the invite with course, inviter, role, expiry and the one-time link in both parts", () => {
    const m = renderTemplate("invite", invite);
    expect(m.subject).toContain("grader");
    for (const body of [m.text, m.html]) {
      expect(body).toContain("https://rosgrader.example.test/invite/abc123");
      expect(body).toContain("8 October 2026");
    }
    expect(m.text).toContain('Admin "One"');
    expect(m.text).toContain("IAS0220 <Autumn>");
  });

  it("escapes every interpolated value in the HTML part", () => {
    const m = renderTemplate("invite", invite);
    expect(m.html).toContain("IAS0220 &lt;Autumn&gt;");
    expect(m.html).toContain("Admin &quot;One&quot;");
    expect(m.html).not.toContain("<Autumn>");
  });

  it("carries the maker credit and the do-not-reply note, and no reply address", () => {
    const m = renderTemplate("grading_reminder", { taskTitle: "Task 2", courseName: "IAS0220", remaining: 3, link: "https://rosgrader.example.test/queue" });
    for (const body of [m.text, m.html]) {
      expect(body).toContain(FOOTER_NOTE);
      expect(body).toContain("Tayyab Tahir");
    }
    expect(m.subject).toBe("3 students left to grade for Task 2");
    expect(m.text).not.toMatch(/reply-to/i);
  });

  it("uses singular wording for one student left", () => {
    const m = renderTemplate("grading_reminder", { taskTitle: "Task 1", courseName: "C", remaining: 1, link: "https://x.example.test/q" });
    expect(m.subject).toBe("1 student left to grade for Task 1");
  });

  it("keeps subjects on one line even if a name contains a newline", () => {
    const m = renderTemplate("governance_opened", {
      proposalId: 4,
      proposerName: "A",
      targetName: "Evil\r\nBcc: attacker@example.test",
      action: "remove",
      expiresAt: "2026-10-08T08:00:00.000Z",
      link: "https://rosgrader.example.test/admin/users#governance",
    });
    expect(m.subject).not.toMatch(/[\r\n]/);
  });

  it("describes each governance outcome", () => {
    const base = { proposalId: 1, targetName: "T", action: "demote" as const, link: "https://rosgrader.example.test/admin/users" };
    expect(renderTemplate("governance_decided", { ...base, outcome: "passed" }).text).toContain("passed");
    expect(renderTemplate("governance_decided", { ...base, outcome: "expired" }).text).toContain("expired");
  });

  it("rejects a payload that doesn't fit its template", () => {
    expect(() => parsePayload("invite", { link: "not a url" })).toThrow();
    expect(() => parsePayload("grading_reminder", { taskTitle: "T", courseName: "C", remaining: 0, link: "https://x.example.test" })).toThrow();
  });
});
