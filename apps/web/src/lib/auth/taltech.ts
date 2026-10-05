/**
 * S33: people sign in with email + password. The old TalTech Uni-ID sign-in for people is an operator-only emergency
 * and bootstrap switch (`ROSGRADER_TALTECH_SIGNIN=1`), off by default. Admin → Moodle connection never needs it.
 */
export function taltechSignInEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.ROSGRADER_TALTECH_SIGNIN === "1";
}
