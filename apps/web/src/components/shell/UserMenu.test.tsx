// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { UserMenu } from "./UserMenu";

afterEach(cleanup);

const user = { name: "Synthetic Admin", email: "admin@example.test", role: "admin" as const };

describe("UserMenu on a narrow screen", () => {
  it("keeps the role badge out of the top bar below sm and shows it inside the menu there instead", async () => {
    render(<UserMenu user={user} profileHref="/profile" aboutHref="/about" signOut={<span>Sign out</span>} />);
    const trigger = screen.getByRole("button", { name: "Account menu for Synthetic Admin, Admin" });
    const inBar = trigger.querySelector("[data-role]")!;
    // display:none below sm, back from sm up (jsdom does no layout: the classes are the contract)
    expect(inBar.className).toMatch(/(^|\s)hidden(\s|$)/);
    expect(inBar.className).toMatch(/(^|\s)sm:inline-flex(\s|$)/);
    expect(inBar.className).not.toMatch(/(^|\s)inline-flex(\s|$)/);
    await userEvent.click(trigger);
    const inMenu = screen.getByRole("menu").querySelector("[data-role='admin']")!;
    expect(inMenu).toHaveTextContent("Admin");
    expect(inMenu.className).toMatch(/(^|\s)sm:hidden(\s|$)/);
  });

  it("names the role in the button's accessible name, so screen readers hear it at every width", () => {
    render(<UserMenu user={{ ...user, name: "Synthetic Grader", role: "grader" }} profileHref="/profile" aboutHref="/about" signOut={<span>Sign out</span>} />);
    expect(screen.getByRole("button", { name: "Account menu for Synthetic Grader, Grader" })).toBeInTheDocument();
  });
});
