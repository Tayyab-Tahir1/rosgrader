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

describe("review mails (S9): student code only, never a name", () => {
  const link = "https://rosgrader.example.test/queue/2";
  it("returned: the note, the code and the reviewer; subject on one line", () => {
    const m = renderTemplate("review_returned", { studentCode: "901001", taskTitle: "Task 2", reviewerName: "Admin First", note: "Re-check the wheel rows.\nThanks", link });
    expect(m.subject).toBe("Returned: your grade for student 901001, Task 2");
    for (const body of [m.text, m.html]) {
      expect(body).toContain("901001");
      expect(body).toContain("Re-check the wheel rows.");
    }
    expect(m.subject).not.toMatch(/[\r\n]/);
  });

  it("edited: 'edited by <reviewer>' with one bullet per changed row", () => {
    const m = renderTemplate("review_edited", { studentCode: "901001", taskTitle: "Task 2", reviewerName: "Admin First", changes: ["Wheel layout — Wheels are coaxial: No → Yes", "Comment to the student changed"], link });
    expect(m.subject).toBe("Your grade for student 901001, Task 2 was edited by Admin First");
    expect(m.text).toContain("• Wheel layout — Wheels are coaxial: No → Yes");
    expect(m.html).toContain("Comment to the student changed");
    expect(renderTemplate("review_edited", { studentCode: "1", taskTitle: "T", reviewerName: "A", changes: [], link }).text).toContain("comments or adjustments changed");
  });

  it("escapes a note with markup and refuses more than 20 changed rows", () => {
    const m = renderTemplate("review_returned", { studentCode: "1", taskTitle: "T", reviewerName: "A", note: "<script>alert(1)</script>", link });
    expect(m.html).toContain("&lt;script&gt;");
    expect(m.html).not.toContain("<script>");
    expect(() => parsePayload("review_edited", { studentCode: "1", taskTitle: "T", reviewerName: "A", changes: Array(21).fill("x"), link })).toThrow();
  });

  it("reviewer assignment and digest read naturally", () => {
    expect(renderTemplate("reviewer_assigned", { courseName: "IAS0220", assignedByName: "Admin First", link }).subject).toBe("You review the grades of IAS0220");
    expect(renderTemplate("review_digest", { courseName: "IAS0220", count: 1, link }).subject).toBe("1 grade waiting for your review");
    expect(renderTemplate("review_digest", { courseName: "IAS0220", count: 5, link }).subject).toBe("5 grades waiting for your review");
  });
});
