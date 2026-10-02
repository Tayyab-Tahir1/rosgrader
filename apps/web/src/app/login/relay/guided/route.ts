import { parseGuidedAction } from "@/lib/auth/uniid/guided";
import { forwardCommand } from "../commands";

/** Act on the Microsoft page the user is shown: click a control or type into a field, by control number only. */
export async function POST(request: Request) {
  return forwardCommand(request, (provider, attemptId, body) => {
    const action = parseGuidedAction(body);
    return action ? provider.guided(attemptId, action) : Promise.resolve("invalid" as const);
  });
}
