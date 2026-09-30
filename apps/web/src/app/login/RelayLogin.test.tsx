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
  await user.click(screen.getByRole("button", { name: /Sign in with Uni-ID/ }));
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
    const calls = mockServer([{ state: "totp_required", retry: false }]);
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

  it("offers the manual fallback link when enabled", () => {
    mockServer([]);
    render(<RelayLogin manualHref="/login/manual" />);
    expect(screen.getByRole("link", { name: /Moodle token link/ })).toHaveAttribute("href", "/login/manual");
  });
});

describe("before hydration (fix round 1, item 1)", () => {
  it("server HTML posts the form to /login/nojs (never a GET) and keeps the submit button disabled", async () => {
    const { renderToString } = await import("react-dom/server");
    const html = renderToString(<RelayLogin />);
    const form = new DOMParser().parseFromString(html, "text/html").querySelector('form[aria-label="Sign in with Uni-ID"]')!;
    expect(form.getAttribute("method")).toBe("post");
    expect(form.getAttribute("action")).toBe("/login/nojs");
    expect(form.querySelector('button[type="submit"]')!.hasAttribute("disabled")).toBe(true);
  });
});
