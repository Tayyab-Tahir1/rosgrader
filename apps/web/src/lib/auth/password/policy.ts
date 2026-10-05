export const PASSWORD_MIN = 12;
export const PASSWORD_MAX = 128;

/** Shorter email names ("ab@…") would refuse too many good passwords, so only names of 3+ characters count. */
const MIN_LOCAL_PART = 3;

/** Null when the password is acceptable, else a short message for the person choosing it. */
export function passwordProblem(password: string, who: { email: string; fullName?: string | null }): string | null {
  const length = [...password].length;
  if (length < PASSWORD_MIN) return `Use at least ${PASSWORD_MIN} characters.`;
  if (length > PASSWORD_MAX) return `Use at most ${PASSWORD_MAX} characters.`;
  const lower = password.toLowerCase();
  const local = who.email.trim().toLowerCase().split("@")[0] ?? "";
  if (local.length >= MIN_LOCAL_PART && lower.includes(local)) return "Don't use your email address in your password.";
  const name = (who.fullName ?? "").trim().replace(/\s+/g, " ").toLowerCase();
  if (name && lower.trim().replace(/\s+/g, " ") === name) return "Don't use your name as your password.";
  return null;
}
