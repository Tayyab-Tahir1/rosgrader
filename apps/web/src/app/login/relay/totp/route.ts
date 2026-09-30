import { forwardCommand } from "../commands";

/** Submit the verification code for the pending sign-in. */
export async function POST(request: Request) {
  return forwardCommand(request, (provider, attemptId, body) => {
    const code = typeof body.code === "string" ? body.code.trim() : "";
    return /^\d{6,8}$/.test(code) ? provider.submitTotp(attemptId, code) : Promise.resolve("invalid" as const);
  });
}
