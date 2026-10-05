// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type LoginStepState, PasswordLogin } from "./PasswordLogin";

vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a> }));

afterEach(cleanup);

const PASSWORD = "synthetic correct horse";

type StepAction = (prev: LoginStepState, formData: FormData) => Promise<LoginStepState>;

function setup(answers: { signIn?: LoginStepState; code?: LoginStepState[]; restart?: LoginStepState } = {}, initialStep?: LoginStepState["step"]) {
  const codes = [...(answers.code ?? [])];
  const signIn = vi.fn<StepAction>(async () => answers.signIn ?? { step: "code" });
  const submitCode = vi.fn<StepAction>(async () => codes.shift() ?? { step: "code", error: "That code didn't work." });
  const restart = vi.fn<StepAction>(async () => answers.restart ?? { step: "password" });
  render(<PasswordLogin signIn={signIn} submitCode={submitCode} restart={restart} next="/queue" initialStep={initialStep} />);
  return { signIn, submitCode, restart, user: userEvent.setup() };
}

async function enterPassword(user: ReturnType<typeof userEvent.setup>, login = "grader@example.test") {
  await user.type(screen.getByLabelText("Email"), login);
  await user.type(screen.getByLabelText("Password"), PASSWORD);
  await user.click(screen.getByRole("button", { name: "Sign in" }));
}

describe("PasswordLogin", () => {
  it("offers Forgot password and the hint, with the right autocomplete hints", () => {
    setup();
    expect(screen.getByRole("link", { name: "Forgot password?" })).toHaveAttribute("href", "/login/forgot");
    expect(screen.getByText("Never set a password? Use Forgot password to get a link.")).toBeInTheDocument();
    expect(screen.getByLabelText("Email")).toHaveAttribute("autocomplete", "username");
    expect(screen.getByLabelText("Password")).toHaveAttribute("autocomplete", "current-password");
    expect(screen.getByText("Email or Uni-ID address")).toBeInTheDocument();
  });

  it("sends login, password and next, then asks for the code with the cursor in the code field", async () => {
    const { signIn, user } = setup();
    await enterPassword(user);
    const form = signIn.mock.calls[0][1];
    expect([form.get("login"), form.get("password"), form.get("next")]).toEqual(["grader@example.test", PASSWORD, "/queue"]);
    const code = await screen.findByLabelText("6-digit code from your authenticator app");
    expect(code).toHaveAttribute("autocomplete", "one-time-code");
    expect(code).toHaveAttribute("inputmode", "numeric");
    await waitFor(() => expect(code).toHaveFocus());
    expect(screen.queryByLabelText("Password")).toBeNull();
  });

  it("shows a refused password as an alert and keeps the typed email", async () => {
    const { user } = setup({ signIn: { step: "password", error: "Email or password is wrong.", login: "grader@example.test" } });
    await enterPassword(user);
    expect(await screen.findByRole("alert")).toHaveTextContent("Email or password is wrong.");
    expect(screen.getByLabelText("Email")).toHaveValue("grader@example.test");
  });

  it("a wrong code stays on the code step with an error; an expired one goes back to the password", async () => {
    const { submitCode, user } = setup({
      code: [{ step: "code", error: "That code didn't work. Check the newest code in your app." }, { step: "password", error: "Sign-in timed out — start again." }],
    }, "code");
    await user.type(screen.getByLabelText("6-digit code from your authenticator app"), "123456");
    await user.click(screen.getByRole("button", { name: "Verify" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("That code didn't work");
    expect(submitCode.mock.calls[0][1].get("code")).toBe("123456");
    await waitFor(() => expect(screen.getByLabelText("6-digit code from your authenticator app")).toHaveFocus());
    await user.type(screen.getByLabelText("6-digit code from your authenticator app"), "654321");
    await user.click(screen.getByRole("button", { name: "Verify" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Sign-in timed out — start again.");
    expect(screen.getByLabelText("Password")).toBeInTheDocument();
  });

  it("Use a different account goes back to the password step", async () => {
    const { restart, user } = setup({}, "code");
    await user.click(screen.getByRole("button", { name: "Use a different account" }));
    expect(await screen.findByLabelText("Password")).toBeInTheDocument();
    expect(restart).toHaveBeenCalledTimes(1);
  });
});
