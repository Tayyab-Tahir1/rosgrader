import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/db";
import { appVersion } from "@/lib/version";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

/** Liveness + database check for the `rosgrader` updater and systemd. Public; reveals only the version. */
export async function GET(): Promise<Response> {
  try {
    getDb().run(sql`select 1`);
    return Response.json({ ok: true, version: appVersion().version }, { headers: NO_STORE });
  } catch (error) {
    console.error("healthz: database check failed", error instanceof Error ? error.message : "unknown error");
    return Response.json({ ok: false }, { status: 503, headers: NO_STORE });
  }
}
