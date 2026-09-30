import { forwardCommand } from "../commands";

/** Switch the pending sign-in from Authenticator approval to a verification code. */
export async function POST(request: Request) {
  return forwardCommand(request, (provider, attemptId) => provider.useCode(attemptId));
}
