import { headers } from "next/headers";
import type { Appearance } from "@/lib/db/appearance-values";
import { appearanceScript } from "./text-script";

/**
 * The signed-in user's saved text size and code zoom, applied while the page is parsed (before the content below it
 * paints) and mirrored for the head's pre-paint script — so a new device or browser shows the right size at once.
 */
export async function AppearanceScript({ appearance }: { appearance: Appearance }) {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  return <script nonce={nonce} dangerouslySetInnerHTML={{ __html: appearanceScript(appearance) }} />;
}
