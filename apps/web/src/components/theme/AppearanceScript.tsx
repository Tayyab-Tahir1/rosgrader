import { headers } from "next/headers";
import type { Appearance } from "@/lib/db/appearance-values";
import { appearanceScript } from "./text-script";

/**
 * The signed-in user's saved text size and code zoom, applied while the page is parsed (before the content below it
 * paints) and mirrored for the head's pre-paint script — so a new device or browser shows the right size at once.
 * The script is raw HTML inside a hidden wrapper rather than a React <script>: it runs on a full page load only, and
 * React neither re-creates nor warns about it on client navigation (AppearanceSync covers that case).
 */
export async function AppearanceScript({ appearance }: { appearance: Appearance }) {
  const nonce = (await headers()).get("x-nonce") ?? "";
  // the nonce is a server-made base64 token; the script body holds only validated values (see appearanceScript)
  const safeNonce = nonce.replace(/[^A-Za-z0-9+/=_-]/g, "");
  return <div hidden suppressHydrationWarning dangerouslySetInnerHTML={{ __html: `<script nonce="${safeNonce}">${appearanceScript(appearance)}</script>` }} />;
}
