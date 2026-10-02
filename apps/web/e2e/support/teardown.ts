import { rmSync } from "node:fs";

/** Removes the temp data dir this run created (e2e/support/servers.ts); one passed in via E2E_DATA_DIR is kept. */
export default function teardown(): void {
  const dir = process.env.E2E_DATA_DIR;
  if (dir && process.env.E2E_DATA_DIR_OWNED === "1") rmSync(dir, { recursive: true, force: true });
}
