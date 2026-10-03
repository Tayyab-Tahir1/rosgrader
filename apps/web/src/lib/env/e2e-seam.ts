export type Env = Readonly<Record<string, string | undefined>>;

/**
 * Hermetic e2e seams are honoured only by the e2e dev server: an allowlist of NODE_ENV (development or test, exactly)
 * plus ROSGRADER_E2E=1 — a production build, an unset NODE_ENV, a typo or a custom environment name never turns them on.
 */
export function isE2eSeamEnabled(env: Env = process.env): boolean {
  return (env.NODE_ENV === "development" || env.NODE_ENV === "test") && env.ROSGRADER_E2E === "1";
}
