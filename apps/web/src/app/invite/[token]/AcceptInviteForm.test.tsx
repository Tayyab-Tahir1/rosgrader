// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FormAction, NamedFormState } from "@/components/auth/form-state";
import { AcceptInviteForm } from "./AcceptInviteForm";

afterEach(cleanup);

const TOKEN = "t".repeat(43);
const PASSWORD = "synthetic long password";

function setup(answer: NamedFormState = {}) {
  const action = vi.fn<FormAction<NamedFormState>>(async () => answer);
  render(<AcceptInviteForm action={action} token={TOKEN} email="new.person@example.test" suggestedName="Dimitris" />);
  return { action, user: userEvent.setup() };
}

describe("AcceptInviteForm", () => {
  it("shows the bound email read-only and prefills the suggested name", () => {
    setup();
    expect(screen.getByLabelText("Your sign-in email")).toHaveValue("new.person@example.test");
    expect(screen.getByLabelText("Your sign-in email")).toHaveAttribute("readonly");
    expect(screen.getByLabelText("Full name")).toHaveValue("Dimitris");
    expect(screen.getByLabelText("Password")).toHaveAttribute("autocomplete", "new-password");
  });

  it("refuses two different passwords without calling the server", async () => {
    const { action, user } = setup();
    await user.type(screen.getByLabelText("Password"), PASSWORD);
    await user.type(screen.getByLabelText("Confirm password"), `${PASSWORD}!`);
    await user.click(screen.getByRole("button", { name: "Create account and sign in" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("The two passwords don't match");
    expect(screen.getByLabelText("Confirm password")).toHaveAttribute("aria-invalid", "true");
    expect(action).not.toHaveBeenCalled();
  });

  it("sends token, name and both passwords when they match, and shows the server's refusal with the name kept", async () => {
    const { action, user } = setup({ error: "Choose a password that doesn't contain your email name.", fullName: "Dimitris Excel" });
    await user.clear(screen.getByLabelText("Full name"));
    await user.type(screen.getByLabelText("Full name"), "Dimitris Excel");
    await user.type(screen.getByLabelText("Password"), PASSWORD);
    await user.type(screen.getByLabelText("Confirm password"), PASSWORD);
    await user.click(screen.getByRole("button", { name: "Create account and sign in" }));
    await waitFor(() => expect(action).toHaveBeenCalledTimes(1));
    const form = action.mock.calls[0][1];
    expect([form.get("token"), form.get("fullName"), form.get("password"), form.get("confirm")]).toEqual([TOKEN, "Dimitris Excel", PASSWORD, PASSWORD]);
    expect(await screen.findByRole("alert")).toHaveTextContent("doesn't contain your email name");
    expect(screen.getByLabelText("Full name")).toHaveValue("Dimitris Excel");
  });
});
