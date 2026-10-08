// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { ImageLightbox, type LightboxImage } from "./ImageLightbox";

afterEach(cleanup);

const IMAGES: LightboxImage[] = ["a.png", "b.png", "c.png"].map((p) => ({ path: p, preview: `/f?path=${p}&w=1600`, full: `/f?path=${p}` }));

function Harness({ start = 0 }: { start?: number }) {
  const [i, setI] = useState<number | null>(start);
  return (
    <>
      <ImageLightbox images={IMAGES} index={i} onIndex={setI} onClose={() => setI(null)} />
      <output data-testid="index">{i === null ? "closed" : i}</output>
    </>
  );
}

describe("ImageLightbox (S36)", () => {
  it("opens on the clicked screenshot with its preview, and steps through the others", () => {
    render(<Harness start={1} />);
    expect(screen.getByTestId("lightbox-image")).toHaveAttribute("src", "/f?path=b.png&w=1600");
    expect(screen.getByTestId("lightbox-position")).toHaveTextContent("2 / 3");
    fireEvent.click(screen.getByRole("button", { name: "Next screenshot" }));
    expect(screen.getByTestId("lightbox-position")).toHaveTextContent("3 / 3");
    expect(screen.getByRole("button", { name: "Next screenshot" })).toBeDisabled();
    fireEvent.keyDown(screen.getByTestId("lightbox-stage"), { key: "ArrowLeft" });
    expect(screen.getByTestId("index")).toHaveTextContent("1");
  });

  it("keeps the focus on the screenshot, so ← / → step again and again", () => {
    render(<Harness />);
    expect(document.activeElement).toBe(screen.getByTestId("lightbox-stage"));
    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
    expect(screen.getByTestId("lightbox-position")).toHaveTextContent("2 / 3");
    expect(document.activeElement).toBe(screen.getByTestId("lightbox-stage"));
    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
    expect(screen.getByTestId("lightbox-position")).toHaveTextContent("3 / 3");
  });

  it("zooms with the buttons and keys, and the percentage button fits it again", () => {
    render(<Harness />);
    const zoom = screen.getByTestId("lightbox-zoom");
    expect(zoom).toHaveTextContent("100%");
    expect(screen.getByRole("button", { name: "Zoom out" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    expect(zoom).toHaveTextContent("140%");
    fireEvent.keyDown(screen.getByTestId("lightbox-stage"), { key: "+" });
    expect(zoom).toHaveTextContent("196%");
    expect(Number(/scale\(([\d.]+)\)/.exec(screen.getByTestId("lightbox-image").style.transform)?.[1])).toBeCloseTo(1.96);
    fireEvent.click(zoom);
    expect(zoom).toHaveTextContent("100%");
    fireEvent.wheel(screen.getByTestId("lightbox-stage"), { deltaY: -400, clientX: 0, clientY: 0 });
    expect(Number(zoom.textContent!.replace("%", ""))).toBeGreaterThan(100);
  });

  it("links the original and closes with Escape", () => {
    render(<Harness />);
    expect(screen.getByRole("link", { name: /Original/ })).toHaveAttribute("href", "/f?path=a.png");
    fireEvent.keyDown(screen.getByTestId("lightbox-stage"), { key: "Escape" });
    expect(screen.getByTestId("index")).toHaveTextContent("closed");
    expect(screen.queryByTestId("image-lightbox")).toBeNull();
  });
});
