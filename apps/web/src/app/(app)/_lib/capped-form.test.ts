import { describe, expect, it } from "vitest";
import { chunkedRequest } from "@/test/chunked-request";
import { BodyTooLarge, readCappedForm } from "./capped-form";

describe("readCappedForm", () => {
  it("reads a form within the cap", async () => {
    const body = new FormData();
    body.set("mode", "dry-run");
    const form = await readCappedForm(new Request("http://localhost/x", { method: "POST", body }), 1024);
    expect(form.get("mode")).toBe("dry-run");
  });

  it("stops reading a chunked body past the cap, whatever the headers say", async () => {
    const { request, pulled } = chunkedRequest("http://localhost/x", 20);
    expect(request.headers.get("content-length")).toBeNull();
    await expect(readCappedForm(request, 2 * 1024 * 1024)).rejects.toBeInstanceOf(BodyTooLarge);
    expect(pulled()).toBeLessThan(20);
  });
});
