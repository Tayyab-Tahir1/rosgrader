// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LogoutButton } from "./LogoutButton";

vi.mock("./actions", () => ({ logout: vi.fn(() => Promise.resolve()) }));
afterEach(cleanup);

describe("LogoutButton", () => {
  it("is disabled in the server HTML (a click before hydration would do nothing) and enabled once hydrated", () => {
    expect(renderToString(<LogoutButton />)).toMatch(/<button[^>]* disabled=""/);
    render(<LogoutButton />);
    expect(screen.getByRole("button", { name: /sign out/i })).toBeEnabled();
  });
});
