import "server-only";
import { cookies } from "next/headers";
import { baseUrl } from "@/lib/auth/invites";
import { isSameOrigin } from "@/lib/auth/origin";
import { attemptCookieName, openAttempt } from "@/lib/auth/uniid/attempt-cookie";
import { loginMode } from "@/lib/auth/uniid/config";
import { UniIdRelayProvider } from "@/lib/auth/uniid/relay-provider";

const STATUS = { accepted: 202, invalid: 400, not_found: 410, not_waiting: 409, stale: 409, rate_limited: 429, unavailable: 503 } as const;

/** Shared by /login/relay/{totp,use-code,guided,choose}: forward a user command to this browser's attempt. */
export async function forwardCommand(
  request: Request,
  send: (provider: UniIdRelayProvider, attemptId: string, body: Record<string, unknown>) => Promise<keyof typeof STATUS>,
): Promise<Response> {
  const headers = { "cache-control": "no-store" };
  if (loginMode() !== "relay") return Response.json({ error: "disabled" }, { status: 404, headers });
  if (!isSameOrigin(request, baseUrl())) return Response.json({ error: "forbidden" }, { status: 403, headers });
  const pending = openAttempt((await cookies()).get(attemptCookieName())?.value);
  if (!pending) return Response.json({ result: "not_found" }, { status: 410, headers });
  const body = ((await request.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
  const sent: string = await send(UniIdRelayProvider.fromEnv(), pending.attemptId, body);
  // The relay's answer is checked, not trusted: anything unexpected reads as "unavailable".
  const result = Object.hasOwn(STATUS, sent) ? (sent as keyof typeof STATUS) : "unavailable";
  return Response.json({ result }, { status: STATUS[result], headers });
}
