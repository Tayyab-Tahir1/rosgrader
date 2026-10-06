import { describe, expect, it } from "vitest";
import { redactTokens } from "./outbox";
import { renderTemplate } from "./templates";

const base = "https://rosgrader.example.test";

describe("S33 mail templates", () => {
  it("the invite asks for a password, names the sign-in email, and no longer mentions TalTech", () => {
    const m = renderTemplate("invite", { link: `${base}/invite/abc`, courseName: null, inviterName: "Admin One", role: "grader", expiresAt: "2026-10-08T08:00:00.000Z", email: "grader@example.test" });
    expect(m.text).toContain("Open the link to create your password. You'll sign in with grader@example.test.");
    expect(m.text).not.toMatch(/TalTech|Uni-ID/);
    // mails queued before S33 have no email and still render
    const old = renderTemplate("invite", { link: `${base}/invite/abc`, courseName: null, inviterName: "Admin One", role: "grader", expiresAt: "2026-10-08T08:00:00.000Z" });
    expect(old.text).toContain("create your password");
    expect(old.text).not.toMatch(/TalTech|Uni-ID/);
  });

  it("renders the set-up and reset password links with the email, expiry and who sent it", () => {
    const setup = renderTemplate("password_link", { link: `${base}/password/tok`, purpose: "setup", email: "jane@example.test", expiresAt: "2026-10-12T08:00:00.000Z", actorName: "Admin One" });
    expect(setup.subject).toBe("Create your ROSGrader password");
    expect(setup.text).toContain("ROSGrader now uses your email and a password. Create yours:");
    expect(setup.text).toContain("You'll sign in with jane@example.test.");
    expect(setup.text).toContain("Admin One");
    expect(setup.text).toContain("12 October 2026");
    const reset = renderTemplate("password_link", { link: `${base}/password/tok`, purpose: "reset", email: "jane@example.test", expiresAt: "2026-10-05T09:00:00.000Z", actorName: null });
    expect(reset.subject).toBe("Choose a new ROSGrader password");
    expect(reset.text).toContain(`${base}/password/tok`);
    expect(reset.text).toMatch(/didn't ask/);
  });

  it("renders a security notice for every event, naming the admin when one acted", () => {
    const events = ["password_created", "password_changed", "twostep_on", "twostep_off", "twostep_reset", "twostep_failed"] as const;
    const subjects = new Set<string>();
    for (const event of events) {
      const m = renderTemplate("security_notice", { event, actorName: event === "twostep_reset" ? "Admin <One>" : null, link: `${base}/profile` });
      subjects.add(m.subject);
      expect(m.text).toContain(`${base}/profile`);
      expect(m.text).toMatch(/If this wasn't you/);
    }
    expect(subjects.size).toBe(events.length);
    expect(renderTemplate("security_notice", { event: "twostep_failed", actorName: null, link: `${base}/profile` }).text).toContain(
      "Someone entered your password correctly but the authenticator code was wrong. If this wasn't you, change your password.",
    );
    const reset = renderTemplate("security_notice", { event: "twostep_reset", actorName: "Admin <One>", link: `${base}/profile` });
    expect(reset.text).toContain("Admin <One>");
    expect(reset.html).toContain("Admin &lt;One&gt;");
  });

  it("tells the other admins when an admin's two-step was reset", () => {
    const m = renderTemplate("admin_twostep_reset", { actorName: "Senior Admin", targetName: "Other Admin", link: `${base}/admin/users` });
    expect(m.subject).toBe("Two-step reset for Other Admin");
    expect(m.text).toContain("Senior Admin reset the two-step sign-in of the admin Other Admin.");
  });

  it("renders each Moodle access alert with the connection link", () => {
    const subjects = new Set<string>();
    for (const kind of ["expired", "stopped", "reminder", "aging"] as const) {
      const m = renderTemplate("moodle_access", { kind, link: `${base}/admin/moodle`, ...(kind === "aging" ? { expiresBy: "2026-12-20T08:00:00.000Z", estimated: true } : {}) });
      subjects.add(m.subject);
      expect(m.text).toContain(`${base}/admin/moodle`);
    }
    expect(subjects.size).toBe(4);
    expect(renderTemplate("moodle_access", { kind: "expired", link: `${base}/admin/moodle` }).subject).toBe("Your Moodle connection expired — reconnect");
    const estimated = renderTemplate("moodle_access", { kind: "aging", link: `${base}/admin/moodle`, expiresBy: "2026-12-20T08:00:00.000Z", estimated: true }).text;
    expect(estimated).toContain("Your Moodle key expires around 20 December 2026 (estimated).");
    // S34: reconnecting after expiry is the way; the Security keys page is optional (many accounts lack it)
    expect(estimated).toContain("Moodle makes a new key only once this one expires");
    expect(estimated).toContain("only if your Moodle has Preferences → Security keys; many accounts don't");
    expect(estimated).toContain("This also signs your Moodle phone app out");
    expect(renderTemplate("moodle_access", { kind: "aging", link: `${base}/admin/moodle`, expiresBy: "2026-12-20T08:00:00.000Z", estimated: false }).text).toContain("(as Moodle shows)");
  });

  it("redactTokens hides password-link tokens as well as invite tokens", () => {
    const m = redactTokens(renderTemplate("password_link", { link: `${base}/password/SeCrEt_tok-123`, purpose: "setup", email: "jane@example.test", expiresAt: "2026-10-12T08:00:00.000Z", actorName: null }));
    for (const part of [m.subject, m.text, m.html]) expect(part).not.toContain("SeCrEt_tok-123");
    expect(m.text).toContain("/password/[token hidden]");
  });
});
