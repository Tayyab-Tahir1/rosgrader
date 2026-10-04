// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GraderLinks } from "./GraderLinks";

afterEach(cleanup);

describe("GraderLinks", () => {
  it("lists each link with its target and a Remove button; says how to make one when empty", () => {
    const remove = vi.fn(async () => ({}));
    const { rerender } = render(
      <GraderLinks
        disabled={false}
        remove={remove}
        links={[
          { id: 1, email: "short.alias@example.test", target: "Grader Bravo", targetKind: "user" },
          { id: 2, email: "l.alias@example.test", target: "Laura", targetKind: "pending" },
        ]}
      />,
    );
    expect(screen.getByTestId("grader-links")).toHaveTextContent("short.alias@example.test→ Grader Bravoapp user");
    expect(screen.getByTestId("grader-links")).toHaveTextContent("l.alias@example.test→ Lauranot joined yet");
    expect(screen.getByRole("button", { name: "Remove link l.alias@example.test" })).toBeEnabled();
    rerender(<GraderLinks disabled={false} remove={remove} links={[]} />);
    expect(screen.getByText(/No links yet/)).toBeInTheDocument();
  });
});
