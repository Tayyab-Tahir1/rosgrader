import "server-only";
import { dataDir } from "@/lib/db/db";
import { moodleClientFromEnv } from "@/lib/moodle/client";
import { moodlePort } from "@/lib/publish/moodle-port";
import { fakePublishPort } from "@/lib/publish/testing/fake-port";
import type { PublishPort } from "@/lib/publish/types";

/**
 * The Moodle side of Publish for the acting admin: their own token against the real site, or — in the hermetic e2e run
 * only (E2E_FAKE_MOODLE_PUBLISH=1, never in production) — an in-memory Moodle.
 */
export function publishPort(token: string): PublishPort {
  if (process.env.E2E_FAKE_MOODLE_PUBLISH === "1" && process.env.NODE_ENV !== "production") return fakePublishPort(dataDir());
  return moodlePort(moodleClientFromEnv(), token);
}
