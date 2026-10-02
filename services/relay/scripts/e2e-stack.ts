/**
 * Synthetic login stack for the web app's Playwright suite (apps/web/e2e/relay*.spec.ts):
 * fake Moodle (+ REST web service) and fake Microsoft IdP from test/support, plus the real relay server
 * driving Playwright's Chromium. Loopback only, fixed ports, synthetic accounts only.
 *
 *   E2E_RELAY_PORT (3291) · E2E_MOODLE_PORT (3292) · E2E_IDP_PORT (3293) · RELAY_SHARED_SECRET (required)
 *   Approve a pending MFA request: POST http://127.0.0.1:3293/_control/settle?status=approved[&email=…]
 */
import { AttemptManager, DEFAULT_LIMITS } from "../src/attempts";
import { browserRunner } from "../src/browser";
import { Logger, stdoutSink } from "../src/logger";
import { createRelayServer } from "../src/server";
import { FakeSso, type FakeUser } from "../test/support/fake-sso";

const port = (name: string, fallback: number) => Number(process.env[name] || fallback);
export const E2E_PASSWORD = "Synthetic-E2E-pass!";

function account(mfa: FakeUser["mfa"], id: number, username: string, fullname: string, email: string): FakeUser {
  return { password: E2E_PASSWORD, mfa, totp: "246810", number: "62", moodle: { id, username, fullname, email } };
}

const users: Record<string, FakeUser> = {
  // Same Moodle id as the dev stub's bootstrap admin, so both sign-in paths agree on the account binding. Its Moodle
  // username is the UPN, as auth_oidc sets it: an admin created by Sign in with Microsoft binds only that (S14).
  "admin.bootstrap@example.test": account("number", 900001, "admin.bootstrap@example.test", "Admin Bootstrap", "admin.bootstrap@example.test"),
  "relay.grader@example.test": account("number", 910001, "relay.grader", "Relay Grader", "relay.grader@example.test"),
  "relay.totp@example.test": account("totp", 910002, "relay.totp", "Relay Totp", "relay.totp@example.test"),
  "relay.push@example.test": account("push", 910003, "relay.push", "Relay Push", "relay.push@example.test"),
  // Signs in as this Uni-ID, but the Moodle profile says another address (fix round 1, item 10).
  // Microsoft shows a page the relay does not know: the user is shown it and picks "Use a different method".
  "relay.guided@example.test": account("guided", 910005, "relay.guided", "Relay Guided", "relay.guided@example.test"),
  "relay.alias@example.test": account("none", 910004, "relay.alias", "Relay Alias", "relay.other@example.test"),
  // After the password Microsoft asks for a passkey: the relay can't, so the web app hands over to Microsoft (S14).
  "relay.passkey@example.test": account("passkey", 910006, "relay.passkey", "Relay Passkey", "relay.passkey@example.test"),
  // S16: a passkey first, then "Other ways to sign in" → the method list the user picks from.
  "relay.choose@example.test": {
    ...account("passkey", 910007, "relay.choose", "Relay Choose", "relay.choose@example.test"),
    otherWay: "proofs",
    proofs: ["Passkey", "PhoneAppNotification", "PhoneAppOTP", "OneWaySMS", "TwoWayVoiceMobile"],
  },
};

async function main(): Promise<void> {
  const secret = process.env.RELAY_SHARED_SECRET ?? "";
  if (secret.length < 32) throw new Error("RELAY_SHARED_SECRET (≥ 32 chars) is required");
  const fake = await new FakeSso({ users }).start({ moodle: port("E2E_MOODLE_PORT", 3292), idp: port("E2E_IDP_PORT", 3293) });
  const log = new Logger(stdoutSink);
  const manager = new AttemptManager(
    browserRunner({
      channel: process.env.RELAY_BROWSER_CHANNEL ?? "",
      headless: true,
      wwwroot: fake.moodleUrl,
      idpOrigins: [new URL(fake.idpUrl).origin],
      timing: { pollMs: 100, stuckMs: 8000, unknownGraceMs: 5000, guidedAfterMs: 1500, waitMs: 45_000, humanDelayMs: [0, 20], navTimeoutMs: 15_000 },
    }),
    log,
    { ...DEFAULT_LIMITS, perEmail: 100, global: 500, attemptTimeoutMs: 60_000 },
  );
  const server = createRelayServer(manager, secret, log);
  const relayPort = port("E2E_RELAY_PORT", 3291);
  await new Promise<void>((resolve) => server.listen(relayPort, "127.0.0.1", () => resolve()));
  log.info("e2e.ready", { relay: `http://127.0.0.1:${relayPort}`, moodle: fake.moodleUrl, idp: fake.idpUrl });
  const stop = async () => {
    manager.close();
    server.close();
    await fake.stop();
    process.exit(0);
  };
  process.on("SIGTERM", () => void stop());
  process.on("SIGINT", () => void stop());
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
