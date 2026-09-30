/**
 * Target of the sign-in forms when JavaScript hasn't taken over (slow phone, script error, CSP problem): the forms
 * POST here instead of doing a native GET that would put the password into the URL, history and logs. The body is
 * never read; the browser is sent back to /login with a notice.
 */
function back(): Response {
  return new Response(null, { status: 303, headers: { location: "/login?nojs=1", "cache-control": "no-store" } });
}

export function POST() {
  return back();
}

export function GET() {
  return back();
}
