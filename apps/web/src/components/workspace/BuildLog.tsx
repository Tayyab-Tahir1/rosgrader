import type { WsAnalysis } from "./types";

/** Sandbox build result and the tail of its log. */
export function BuildLog({ build }: { build: WsAnalysis["build"] }) {
  if (!build) return <p className="p-6 text-[0.8125rem] text-ink-3">No build information in this analysis.</p>;
  return (
    <div className="grid gap-2 p-4">
      <p className="text-[0.8125rem]">
        colcon build: <strong className="font-medium">{build.status}</strong>
        {build.reason && <span className="text-ink-2"> · {build.reason}</span>}
        {build.seconds > 0 && <span className="text-ink-3"> · {build.seconds.toFixed(1)} s</span>}
      </p>
      <pre className="overflow-auto rounded-[var(--panel-radius)] border border-rule bg-sunken p-3 font-mono text-xs leading-5 whitespace-pre-wrap text-ink-2">
        {build.log || "(empty log)"}
      </pre>
    </div>
  );
}
