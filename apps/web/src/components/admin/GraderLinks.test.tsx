// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GraderLinks } from "./GraderLinks";

afterEach(cleanup);

type State = { ok?: string; error?: string };
const act = (result: State) => vi.fn<(p: State, fd: FormData) => Promise<State>>(async () => result);

describe("GraderLinks", () => {
  it("lists each link with its target and a Remove button; says how to make one when empty", () => {
    const remove = act({});
    const { rerender } = render(
      <GraderLinks
        disabled={false}
        remove={remove}
        resolve={act({})}
        suggestions={[]}
        links={[
          { id: 1, email: "short.alias@example.test", target: "Grader Bravo", targetKind: "user" },
          { id: 2, email: "l.alias@example.test", target: "Laura", targetKind: "pending" },
        ]}
      />,
    );
    expect(screen.getByTestId("grader-links")).toHaveTextContent("short.alias@example.test→ Grader Bravoapp user");
    expect(screen.getByTestId("grader-links")).toHaveTextContent("l.alias@example.test→ Lauranot joined yet");
    expect(screen.getByRole("button", { name: "Remove link l.alias@example.test" })).toBeEnabled();
    rerender(<GraderLinks disabled={false} remove={remove} resolve={act({})} suggestions={[]} links={[]} />);
    expect(screen.getByText(/No links yet/)).toBeInTheDocument();
  });

  it("still says the link was removed when it was the last one", async () => {
    const remove = act({ ok: "Link removed." });
    const one = [{ id: 1, email: "a.lias@example.test", target: "Grader Bravo", targetKind: "user" as const }];
    const { rerender } = render(<GraderLinks disabled={false} remove={remove} resolve={act({})} suggestions={[]} links={one} />);
    fireEvent.click(screen.getByRole("button", { name: "Remove link a.lias@example.test" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Link removed.");
    rerender(<GraderLinks disabled={false} remove={remove} resolve={act({})} suggestions={[]} links={[]} />);
    expect(screen.getByRole("status")).toHaveTextContent("Link removed.");
    expect(screen.getByText(/No links yet/)).toBeInTheDocument();
  });

  it("offers each sign-in suggestion with Link and Dismiss, sending the decision", async () => {
    const resolve = act({ ok: "Linked." });
    render(<GraderLinks disabled={false} remove={act({})} resolve={resolve} links={[]} suggestions={[{ id: 7, email: "c.alias@example.test", user: "Grader Charlie", username: "chalie", rows: 2 }]} />);
    expect(screen.getByRole("list", { name: "Suggested links" })).toHaveTextContent("Grader Charlie (Moodle username chalie) signed in with a self-set Moodle email matching 2 imported rows (c.alias@example.test) — link?");
    expect(screen.getByRole("button", { name: "Dismiss c.alias@example.test" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Link c.alias@example.test to Grader Charlie" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Linked.");
    const fd = resolve.mock.calls[0][1];
    expect([fd.get("suggestionId"), fd.get("decision")]).toEqual(["7", "link"]);
  });
});
