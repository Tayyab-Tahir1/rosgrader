// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CheckMeter } from "./CheckMeter";
import { STATUSES, StatusChip } from "./StatusChip";

describe("StatusChip", () => {
  it("renders a text label for every semantic status (never colour alone)", () => {
    for (const status of STATUSES) {
      const { container, unmount } = render(<StatusChip status={status} />);
      expect(container.textContent?.trim().length).toBeGreaterThan(0);
      expect(container.querySelector("svg")).not.toBeNull();
      unmount();
    }
  });

  it("keeps an accessible name when icon-only", () => {
    render(<StatusChip status="late" iconOnly />);
    expect(screen.getByText("Late")).toHaveClass("sr-only");
  });
});

describe("CheckMeter", () => {
  it("renders one segment per rubric row and an accessible summary", () => {
    const { container } = render(<CheckMeter counts={{ pass: 9, fail: 2, needsHuman: 3 }} />);
    expect(screen.getByRole("img")).toHaveAccessibleName("11/14 checked automatically, 2 failing, 3 need you");
    expect(container.querySelectorAll("[aria-hidden] > span.flex-1")).toHaveLength(14);
  });
});
