import { getCurrentUser } from "@/lib/auth/server";
import { getDb } from "@/lib/db/db";
import { uploadMedia } from "@/lib/media/http";
import { mediaDir } from "@/lib/media/store";

/** Admin media upload, one chunk per request (see lib/media/store.ts). */
export async function POST(request: Request) {
  return uploadMedia(request, {
    user: await getCurrentUser(),
    db: getDb(),
    dir: mediaDir(),
    baseUrl: process.env.ROSGRADER_BASE_URL,
  });
}
