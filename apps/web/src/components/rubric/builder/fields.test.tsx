// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { optionSchema, POINTS_LIMIT } from "@/lib/rubrics/model";
import { PointsInput } from "./fields";

afterEach(cleanup);

describe("PointsInput", () => {
  it("clamps to the same bounds the server's sheet schema enforces", () => {
    const onChange = vi.fn();
    render(<PointsInput value={0} onChange={onChange} label="Points" />);
    const input = screen.getByRole("spinbutton", { name: "Points" });
    expect(input).toHaveAttribute("min", String(-POINTS_LIMIT));
    expect(input).toHaveAttribute("max", String(POINTS_LIMIT));
    for (const [typed, sent] of [["5000", POINTS_LIMIT], ["-5000", -POINTS_LIMIT], ["2.5", 2.5]] as const) {
      fireEvent.change(input, { target: { value: typed } });
      expect(onChange).toHaveBeenLastCalledWith(sent);
      expect(optionSchema.safeParse({ id: "o", label: "Yes", points: sent }).success).toBe(true);
    }
  });
});
