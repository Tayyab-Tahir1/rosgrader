// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PaneResizer } from "./PaneResizer";
import { PANE_LIMITS } from "./panes";

afterEach(cleanup);

// jsdom has no PointerEvent: a MouseEvent with a pointer id carries clientX and button like the real one
if (!("PointerEvent" in window)) {
  class PointerEventStandIn extends MouseEvent {
    readonly pointerId: number;
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerId = init.pointerId ?? 0;
    }
  }
  Object.assign(window, { PointerEvent: PointerEventStandIn });
}

const setup = (edge: "start" | "end", width: number | null = 240) => {
  const onResize = vi.fn();
  const onCommit = vi.fn();
  const onReset = vi.fn();
  render(<PaneResizer pane={edge === "start" ? "files" : "sheet"} edge={edge} label="Resize" width={width} measure={() => 300} onResize={onResize} onCommit={onCommit} onReset={onReset} />);
  return { el: screen.getByRole("separator", { name: "Resize" }), onResize, onCommit, onReset };
};

describe("PaneResizer (S36)", () => {
  it("is a focusable vertical separator with its width", () => {
    const { el } = setup("start");
    expect(el).toHaveAttribute("aria-orientation", "vertical");
    expect(el).toHaveAttribute("aria-valuenow", "240");
    expect(el).toHaveAttribute("tabindex", "0");
  });

  it("arrow keys widen the file list to the right and the sheet to the left, as finished changes", () => {
    const files = setup("start");
    fireEvent.keyDown(files.el, { key: "ArrowRight" });
    expect(files.onResize).toHaveBeenLastCalledWith(256, true);
    fireEvent.keyDown(files.el, { key: "ArrowLeft", shiftKey: true });
    expect(files.onResize).toHaveBeenLastCalledWith(176, true);
    cleanup();
    const sheet = setup("end", null);
    fireEvent.keyDown(sheet.el, { key: "ArrowLeft" });
    expect(sheet.onResize).toHaveBeenLastCalledWith(316, true);
    fireEvent.keyDown(sheet.el, { key: "End" });
    expect(sheet.onResize).toHaveBeenLastCalledWith(PANE_LIMITS.sheet.max, true);
  });

  it("a drag follows the pointer from the measured width and saves once at the end", () => {
    const { el, onResize, onCommit } = setup("end");
    el.setPointerCapture = vi.fn();
    fireEvent.pointerDown(el, { button: 0, clientX: 500, pointerId: 1 });
    expect(document.documentElement.dataset.resizing).toBe("true");
    fireEvent.pointerMove(el, { clientX: 440, pointerId: 1 });
    expect(onResize).toHaveBeenLastCalledWith(360, false);
    expect(onCommit).not.toHaveBeenCalled();
    fireEvent.pointerUp(el, { clientX: 440, pointerId: 1 });
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(document.documentElement.dataset.resizing).toBeUndefined();
  });

  it("a double-click resets", () => {
    const { el, onReset } = setup("start");
    fireEvent.doubleClick(el);
    expect(onReset).toHaveBeenCalled();
  });
});
