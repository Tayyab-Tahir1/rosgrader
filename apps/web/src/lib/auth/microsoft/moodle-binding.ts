import type { User } from "@/lib/db/schema";

/**
 * May this Moodle account be bound to the user? Always, unless the user came through Sign in with Microsoft and has no
 * Moodle account yet: then only the Moodle **username** counts, and it must be the stored UPN or its local part.
 * (`auth_oidc` sets the Moodle username from Microsoft's token and users cannot edit it; the profile email they can.)
 */
export function moodleBindAllowed(user: Pick<User, "msOid" | "moodleUserId" | "username">, moodleUsername: string): boolean {
  if (!user.msOid || user.moodleUserId !== null) return true;
  const upn = user.username.trim().toLowerCase();
  const name = moodleUsername.trim().toLowerCase();
  return name === upn || (upn.includes("@") && name === upn.slice(0, upn.indexOf("@")));
}
