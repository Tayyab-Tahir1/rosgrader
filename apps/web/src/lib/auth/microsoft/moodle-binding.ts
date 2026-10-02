import type { User } from "@/lib/db/schema";

/** `ROSGRADER_MOODLE_USERNAME_LOCALPART=1`: this Moodle's usernames drop the domain (`first.last`, not the UPN). */
export function localPartUsernames(env: Record<string, string | undefined> = process.env): boolean {
  return env.ROSGRADER_MOODLE_USERNAME_LOCALPART === "1";
}

/**
 * May this Moodle account be bound to the user? Always, unless the user came through Sign in with Microsoft and has no
 * Moodle account yet: then only the Moodle **username** counts, and it must be the stored UPN (case-insensitive), or
 * its part before `@` when `localPart` (ROSGRADER_MOODLE_USERNAME_LOCALPART=1). `auth_oidc` sets the Moodle username
 * from Microsoft's token and users cannot edit it; the profile email they can.
 */
export function moodleBindAllowed(
  user: Pick<User, "msOid" | "moodleUserId" | "username">,
  moodleUsername: string,
  localPart: boolean = localPartUsernames(),
): boolean {
  if (!user.msOid || user.moodleUserId !== null) return true;
  const upn = user.username.trim().toLowerCase();
  const name = moodleUsername.trim().toLowerCase();
  if (name === "") return false;
  return name === upn || (localPart && upn.includes("@") && name === upn.slice(0, upn.indexOf("@")));
}
