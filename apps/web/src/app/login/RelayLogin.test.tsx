// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RelayClientView } from "@/lib/auth/uniid/view";
import { RelayLogin } from "./RelayLogin";

vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a> }));

const PASSWORD = "Synthetic-UI-secret!";

interface Call {
  url: string;
  method: string;
  body?: string;
}

function mockServer(views: RelayClientView[], start: { status: number; body: RelayClientView } = { status: 201, body: { state: "working" } }) {
  const calls: Call[] = [];
  let i = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method ?? "GET", body: init?.body as string | undefined });
      if (init?.method === "POST" && url === "/login/relay") return Response.json(start.body, { status: start.status });
      if (init?.method === "POST") return Response.json({ result: "accepted" }, { status: 202 });
      if (init?.method === "DELETE") return new Response(null, { status: 204 });
      if (calls.filter((c) => c.method === "GET").length === 1) return Response.json({ state: "idle" });
      return Response.json(views[Math.min(i++, views.length - 1)]);
    }),
  );
  return calls;
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  Object.defineProperty(window, "location", { value: { assign: vi.fn() }, writable: true });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function signIn(email = "grader@example.test") {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  await user.type(screen.getByLabelText("Uni-ID email"), email);
  await user.type(screen.getByLabelText("Password"), PASSWORD);
  await user.click(screen.getByRole("button", { name: "Sign in" }));
}

describe("RelayLogin", () => {
  it("sends credentials once with the invite, clears the password field, shows the number and follows the redirect", async () => {
    const calls = mockServer([{ state: "mfa_number", number: "62", expiresAt: new Date(Date.now() + 150_000).toISOString() }, { state: "done", redirect: "/queue" }]);
    render(<RelayLogin invite={"i".repeat(43)} next="/queue" />);
    await signIn();
    const post = calls.find((c) => c.method === "POST")!;
    expect(JSON.parse(post.body!)).toEqual({ email: "grader@example.test", password: PASSWORD, invite: "i".repeat(43), next: "/queue" });
    await act(() => vi.advanceTimersByTimeAsync(1100));
    expect(await screen.findByTestId("mfa-number")).toHaveTextContent("62");
    expect(screen.getByTestId("time-left").textContent).toMatch(/^2:[0-5]\d$/);
    expect(document.body.innerHTML).not.toContain(PASSWORD);
    await act(() => vi.advanceTimersByTimeAsync(1100));
    await waitFor(() => expect(window.location.assign).toHaveBeenCalledWith("/queue"));
  });

  it("shows the error copy and returns to the form without echoing the password", async () => {
    mockServer([{ state: "failed", code: "bad_credentials", message: "That Uni-ID email or password wasn't accepted. Check them and try again." }]);
    render(<RelayLogin />);
    await signIn();
    await act(() => vi.advanceTimersByTimeAsync(1100));
    expect(await screen.findByRole("alert")).toHaveTextContent("wasn't accepted");
    expect(screen.getByLabelText("Uni-ID email")).toHaveValue("grader@example.test");
    expect(screen.getByLabelText("Password")).toHaveValue("");
    expect(document.body.innerHTML).not.toContain(PASSWORD);
  });

  it("shows rate-limit copy from the start call", async () => {
    mockServer([], { status: 429, body: { state: "failed", code: "rate_limited", message: "Too many sign-in attempts. Wait a few minutes before trying again (about 10 min).", retryAfterSec: 600 } });
    render(<RelayLogin />);
    await signIn();
    expect(await screen.findByRole("alert")).toHaveTextContent("about 10 min");
  });

  it("submits a TOTP code, and cancel returns to the form", async () => {
    const calls = mockServer([{ state: "totp_required", retry: false, via: "app" }]);
    render(<RelayLogin />);
    await signIn();
    await act(() => vi.advanceTimersByTimeAsync(1100));
    const code = await screen.findByLabelText("Verification code");
    fireEvent.change(code, { target: { value: "123456" } });
    fireEvent.submit(code.closest("form")!);
    await waitFor(() => expect(calls.some((c) => c.url === "/login/relay/totp" && c.body === JSON.stringify({ code: "123456" }))).toBe(true));
    await act(() => vi.advanceTimersByTimeAsync(1100));
    fireEvent.click(await screen.findByRole("button", { name: "Cancel sign-in" }));
    await waitFor(() => expect(calls.some((c) => c.method === "DELETE")).toBe(true));
    expect(await screen.findByLabelText("Password")).toBeInTheDocument();
  });

  describe("guided step (a Microsoft page the relay does not know)", () => {
    const SHOT = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==";
    const step = (screenshot: string | null) => ({
      id: 3,
      title: "Verify •••",
      headings: ["Confirm it's you", "We sent a code to •••"],
      actions: [],
      controls: [
        { handle: 0, label: "Text •••", kind: "button" as const },
        { handle: 1, label: "Use a different method", kind: "link" as const },
        { handle: 2, label: "Code", kind: "tel" as const },
      ],
      screenshot,
    });
    const guidedViews = (): RelayClientView[] => [
      { state: "guided_step", step: step(SHOT), expiresAt: new Date(Date.now() + 150_000).toISOString() },
      { state: "guided_step", step: step(null) },
      { state: "done", redirect: "/queue" },
    ];

    async function reachGuided(calls: Call[]) {
      render(<RelayLogin />);
      await signIn();
      await act(() => vi.advanceTimersByTimeAsync(1100));
      await screen.findByTestId("guided-screenshot");
      return calls;
    }

    it("shows the screenshot with alt text from the headings, and the controls — no password field", async () => {
      const calls = mockServer(guidedViews());
      await reachGuided(calls);
      const image = screen.getByTestId("guided-screenshot");
      expect(image).toHaveAttribute("src", `data:image/png;base64,${SHOT}`);
      expect(image).toHaveAttribute("alt", expect.stringContaining("Confirm it's you"));
      expect(screen.getByRole("button", { name: "Text •••" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Use a different method" })).toBeInTheDocument();
      expect(screen.getByLabelText("Code")).toBeInTheDocument();
      expect(document.querySelector('input[type="password"]')).toBeNull();
    });

    it("posts a click by step and control number only, and fields send their text", async () => {
      const calls = mockServer(guidedViews());
      await reachGuided(calls);
      fireEvent.click(screen.getByRole("button", { name: "Use a different method" }));
      await waitFor(() => expect(calls.some((c) => c.url === "/login/relay/guided" && c.body === JSON.stringify({ step: 3, handle: 1 }))).toBe(true));
      const code = screen.getByLabelText("Code");
      fireEvent.change(code, { target: { value: "123456" } });
      fireEvent.submit(code.closest("form")!);
      await waitFor(() => expect(calls.some((c) => c.url === "/login/relay/guided" && c.body === JSON.stringify({ step: 3, handle: 2, value: "123456" }))).toBe(true));
    });

    it("asks only for steps it has not seen, keeps the screenshot meanwhile, and follows the redirect when done", async () => {
      const calls = mockServer(guidedViews());
      await reachGuided(calls);
      await act(() => vi.advanceTimersByTimeAsync(1100));
      expect(calls.filter((c) => c.method === "GET").some((c) => c.url === "/login/relay?step=3")).toBe(true);
      expect(screen.getByTestId("guided-screenshot")).toHaveAttribute("src", `data:image/png;base64,${SHOT}`);
      await act(() => vi.advanceTimersByTimeAsync(1100));
      await waitFor(() => expect(window.location.assign).toHaveBeenCalledWith("/queue"));
    });

    it("treats a 429 from a too-fast poll as 'ask again', keeping what is shown", async () => {
      const calls = mockServer(guidedViews());
      await reachGuided(calls);
      vi.mocked(fetch).mockImplementationOnce(async () => Response.json({ error: "slow_down" }, { status: 429 }));
      await act(() => vi.advanceTimersByTimeAsync(1100));
      expect(screen.getByTestId("guided-screenshot")).toBeInTheDocument();
      expect(screen.queryByLabelText("Password")).toBeNull();
    });

    it("says so when the page changed under the user or the actions come too fast", async () => {
      const calls = mockServer(guidedViews());
      await reachGuided(calls);
      vi.mocked(fetch).mockImplementationOnce(async () => Response.json({ result: "stale" }, { status: 409 }));
      fireEvent.click(screen.getByRole("button", { name: "Text •••" }));
      expect(await screen.findByRole("alert")).toHaveTextContent(/page changed/i);
      vi.mocked(fetch).mockImplementationOnce(async () => Response.json({ result: "rate_limited" }, { status: 429 }));
      fireEvent.click(screen.getByRole("button", { name: "Text •••" }));
      await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/one step a second/i));
    });
  });

  describe("hand-off to Microsoft (S14)", () => {
    it("shows the hand-off copy, then POSTs to /login/microsoft with login_hint, invite and next after the 2 s countdown", async () => {
      const submit = vi.spyOn(HTMLFormElement.prototype, "requestSubmit").mockImplementation(() => undefined);
      mockServer([{ state: "handoff", loginHint: "relay.passkey@example.test", invite: "i".repeat(43), next: "/queue/4" }]);
      render(<RelayLogin invite={"i".repeat(43)} next="/queue/4" microsoft />);
      await signIn("relay.passkey@example.test");
      await act(() => vi.advanceTimersByTimeAsync(1100));
      expect(await screen.findByText("Microsoft needs you to finish one more step yourself. Taking you to Microsoft…")).toBeInTheDocument();
      expect(screen.getByTestId("handoff-countdown")).toHaveTextContent("2");
      const form = screen.getByRole("button", { name: /Continue/ }).closest("form")!;
      expect(form.getAttribute("method")).toBe("post");
      expect(form.getAttribute("action")).toBe("/login/microsoft");
      expect(Object.fromEntries(new FormData(form))).toEqual({ login_hint: "relay.passkey@example.test", invite: "i".repeat(43), next: "/queue/4" });
      expect(document.body.innerHTML).not.toContain(PASSWORD);
      expect(submit).not.toHaveBeenCalled();
      await act(() => vi.advanceTimersByTimeAsync(1000));
      expect(screen.getByTestId("handoff-countdown")).toHaveTextContent("1");
      await act(() => vi.advanceTimersByTimeAsync(1000));
      await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
      expect(submit.mock.contexts[0]).toBe(form);
    });

    it("submits at most once: Continue stops the countdown, and a second click is ignored", async () => {
      const submit = vi.spyOn(HTMLFormElement.prototype, "requestSubmit").mockImplementation(() => undefined);
      mockServer([{ state: "handoff", loginHint: "a@example.test" }]);
      render(<RelayLogin microsoft />);
      await signIn("a@example.test");
      await act(() => vi.advanceTimersByTimeAsync(1100));
      const form = (await screen.findByRole("button", { name: /Continue/ })).closest("form")!;
      // fireEvent answers false when the submission was cancelled (preventDefault).
      expect(fireEvent.submit(form)).toBe(true);
      expect(fireEvent.submit(form)).toBe(false);
      await act(() => vi.advanceTimersByTimeAsync(3000));
      expect(submit).not.toHaveBeenCalled();
      expect(screen.queryByTestId("handoff-countdown")).toBeNull();
    });

    it("Continue works again only after a back/forward-cache restore (never by a timer), and the countdown never restarts", async () => {
      const submit = vi.spyOn(HTMLFormElement.prototype, "requestSubmit").mockImplementation(() => undefined);
      mockServer([{ state: "handoff", loginHint: "a@example.test" }]);
      render(<RelayLogin microsoft />);
      await signIn("a@example.test");
      await act(() => vi.advanceTimersByTimeAsync(1100));
      const form = (await screen.findByRole("button", { name: /Continue/ })).closest("form")!;
      expect(fireEvent.submit(form)).toBe(true);
      await act(() => vi.advanceTimersByTimeAsync(60_000));
      expect(fireEvent.submit(form)).toBe(false);
      await act(async () => {
        window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: false }));
      });
      expect(fireEvent.submit(form)).toBe(false);
      await act(async () => {
        window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
      });
      expect(fireEvent.submit(form)).toBe(true);
      expect(fireEvent.submit(form)).toBe(false);
      await act(() => vi.advanceTimersByTimeAsync(5_000));
      expect(submit).not.toHaveBeenCalled();
      expect(screen.queryByTestId("handoff-countdown")).toBeNull();
    });

    it("stops polling the relay once handed off", async () => {
      vi.spyOn(HTMLFormElement.prototype, "requestSubmit").mockImplementation(() => undefined);
      const calls = mockServer([{ state: "handoff", loginHint: "a@example.test" }]);
      render(<RelayLogin microsoft />);
      await signIn("a@example.test");
      await act(() => vi.advanceTimersByTimeAsync(1100));
      await screen.findByTestId("handoff");
      const polls = calls.filter((c) => c.method === "GET").length;
      await act(() => vi.advanceTimersByTimeAsync(3000));
      expect(calls.filter((c) => c.method === "GET").length).toBe(polls);
    });
  });

  it("offers 'Sign in with Microsoft instead' (a POST carrying the invite and next) when it is configured", () => {
    mockServer([]);
    const { rerender } = render(<RelayLogin invite={"i".repeat(43)} next="/queue" microsoft />);
    const form = screen.getByRole("button", { name: /Sign in with Microsoft instead/ }).closest("form")!;
    expect(form.getAttribute("action")).toBe("/login/microsoft");
    expect(Object.fromEntries(new FormData(form))).toEqual({ invite: "i".repeat(43), next: "/queue" });
    rerender(<RelayLogin />);
    expect(screen.queryByRole("button", { name: /Sign in with Microsoft/ })).toBeNull();
  });

  it("connect mode (Admin → Moodle connection) sends purpose=connect and no invite or next", async () => {
    const calls = mockServer([{ state: "done", redirect: "/admin/moodle?connected=relay" }]);
    render(<RelayLogin mode="connect" microsoft invite={"i".repeat(43)} next="/queue" />);
    expect(screen.queryByRole("button", { name: /Sign in with Microsoft/ })).toBeNull();
    await signIn("admin@example.test");
    const post = calls.find((c) => c.method === "POST")!;
    expect(JSON.parse(post.body!)).toEqual({ email: "admin@example.test", password: PASSWORD, purpose: "connect" });
    await act(() => vi.advanceTimersByTimeAsync(1100));
    await waitFor(() => expect(window.location.assign).toHaveBeenCalledWith("/admin/moodle?connected=relay"));
  });

  it("offers the manual fallback link when enabled", () => {
    mockServer([]);
    render(<RelayLogin manualHref="/login/manual" />);
    expect(screen.getByRole("link", { name: /Moodle token link/ })).toHaveAttribute("href", "/login/manual");
  });
});

describe("choose a sign-in method (S16)", () => {
  const options = [
    { id: "PhoneAppNotification", type: "push" as const, label: "Approve a request on my Microsoft Authenticator app" },
    { id: "OneWaySMS", type: "sms" as const, label: "Text •••" },
    { id: "TwoWayVoiceMobile", type: "call" as const, label: "Call •••" },
  ];

  it("lists Microsoft's labels as buttons, sends only the id of the one picked (keyboard works), then shows the next step", async () => {
    const calls = mockServer([{ state: "choose_method", options }, { state: "mfa_number", number: "62", remembered: true }]);
    render(<RelayLogin />);
    await signIn();
    await act(() => vi.advanceTimersByTimeAsync(1100));
    expect(await screen.findByRole("heading", { name: "Choose how to verify" })).toBeInTheDocument();
    const list = screen.getByRole("list", { name: "Verification methods" });
    expect(Array.from(list.querySelectorAll("button")).map((b) => b.textContent)).toEqual(options.map((o) => o.label));
    const push = screen.getByRole("button", { name: options[0].label });
    push.focus();
    expect(push).toHaveFocus();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.keyboard("{Enter}");
    await waitFor(() => expect(calls.some((c) => c.url === "/login/relay/choose" && c.body === JSON.stringify({ id: "PhoneAppNotification" }))).toBe(true));
    await act(() => vi.advanceTimersByTimeAsync(1100));
    expect(await screen.findByTestId("mfa-number")).toHaveTextContent("62");
  });

  it("says when the picked option is gone", async () => {
    mockServer([{ state: "choose_method", options }]);
    render(<RelayLogin />);
    await signIn();
    await act(() => vi.advanceTimersByTimeAsync(1100));
    vi.mocked(fetch).mockImplementationOnce(async () => Response.json({ result: "invalid" }, { status: 400 }));
    fireEvent.click(await screen.findByRole("button", { name: "Text •••" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("no longer offered");
  });

  it("the code view names where the code comes from", async () => {
    mockServer([{ state: "totp_required", retry: false, via: "sms" }]);
    render(<RelayLogin />);
    await signIn();
    await act(() => vi.advanceTimersByTimeAsync(1100));
    expect(await screen.findByText("Enter the code we texted to you.")).toBeInTheDocument();
    cleanup();
    mockServer([{ state: "totp_required", retry: false, via: "app" }]);
    render(<RelayLogin />);
    await signIn();
    await act(() => vi.advanceTimersByTimeAsync(1100));
    expect(await screen.findByText("Enter the code from your authenticator app.")).toBeInTheDocument();
  });

  it("call wait: asks to answer the call and press #", async () => {
    mockServer([{ state: "call_wait" }]);
    render(<RelayLogin />);
    await signIn();
    await act(() => vi.advanceTimersByTimeAsync(1100));
    expect(await screen.findByRole("heading", { name: "Answer the call" })).toBeInTheDocument();
    expect(screen.getByText(/press # to approve/)).toBeInTheDocument();
  });

  it("'Use a different method next time' forgets the remembered method and hides itself", async () => {
    const calls = mockServer([{ state: "push_wait", remembered: true }]);
    render(<RelayLogin />);
    await signIn();
    await act(() => vi.advanceTimersByTimeAsync(1100));
    fireEvent.click(await screen.findByRole("button", { name: "Use a different method next time" }));
    await waitFor(() => expect(calls.some((c) => c.url === "/login/relay/method" && c.method === "DELETE")).toBe(true));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Use a different method next time" })).toBeNull());
  });

  it("nothing relayable left, no hand-off: the self-help message links to Security info (no manual sign-in)", async () => {
    mockServer([{ state: "failed", code: "needs_browser", message: "x" }]);
    render(<RelayLogin />);
    await signIn();
    await act(() => vi.advanceTimersByTimeAsync(1100));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Your account only offers a passkey here, which can't be used through ROSGrader.");
    expect(alert).toHaveTextContent("add or keep Microsoft Authenticator (notification), then try again.");
    expect(alert).not.toHaveTextContent(/manual/i);
    const link = screen.getByRole("link", { name: /mysignins\.microsoft\.com\/security-info/ });
    expect(link).toHaveAttribute("href", "https://mysignins.microsoft.com/security-info");
    expect(link).toHaveAttribute("rel", "noreferrer noopener");
  });
});

describe("before hydration (fix round 1, item 1)", () => {
  it("server HTML posts the form to /login/nojs (never a GET) and keeps the submit button disabled", async () => {
    const { renderToString } = await import("react-dom/server");
    const html = renderToString(<RelayLogin />);
    const form = new DOMParser().parseFromString(html, "text/html").querySelector('form[aria-label="Sign in with your TalTech account"]')!;
    expect(form.getAttribute("method")).toBe("post");
    expect(form.getAttribute("action")).toBe("/login/nojs");
    expect(form.querySelector('button[type="submit"]')!.hasAttribute("disabled")).toBe(true);
  });
});
