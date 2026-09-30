// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { MakerCredit } from "./MakerCredit";

describe("MakerCredit", () => {
  it("credits the maker with accessible mail and GitHub links", () => {
    render(<MakerCredit />);
    expect(screen.getByText("Tayyab Tahir")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /email tayyab tahir/i })).toHaveAttribute("href", "mailto:e.tayyab1024@gmail.com");
    const gh = screen.getByRole("link", { name: /github/i });
    expect(gh).toHaveAttribute("href", "https://github.com/Tayyab-Tahir1");
    expect(gh).toHaveAttribute("target", "_blank");
    expect(gh).toHaveAttribute("rel", "noopener noreferrer");
  });
});
