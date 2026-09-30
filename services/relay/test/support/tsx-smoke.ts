/**
 * Runs one full login under tsx — the loader production uses (npm start) — and prints the outcome as JSON.
 * Guards against transforms that break code serialized into the page (esbuild keepNames → `__name`).
 */
import { AttemptManager, DEFAULT_LIMITS } from "../../src/attempts";
import { browserRunner } from "../../src/browser";
import { Logger } from "../../src/logger";
import { FakeSso } from "./fake-sso";
import { FAST, PASSWORD, USERS } from "./harness";

const fake = await new FakeSso({ users: USERS, autoApproveMs: 100 }).start();
const manager = new AttemptManager(
  browserRunner({ channel: process.env.RELAY_BROWSER_CHANNEL ?? "", headless: true, wwwroot: fake.moodleUrl, idpOrigins: [new URL(fake.idpUrl).origin], timing: FAST }),
  new Logger(() => undefined),
  DEFAULT_LIMITS,
);
const created = manager.create("number@example.test", PASSWORD);
let outcome: unknown = created;
if (created.ok) {
  for (let i = 0; i < 400; i++) {
    const view = manager.get(created.attemptId);
    if (view && (view.status.state === "done" || view.status.state === "error")) {
      outcome = { state: view.status.state, known: "token" in view.status && fake.tokens.has(view.status.token), code: "code" in view.status ? view.status.code : undefined };
      break;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
}
manager.close();
await fake.stop();
process.stdout.write(`${JSON.stringify(outcome)}\n`);
