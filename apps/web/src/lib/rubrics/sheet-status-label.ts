import type { SheetStatus } from "./task-sheet";

/** The short text a task row and the settings page show for a sheet status. */
export function statusLabel(status: SheetStatus): string {
  switch (status.kind) {
    case "sheet":
      return `Sheet v${status.version}`;
    case "points_missing":
      return `Sheet v${status.version} · points missing`;
    case "not_loaded":
      return "Not loaded";
    case "link_broken":
      return `Link broken: ${status.reason}`;
  }
}
