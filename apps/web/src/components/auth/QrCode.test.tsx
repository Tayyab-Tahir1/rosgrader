// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { QrCode, qrPath } from "./QrCode";

afterEach(cleanup);

const MATRIX = [
  [true, false, true],
  [false, true, false],
  [false, false, true],
];

describe("QrCode", () => {
  it("draws one square per dark module, offset by the quiet zone", () => {
    expect(qrPath(MATRIX)).toBe("M4 4h1v1h-1zM6 4h1v1h-1zM5 5h1v1h-1zM6 6h1v1h-1z");
    expect(qrPath([[false]])).toBe("");
  });

  it("renders a labelled image with a quiet zone of four modules on each side", () => {
    render(<QrCode matrix={MATRIX} label="QR code for your authenticator app" />);
    const svg = screen.getByRole("img", { name: "QR code for your authenticator app" });
    expect(svg.getAttribute("viewBox")).toBe("0 0 11 11");
    const path = svg.querySelector("path")!;
    expect(path.getAttribute("d")).toBe(qrPath(MATRIX));
    expect(path.getAttribute("fill")).toBe("#000000");
    expect(svg.querySelector("rect")!.getAttribute("fill")).toBe("#ffffff");
  });
});
