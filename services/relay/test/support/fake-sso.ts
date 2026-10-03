import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * A local, synthetic stand-in for TalTech Moodle + Microsoft Entra, serving the static pages in test/pages.
 * Two servers on 127.0.0.1 (two origins): "Moodle" and the "IdP". Nothing here talks to the network.
 */

export type MfaMode =
  | "none"
  | "number"
  | "push"
  | "totp"
  | "choice"
  | "fido"
  | "proofup"
  | "blocked"
  | "aadsts"
  | "unexpected"
  | "guided"
  | "guided_frame"
  | "passkey"
  | "passwordless";

export interface MoodleProfile {
  id: number;
  username: string;
  fullname: string;
  email: string;
}

export interface FakeUser {
  password: string;
  mfa: MfaMode;
  totp?: string;
  number?: string;
  moodle: MoodleProfile;
  /** passkey: what the passkey page offers instead (S16). "proofs" = #signInAnotherWay to the method list; "text" = a
   * button without id, found by its text; "loop" = a link back to another passkey page; "none" (default) = nothing. */
  otherWay?: "proofs" | "text" | "loop" | "none" | "newui" | "newuibutton" | "back" | "backtext" | "backloop";
  /** The method list's options as Microsoft data-values (default: Authenticator notification + verification code). */
  proofs?: readonly string[];
  /** Where every option of the method list leads instead of its method: "bounce" = an unknown page that returns to
   * the list (Microsoft re-showing it), "passkey" = a passkey page again. */
  proofTarget?: "bounce" | "passkey";
  /** The new-UI "Approve sign in" page instead of the classic number / push pages (live 2026-10-02), with or without a number. */
  approveUi?: ApproveVariant;
  /** The method list leaves by itself once, this many ms after it is first shown, for an unknown page held 1.2 s, then
   * comes back (Microsoft re-rendering it). */
  relistAfterMs?: number;
}

const PHONE = "+372 5555 1234";
/** Synthetic option texts, phone numbers included, as Microsoft shows them. */
const PROOF_LABELS: Record<string, string> = {
  PhoneAppNotification: "Approve a request on my Microsoft Authenticator app",
  PhoneAppOTP: "Use a verification code",
  OneWaySMS: `Text ${PHONE}`,
  TwoWayVoiceMobile: `Call ${PHONE}`,
  FidoKey: "Use a security key",
  Passkey: "Use a passkey",
};

/**
 * The new-UI "Approve sign in" page: "number" / "push" as seen live, and shapes that must not be taken for the number
 * (S16 follow-ups review): a step counter, a screen-reader-only digit, a phone suffix in a sentence, an error code, a
 * countdown; "blink" shows and hides the number every 150 ms; "heading" shows the number as a heading.
 */
export type ApproveVariant =
  | "number"
  | "push"
  | "step"
  | "sronly"
  | "phone"
  | "error"
  | "countdown"
  | "blink"
  | "heading"
  // A stand-alone digit and no words asking for a number (last review round): all must read as push.
  | "stepsplit"
  | "phoneline"
  | "errordiv"
  | "countdowndiv"
  | "formfooter"
  // With the words asking for a number: two numbers (→ push), a digit outside <main> or under an opacity:0 parent (→ 47).
  | "twonumbers"
  | "outside"
  | "opacity"
  // The new UI's own number id (live 2026-10-03), with nothing else that could find it: no cue, no class, aria-live.
  | "remotengc"
  // The id holding more than the number (an sr-only duplicate), or shown but empty: the shape search decides (→ 47).
  | "remotengcsr"
  | "remotengcempty";

export type LaunchMode = "redirect" | "html" | "bad_siteid" | "no_token";

export interface FakeSsoOptions {
  users: Record<string, FakeUser>;
  /** Approve (number/push) this many ms after the MFA page is first shown. Unset = wait for approve(). */
  autoApproveMs?: number;
  launch?: LaunchMode;
  /** Show the account picker before the email page. */
  picker?: boolean;
  /**
   * First Microsoft page: "split" = email page, then password page (default); "combined" = one page with both
   * boxes; "combined-locked" = both boxes visible but the password box is disabled (email first, then password).
   */
  loginPage?: "split" | "combined" | "combined-locked";
  /** Moodle shows a fatal error on the OIDC callback. */
  moodleError?: boolean;
  /** WS functions reported by core_webservice_get_site_info. */
  functions?: string[];
}

type MfaStatus = "pending" | "approved" | "denied" | "timeout";

interface Flow {
  email?: string;
  mfaStatus: MfaStatus;
  picked: boolean;
  relisted?: boolean;
  timer?: NodeJS.Timeout;
}

const PAGES = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "pages");

const escape = (value: string) =>
  value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);

function page(name: string, vars: Record<string, string> = {}, raw: Record<string, string> = {}): string {
  let html = readFileSync(path.join(PAGES, `${name}.html`), "utf8");
  for (const [key, value] of Object.entries(raw)) html = html.split(`{{${key}}}`).join(value);
  for (const [key, value] of Object.entries(vars)) html = html.split(`{{${key}}}`).join(escape(value));
  return html;
}

function html(res: ServerResponse, body: string, status = 200, headers: Record<string, string> = {}): void {
  res.writeHead(status, { "content-type": "text/html; charset=utf-8", ...headers });
  res.end(body);
}

function redirect(res: ServerResponse, location: string, status = 302, headers: Record<string, string> = {}): void {
  res.writeHead(status, { location, ...headers });
  res.end();
}

function json(res: ServerResponse, body: unknown, status = 200): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

async function body(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

function listen(server: Server, port = 0): Promise<string> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`));
  });
}

export const DEFAULT_FUNCTIONS = [
  "core_webservice_get_site_info",
  "core_user_get_users_by_field",
  "core_enrol_get_users_courses",
  "core_enrol_get_enrolled_users",
  "mod_assign_get_assignments",
  "mod_assign_get_submissions",
  "mod_assign_get_grades",
  "mod_assign_get_user_flags",
  "tool_mobile_get_config",
];

/**
 * One synthetic course every token can read (web e2e: "sync works" after an admin connects Moodle). Any other course
 * id answers like a course this account can't see.
 */
export const FAKE_COURSE = {
  id: 777001,
  fullname: "Synthetic Robotics (Autumn 2026)",
  student: { id: 880001, fullname: "Synthetic Student One", email: "synthetic.student.one@example.test", idnumber: "990001" },
  assignment: { id: 660001, cmid: 670001, name: "Task 1 — synthetic" },
} as const;

function courseFunction(fn: string | null, params: URLSearchParams): unknown {
  const c = FAKE_COURSE;
  switch (fn) {
    case "core_enrol_get_users_courses":
      return [{ id: c.id, fullname: c.fullname, shortname: "SYN-2026" }];
    case "core_enrol_get_enrolled_users":
      return Number(params.get("courseid")) === c.id ? [{ ...c.student, username: "synthetic.student.one", roles: [{ shortname: "student" }] }] : [];
    case "mod_assign_get_assignments":
      return Number(params.get("courseids[0]")) === c.id
        ? { courses: [{ id: c.id, fullname: c.fullname, assignments: [{ ...c.assignment, course: c.id, duedate: 1_790_000_000, cutoffdate: 0 }] }] }
        : { courses: [] };
    case "mod_assign_get_submissions":
      return { assignments: [{ assignmentid: c.assignment.id, submissions: [{ id: 1, userid: c.student.id, timemodified: 1_789_900_000, status: "submitted", plugins: [] }] }] };
    case "mod_assign_get_user_flags":
      return { assignments: [{ assignmentid: c.assignment.id, userflags: [] }] };
    default:
      return undefined;
  }
}

function approveBlock(variant: ApproveVariant, n: string): string {
  const number = `<div class="ext-display-sign" id="num">${n}</div><p>Open your Authenticator app, and enter the number shown to sign in.</p>`;
  const push = "<p>Check your Microsoft Authenticator app to approve this sign-in.</p>";
  switch (variant) {
    case "number":
      return number;
    case "push":
      return push;
    case "step":
      return `<div class="progress">Step <span>1</span> of 2</div><div style="display:none">9</div>${number}`;
    case "sronly":
      return `<span class="sr-only" style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0)">3</span>${number}`;
    case "phone":
      return `<p>We sent a notification to your phone ending in <span>34</span>. Approve it to continue.</p>`;
    case "error":
      return `<div role="alert">Something went wrong. Error code: <span>500</span></div><div aria-hidden="true"><div>500</div></div>${number}`;
    case "countdown":
      return `${push}<div>Request expires in <span role="timer" aria-live="polite" id="t">59</span> s</div><div class="clock" aria-live="polite"><div id="c">59</div></div><script>let t=59;setInterval(()=>{t-=1;document.getElementById("t").textContent=String(t);document.getElementById("c").textContent=String(t);},200)</script>`;
    case "blink":
      return `${number}<script>setInterval(()=>{const e=document.getElementById("num");e.style.display=e.style.display==="none"?"block":"none";},150)</script>`;
    case "stepsplit":
      return `<div class="progress"><span>1</span><span>of 2</span></div>${push}`;
    case "phoneline":
      return `<p>We sent a notification to your phone ending in</p><div>34</div>${push}`;
    case "errordiv":
      return `<div>500</div>${push}`;
    case "countdowndiv":
      return `${push}<div id="c">59</div><script>let c=59;setInterval(()=>{c-=1;document.getElementById("c").textContent=String(c);},200)</script>`;
    case "formfooter":
      return `${push}<div class="card-footer"><div>12</div></div>`;
    case "remotengc":
      return `<div id="idRemoteNGC_DisplaySign" aria-live="polite">${n}</div><div>12</div>${push}`;
    case "remotengcsr":
      return `<div id="idRemoteNGC_DisplaySign"><span>${n}</span><span class="sr-only" style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0)">${n}</span></div><p>Open your Authenticator app, and enter the number shown to sign in.</p>`;
    case "remotengcempty":
      return `<div id="idRemoteNGC_DisplaySign" style="min-height:20px"> </div>${number}`;
    case "twonumbers":
      return `${number}<div>12</div>`;
    case "outside":
      return number;
    case "opacity":
      return `<div style="opacity:0"><div>5</div></div>${number}`;
    case "heading":
      return `<div class="ext-display-sign" role="heading" aria-level="2">${n}</div><p>Open your Authenticator app, and enter the number shown to sign in.</p>`;
  }
}

export class FakeSso {
  moodleUrl = "";
  idpUrl = "";
  /** Number of times a correct password reached the IdP (proves the driver typed it). */
  passwordsAccepted = 0;
  /** Tokens minted by launch.php → the Moodle profile they belong to. */
  readonly tokens = new Map<string, MoodleProfile>();
  private readonly flows = new Map<string, Flow>();
  private readonly moodleSessions = new Map<string, MoodleProfile>();
  private readonly servers: Server[] = [];

  constructor(readonly options: FakeSsoOptions) {}

  /** Ports default to random free ones; the web e2e stack pins them. */
  async start(ports: { moodle?: number; idp?: number } = {}): Promise<this> {
    const moodle = createServer((req, res) => void this.moodle(req, res).catch(() => html(res, "error", 500)));
    const idp = createServer((req, res) => void this.idp(req, res).catch(() => html(res, "error", 500)));
    this.servers.push(moodle, idp);
    [this.moodleUrl, this.idpUrl] = await Promise.all([listen(moodle, ports.moodle), listen(idp, ports.idp)]);
    return this;
  }

  async stop(): Promise<void> {
    for (const flow of this.flows.values()) clearTimeout(flow.timer);
    await Promise.all(
      this.servers.map((s) => new Promise<void>((resolve) => { s.closeAllConnections(); s.close(() => resolve()); })),
    );
  }

  /** Resolve pending number/push requests (optionally only for one email). */
  settle(status: Exclude<MfaStatus, "pending">, email?: string): void {
    for (const flow of this.flows.values()) {
      if (flow.mfaStatus === "pending" && (!email || flow.email === email)) flow.mfaStatus = status;
    }
  }

  approve(email?: string): void {
    this.settle("approved", email);
  }

  private user(flow: Flow | undefined): FakeUser | undefined {
    return flow?.email ? this.options.users[flow.email] : undefined;
  }

  // ---- Moodle -------------------------------------------------------------------------------------------------

  private async moodle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", this.moodleUrl);
    const cookie = /MoodleSession=([\w-]+)/.exec(req.headers.cookie ?? "")?.[1];
    const profile = cookie ? this.moodleSessions.get(cookie) : undefined;
    switch (url.pathname) {
      case "/auth/oidc/": {
        const state = randomBytes(8).toString("hex");
        this.flows.set(state, { mfaStatus: "pending", picked: false });
        return redirect(res, `${this.idpUrl}/authorize?state=${state}`);
      }
      case "/auth/oidc/callback": {
        const flow = this.flows.get(url.searchParams.get("code") ?? "");
        const user = this.user(flow);
        if (!user || this.options.moodleError) return html(res, page("moodle-error"));
        const session = randomBytes(12).toString("hex");
        this.moodleSessions.set(session, user.moodle);
        return redirect(res, "/my/", 303, { "set-cookie": `MoodleSession=${session}; Path=/; HttpOnly` });
      }
      case "/my/":
        return profile ? html(res, page("moodle-dashboard", { fullname: profile.fullname })) : redirect(res, "/login/index.php", 303);
      case "/login/index.php":
        return html(res, page("moodle-login"));
      case "/admin/tool/mobile/launch.php":
        if (!profile) return redirect(res, `${this.moodleUrl}/login/index.php`, 303);
        return this.launch(res, url, profile);
      case "/webservice/rest/server.php":
        return this.webservice(req, res, url);
      default:
        return html(res, "not found", 404);
    }
  }

  private launch(res: ServerResponse, url: URL, profile: MoodleProfile): void {
    const mode = this.options.launch ?? "redirect";
    if (mode === "no_token") return redirect(res, `${this.moodleUrl}/my/`, 303);
    const passport = url.searchParams.get("passport") ?? "";
    const token = randomBytes(16).toString("hex");
    const privateToken = randomBytes(24).toString("hex");
    this.tokens.set(token, profile);
    const site = mode === "bad_siteid" ? "https://evil.example.test" : this.moodleUrl;
    const siteId = createHash("md5").update(site + passport).digest("hex");
    const link = `${url.searchParams.get("urlscheme") ?? "moodlemobile"}://token=${Buffer.from(`${siteId}:::${token}:::${privateToken}`).toString("base64")}`;
    if (mode === "html") return html(res, page("moodle-launch", { link }));
    return redirect(res, link, 303);
  }

  /** Minimal REST web service: enough for identity resolution in end-to-end tests. */
  private async webservice(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const params = new URLSearchParams(req.method === "POST" ? await body(req) : url.search);
    const profile = this.tokens.get(params.get("wstoken") ?? "");
    if (!profile) return json(res, { exception: "moodle_exception", errorcode: "invalidtoken", message: "Invalid token - token not found" });
    const fn = params.get("wsfunction");
    if (fn === "core_webservice_get_site_info") {
      return json(res, {
        sitename: "Synthetic Moodle",
        siteurl: this.moodleUrl,
        userid: profile.id,
        username: profile.username,
        fullname: profile.fullname,
        functions: (this.options.functions ?? DEFAULT_FUNCTIONS).map((name) => ({ name, version: "2024100700" })),
      });
    }
    if (fn === "core_user_get_users_by_field" && params.get("field") === "id" && Number(params.get("values[0]")) === profile.id) {
      return json(res, [{ id: profile.id, username: profile.username, fullname: profile.fullname, email: profile.email }]);
    }
    const course = courseFunction(fn, params);
    if (course !== undefined) return json(res, course);
    return json(res, { exception: "webservice_access_exception", errorcode: "accessexception", message: "Access control exception" });
  }

  // ---- IdP ----------------------------------------------------------------------------------------------------

  private async idp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", this.idpUrl);
    const form = req.method === "POST" ? await body(req) : "";
    const params = req.method === "POST" && url.pathname !== "/GetCredentialType" ? new URLSearchParams(form) : url.searchParams;
    const state = params.get("state") ?? "";
    const flow = this.flows.get(state);
    if (url.pathname === "/GetCredentialType") {
      const username = (JSON.parse(form || "{}") as { username?: string }).username ?? "";
      const known = this.options.users[username.toLowerCase()];
      return json(res, { exists: Boolean(known), ...(known?.mfa === "passwordless" ? { passwordless: true } : {}) });
    }
    if (url.pathname === "/_control/settle" && req.method === "POST") {
      const status = url.searchParams.get("status");
      if (status !== "approved" && status !== "denied" && status !== "timeout") return json(res, { error: "status" }, 400);
      this.settle(status, url.searchParams.get("email") ?? undefined);
      return json(res, { ok: true });
    }
    if (url.pathname === "/mfa-poll.js") {
      res.writeHead(200, { "content-type": "text/javascript" });
      res.end(`(function poll(){fetch("/mfa/status?state=${encodeURIComponent(state)}").then(r=>r.json()).then(s=>{
        if(s.status==="approved")location.href="/kmsi?state=${encodeURIComponent(state)}";
        else if(s.status==="denied")location.href="/mfa/denied?state=${encodeURIComponent(state)}";
        else if(s.status==="timeout")location.href="/mfa/timeout?state=${encodeURIComponent(state)}";
        else setTimeout(poll,200);});})();`);
      return;
    }
    if (!flow) return html(res, page("ms-aadsts"), 400);
    const user = this.user(flow);
    switch (`${req.method} ${url.pathname}`) {
      case "GET /authorize":
        if (url.searchParams.get("picked")) flow.picked = true;
        if (this.options.picker && !flow.picked) return html(res, page("ms-picker", { state }));
        if (this.combined()) return html(res, this.combinedPage(state, "", "none", "none"));
        return html(res, page("ms-login", { state, email: "", view: "email", passwordErrorDisplay: "none" }));
      case "POST /login": {
        const email = (params.get("loginfmt") ?? "").trim().toLowerCase();
        const password = params.get("passwd") ?? "";
        const candidate = this.options.users[email];
        if (this.combined()) {
          if (!candidate) return html(res, this.combinedPage(state, email, "block", "none"));
          if (!password && this.options.loginPage === "combined-locked") {
            return html(res, page("ms-login", { state, email, view: "password", passwordErrorDisplay: "none" }));
          }
          if (candidate.password !== password) return html(res, this.combinedPage(state, email, "none", "block"));
        } else if (!candidate || candidate.password !== password) {
          return html(res, page("ms-login", { state, email, view: "password", passwordErrorDisplay: "block" }));
        }
        flow.email = email;
        this.passwordsAccepted += 1;
        return this.afterPassword(res, state, candidate, flow);
      }
      case "GET /passwordless": {
        // Passwordless Authenticator: Microsoft asks for the approval right after the email (S16).
        const email = (url.searchParams.get("email") ?? "").trim().toLowerCase();
        if (this.options.users[email]?.mfa !== "passwordless") return html(res, page("ms-aadsts"), 400);
        flow.email = email;
        return redirect(res, `/mfa?state=${state}&method=number`);
      }
      case "GET /passkey":
        return html(res, this.passkeyPage(state, flow, user));
      case "GET /bounce": {
        const hold = Math.min(Number(url.searchParams.get("ms")) || 300, 5000);
        return html(res, `<!doctype html><title>One moment</title><p>Please wait</p><script>setTimeout(()=>location.href="/proofs?state=${encodeURIComponent(state)}",${hold})</script>`);
      }
      case "GET /call":
        return html(res, page("ms-call", { state }));
      case "GET /guided":
        return html(res, page("ms-guided", { state }));
      case "GET /guided/skip":
        return redirect(res, `/kmsi?state=${state}`);
      case "POST /guided":
        if (params.get("code") === (user?.totp ?? "123456")) return redirect(res, `/kmsi?state=${state}`, 302);
        return html(res, page("ms-guided", { state }));
      case "GET /mfa":
        return this.mfaPage(res, flow, state, user, url.searchParams.get("method"));
      case "GET /mfa/status":
        return json(res, { status: flow.mfaStatus });
      case "GET /mfa/denied":
        return html(res, page("ms-denied"));
      case "GET /mfa/timeout":
        return html(res, page("ms-timeout"));
      case "GET /proofs": {
        let relist = "";
        if (user?.relistAfterMs !== undefined && !flow.relisted) {
          flow.relisted = true;
          relist = `<script>setTimeout(()=>location.href="/bounce?ms=1200&state=${encodeURIComponent(state)}",${user.relistAfterMs})</script>`;
        }
        return html(res, page("ms-proofs", {}, { options: this.proofOptions(state, user) + relist }));
      }
      case "GET /otc":
        return html(res, page("ms-totp", { state, errorDisplay: "none", description: this.otcText(url.searchParams.get("via")) }));
      case "POST /otc":
        if (user?.totp && params.get("otc") === user.totp) return redirect(res, `/kmsi?state=${state}`, 302);
        return html(res, page("ms-totp", { state, errorDisplay: "block", description: this.otcText(null) }));
      case "GET /kmsi":
        return html(res, page("ms-kmsi", { state }));
      case "POST /kmsi":
        return redirect(res, `${this.moodleUrl}/auth/oidc/callback?code=${state}`, 302);
      default:
        return html(res, "not found", 404);
    }
  }

  private combined(): boolean {
    return this.options.loginPage === "combined" || this.options.loginPage === "combined-locked";
  }

  private combinedPage(state: string, email: string, usernameErrorDisplay: string, passwordErrorDisplay: string): string {
    const passwordAttrs = this.options.loginPage === "combined-locked" ? "disabled" : "";
    return page("ms-login-combined", { state, email, usernameErrorDisplay, passwordErrorDisplay }, { passwordAttrs });
  }

  private afterPassword(res: ServerResponse, state: string, user: FakeUser, flow: Flow): void {
    switch (user.mfa) {
      case "none":
        return redirect(res, `/kmsi?state=${state}`);
      case "number":
      case "push":
        return redirect(res, `/mfa?state=${state}`);
      case "totp":
        return redirect(res, `/otc?state=${state}`);
      case "choice":
      case "fido":
        return redirect(res, `/proofs?state=${state}`);
      case "proofup":
        return html(res, page("ms-proofup"));
      case "blocked":
        return html(res, page("ms-blocked"));
      case "aadsts":
        return html(res, page("ms-aadsts"));
      case "unexpected":
        return html(res, page("unexpected"));
      case "guided":
        return redirect(res, `/guided?state=${state}`);
      case "guided_frame":
        return html(res, page("ms-guided-frame"));
      case "passkey":
        return html(res, this.passkeyPage(state, flow, user));
      case "passwordless":
        return html(res, page("ms-aadsts"), 400);
    }
  }

  private passkeyPage(state: string, flow: Flow, user: FakeUser | undefined): string {
    const s = encodeURIComponent(state);
    const otherWay = {
      proofs: `<a href="/proofs?state=${s}" id="signInAnotherWay">Other ways to sign in</a>`,
      text: `<button type="button" onclick="location.href='/proofs?state=${s}'">Other ways to sign in</button>`,
      loop: `<a href="/passkey?state=${s}" id="signInAnotherWay">Sign in another way</a>`,
      none: "",
      // New UI (live 2026-10-02): the other way has no known id; or there is none and only Back leads on.
      newui: `<a role="button" href="/proofs?state=${s}">Sign in another way</a>`,
      newuibutton: `<button type="button" onclick="location.href='/proofs?state=${s}'">Sign in another way</button>`,
      back: `<button type="button" id="idBtn_Back" onclick="location.href='/proofs?state=${s}'">Back</button>`,
      backtext: `<button type="button" onclick="location.href='/proofs?state=${s}'">Back</button>`,
      backloop: `<button type="button" id="idBtn_Back" onclick="location.href='/passkey?state=${s}'">Back</button>`,
    }[user?.otherWay ?? "none"];
    return page("ms-passkey", { email: flow.email ?? "" }, { otherWay });
  }

  private otcText(via: string | null): string {
    return via === "sms"
      ? `We texted your phone ${PHONE}. Please enter the code to sign in.`
      : "Enter the code displayed in the Microsoft Authenticator app on your mobile device";
  }

  private mfaPage(res: ServerResponse, flow: Flow, state: string, user: FakeUser | undefined, method: string | null): void {
    if (!user) return html(res, page("ms-aadsts"), 400);
    if (this.options.autoApproveMs !== undefined && !flow.timer) {
      flow.timer = setTimeout(() => {
        if (flow.mfaStatus === "pending") flow.mfaStatus = "approved";
      }, this.options.autoApproveMs);
    }
    const asNumber = method === "number" || user.mfa === "number" || (user.mfa === "choice" && method !== "push");
    if (user.approveUi) {
      const variant = user.approveUi;
      const raw = {
        numberBlock: approveBlock(variant, escape(user.number ?? "47")),
        card: variant === "formfooter" ? "form" : "main",
        afterCard: variant === "outside" ? '<div class="aside"><div>8</div></div>' : "",
      };
      return html(res, page("ms-approve", { state }, raw));
    }
    if (asNumber) return html(res, page("ms-number", { state, number: user.number ?? "47" }));
    return html(res, page("ms-push", { state }));
  }

  private proofOptions(state: string, user: FakeUser | undefined): string {
    const s = encodeURIComponent(state);
    const values = user?.proofs ?? (user?.mfa === "fido" ? ["FidoKey"] : ["PhoneAppNotification", "PhoneAppOTP"]);
    const push = user?.mfa === "choice" ? "push" : "number";
    const target: Record<string, string> = {
      PhoneAppNotification: `/mfa?state=${s}&method=${push}`,
      PhoneAppOTP: `/otc?state=${s}`,
      OneWaySMS: `/otc?state=${s}&via=sms`,
      TwoWayVoiceMobile: `/call?state=${s}`,
    };
    const override = user?.proofTarget ? `/${user.proofTarget}?state=${s}` : undefined;
    return values
      .map((value) => {
        const to = target[value] ? (override ?? target[value]) : undefined;
        const onclick = to ? ` onclick="location.href='${to}'"` : "";
        return `<div class="table" data-value="${value}" role="button"${onclick}>${escape(PROOF_LABELS[value] ?? value)}</div>`;
      })
      .join("\n");
  }
}
