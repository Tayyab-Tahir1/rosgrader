export interface AppVersion {
  version: string;
  /** Short git sha of the build, empty when the build had no git checkout. */
  sha: string;
}

/** The release baked into the build by next.config.ts (package.json version + git sha). */
export function appVersion(): AppVersion {
  return {
    version: process.env.NEXT_PUBLIC_APP_VERSION || "dev",
    sha: process.env.NEXT_PUBLIC_GIT_SHA || "",
  };
}

export function formatVersion({ version, sha }: AppVersion, opts: { withSha?: boolean } = {}): string {
  const label = /^\d/.test(version) ? `v${version}` : version;
  return opts.withSha && sha ? `${label} · ${sha}` : label;
}
