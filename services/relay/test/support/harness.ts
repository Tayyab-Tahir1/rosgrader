import { type Browser, chromium } from "playwright-core";
import { AttemptManager, type AttemptLimits, type AttemptView, DEFAULT_LIMITS } from "../../src/attempts";
import { browserRunner } from "../../src/browser";
import type { DriverTiming } from "../../src/driver";
import { Logger } from "../../src/logger";
import { FakeSso, type FakeSsoOptions, type FakeUser } from "./fake-sso";

export const FAST: DriverTiming = { pollMs: 50, stuckMs: 3000, unknownGraceMs: 1500, waitMs: 15_000, humanDelayMs: [0, 5], navTimeoutMs: 10_000 };

/** Synthetic accounts. Passwords are unique marker strings so a leak is easy to grep for. */
export const PASSWORD = "Synthetic-Pa55word!relay-marker";

export function user(mfa: FakeUser["mfa"], n: number, extra: Partial<FakeUser> = {}): FakeUser {
  return {
    password: PASSWORD,
    mfa,
    totp: "123456",
    number: "47",
    moodle: { id: 7000 + n, username: `synthetic${n}`, fullname: `Synthetic User ${n}`, email: `synthetic${n}@example.test` },
    ...extra,
  };
}

export const USERS: Record<string, FakeUser> = {
  "number@example.test": user("number", 1),
  "push@example.test": user("push", 2),
  "totp@example.test": user("totp", 3),
  "choice@example.test": user("choice", 4),
  "fido@example.test": user("fido", 5),
  "proofup@example.test": user("proofup", 6),
  "blocked@example.test": user("blocked", 7),
  "aadsts@example.test": user("aadsts", 8),
  "unexpected@example.test": user("unexpected", 9),
  "none@example.test": user("none", 10),
  "guided@example.test": user("guided", 11),
  "guidedframe@example.test": user("guided_frame", 12),
  "passkey@example.test": user("passkey", 13),
  // S16: the passkey page's other way, the method list and the methods behind it.
  "pk.choice@example.test": user("passkey", 14, { otherWay: "proofs", proofs: ["Passkey", "PhoneAppNotification", "PhoneAppOTP", "OneWaySMS", "TwoWayVoiceMobile", "FidoKey"] }),
  "pk.push@example.test": user("passkey", 15, { otherWay: "proofs", proofs: ["PhoneAppNotification", "FidoKey"] }),
  "pk.text@example.test": user("passkey", 16, { otherWay: "text", proofs: ["PhoneAppNotification"] }),
  "pk.loop@example.test": user("passkey", 17, { otherWay: "loop" }),
  "pk.fido@example.test": user("passkey", 18, { otherWay: "proofs", proofs: ["FidoKey", "Passkey"] }),
  "pk.sms@example.test": user("passkey", 19, { otherWay: "proofs", proofs: ["OneWaySMS"] }),
  "pk.call@example.test": user("passkey", 20, { otherWay: "proofs", proofs: ["TwoWayVoiceMobile"] }),
  "passwordless@example.test": user("passwordless", 21),
  // S16 follow-ups: the method list keeps coming back after a pick; a pick that leads to a passkey page again.
  "pk.relist@example.test": user("passkey", 22, { otherWay: "proofs", proofs: ["PhoneAppNotification", "OneWaySMS"], proofTarget: "bounce" }),
  "pk.back@example.test": user("passkey", 23, { otherWay: "proofs", proofs: ["PhoneAppNotification"], proofTarget: "passkey" }),
  // Live check 2026-10-02: the new-UI "Approve sign in" page, and a passkey page whose only way on is Back.
  "newui.number@example.test": user("number", 24, { approveUi: "number" }),
  "newui.push@example.test": user("push", 25, { approveUi: "push" }),
  "pk.newui@example.test": user("passkey", 26, { otherWay: "newui", proofs: ["PhoneAppNotification"], approveUi: "number" }),
  "pk.newuibutton@example.test": user("passkey", 27, { otherWay: "newuibutton", proofs: ["PhoneAppNotification"], approveUi: "number" }),
  "pk.backid@example.test": user("passkey", 28, { otherWay: "back", proofs: ["PhoneAppNotification"], approveUi: "number" }),
  "pk.backtext@example.test": user("passkey", 29, { otherWay: "backtext", proofs: ["PhoneAppNotification"], approveUi: "number" }),
  "pk.backloop@example.test": user("passkey", 30, { otherWay: "backloop" }),
  // S16 follow-ups review: shapes on the Approve page that must not be read as the number, and a blinking number.
  "approve.step@example.test": user("number", 31, { approveUi: "step" }),
  "approve.sronly@example.test": user("number", 32, { approveUi: "sronly" }),
  "approve.phone@example.test": user("push", 33, { approveUi: "phone" }),
  "approve.error@example.test": user("number", 34, { approveUi: "error" }),
  "approve.countdown@example.test": user("push", 35, { approveUi: "countdown" }),
  "approve.blink@example.test": user("number", 36, { approveUi: "blink" }),
  "approve.heading@example.test": user("number", 37, { approveUi: "heading" }),
  "approve.stepsplit@example.test": user("push", 40, { approveUi: "stepsplit" }),
  "approve.phoneline@example.test": user("push", 41, { approveUi: "phoneline" }),
  "approve.errordiv@example.test": user("push", 42, { approveUi: "errordiv" }),
  "approve.countdowndiv@example.test": user("push", 43, { approveUi: "countdowndiv" }),
  "approve.formfooter@example.test": user("push", 44, { approveUi: "formfooter" }),
  "approve.twonumbers@example.test": user("number", 45, { approveUi: "twonumbers" }),
  "approve.outside@example.test": user("number", 46, { approveUi: "outside" }),
  "approve.opacity@example.test": user("number", 47, { approveUi: "opacity" }),
  "approve.remotengc@example.test": user("number", 48, { approveUi: "remotengc" }),
  "approve.remotengcsr@example.test": user("number", 49, { approveUi: "remotengcsr" }),
  "approve.remotengcempty@example.test": user("number", 50, { approveUi: "remotengcempty" }),
  // A passkey page whose only way on is Back, then a pick that leads to a passkey page again.
  "pk.relistgap@example.test": user("passkey", 39, { otherWay: "proofs", proofs: ["PhoneAppNotification", "OneWaySMS"], relistAfterMs: 1000 }),
  "pk.backleft@example.test": user("passkey", 38, { otherWay: "back", proofs: ["PhoneAppNotification"], proofTarget: "passkey" }),
};

export interface Harness {
  fake: FakeSso;
  manager: AttemptManager;
  logs: string[];
  browsers: Browser[];
  stop(): Promise<void>;
}

export async function harness(
  options: Partial<FakeSsoOptions> = {},
  limits: Partial<AttemptLimits> = {},
  idp: "fake" | "untrusted" = "fake",
  timing: Partial<DriverTiming> = {},
  traceProofs = false,
): Promise<Harness> {
  const fake = await new FakeSso({ users: USERS, ...options }).start();
  const logs: string[] = [];
  const browsers: Browser[] = [];
  const log = new Logger((line) => logs.push(line));
  const runner = browserRunner({
    channel: process.env.RELAY_BROWSER_CHANNEL ?? "",
    headless: true,
    wwwroot: fake.moodleUrl,
    idpOrigins: idp === "fake" ? [new URL(fake.idpUrl).origin] : ["https://login.microsoftonline.com"],
    timing: { ...FAST, ...timing },
    traceProofs,
    launch: async (o) => {
      const browser = await chromium.launch({ channel: o.channel || undefined, headless: o.headless });
      browsers.push(browser);
      return browser;
    },
  });
  const manager = new AttemptManager(runner, log, { ...DEFAULT_LIMITS, perEmail: 50, global: 100, ...limits });
  return {
    fake,
    manager,
    logs,
    browsers,
    async stop() {
      manager.close();
      await Promise.all(browsers.map((b) => b.close().catch(() => undefined)));
      await fake.stop();
    },
  };
}

/** Poll an attempt until `predicate` holds (or fail after `timeoutMs`). Reading a `done` consumes the token. */
export async function waitFor(
  manager: AttemptManager,
  id: string,
  predicate: (view: AttemptView) => boolean,
  timeoutMs = 20_000,
): Promise<AttemptView> {
  const end = Date.now() + timeoutMs;
  let last: AttemptView | undefined;
  while (Date.now() < end) {
    last = manager.get(id);
    if (last && predicate(last)) return last;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error(`timed out; last state ${JSON.stringify(last?.status)}`);
}

export const isState = (state: string) => (view: AttemptView) => view.status.state === state;
export const settled = (view: AttemptView) => view.status.state === "done" || view.status.state === "error";

export function start(manager: AttemptManager, email: string, password = PASSWORD, preferredMethod?: string): string {
  const result = manager.create(email, password, { preferredMethod });
  if (!result.ok) throw new Error(`create failed: ${result.code}`);
  return result.attemptId;
}
