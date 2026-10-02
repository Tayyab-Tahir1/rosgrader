import { cookies } from "next/headers";
import { rememberMethod } from "@/lib/auth/uniid/method-cookie";
import { forwardCommand } from "../commands";

/**
 * Pick one of the verification methods Microsoft offered (S16). The relay checks the id against what it offered; an
 * accepted choice's type (never its label) is remembered in this browser for the next sign-in.
 */
export async function POST(request: Request) {
  return forwardCommand(request, async (provider, attemptId, body) => {
    const id = typeof body.id === "string" && /^[A-Za-z0-9_#-]{1,40}$/.test(body.id) ? body.id : null;
    if (!id) return "invalid";
    const chosen = await provider.choose(attemptId, id);
    if (chosen.result === "accepted") rememberMethod(await cookies(), chosen.type);
    return chosen.result;
  });
}
