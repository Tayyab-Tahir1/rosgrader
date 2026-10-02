import type { User } from "@/lib/db/schema";

/** Where a signed-in user lands by default. */
export function homeFor(user: Pick<User, "role">): string {
  return user.role === "admin" ? "/admin/overview" : "/queue";
}
