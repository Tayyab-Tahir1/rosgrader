import { describe, expect, it } from "vitest";
import { SheetsApiError, SheetsClient } from "@/lib/google/sheets";
import { failureKind, sheetsPort } from "./sheet-append";

describe("sheets port", () => {
  it("reads the whole responses tab back as strings (for reconciling an ambiguous send)", async () => {
    const urls: string[] = [];
    const client = new SheetsClient({ getAccessToken: async () => "t" }, async (url) => {
      urls.push(url);
      return new Response(JSON.stringify({ values: [["Timestamp", "Code"], ["1/10/2026 9:05:07", 900001]] }), { status: 200 });
    });
    const rows = await sheetsPort(client).rows("1SyntheticResponsesSheet0123456789");
    expect(rows).toEqual([
      ["Timestamp", "Code"],
      ["1/10/2026 9:05:07", "900001"],
    ]);
    expect(decodeURIComponent(urls[0])).toContain("'Form responses 1'!A:ZZZ");
  });

  it("only a 4xx (not 408) is a definite refusal; everything else may have landed", () => {
    expect(failureKind(new SheetsApiError(403, "forbidden"))).toBe("failed");
    expect(failureKind(new SheetsApiError(400, "bad"))).toBe("failed");
    expect(failureKind(new SheetsApiError(408, "timeout"))).toBe("unknown");
    expect(failureKind(new SheetsApiError(503, "unavailable"))).toBe("unknown");
    expect(failureKind(new SheetsApiError(502, "Unexpected Sheets payload"))).toBe("unknown");
    expect(failureKind(new DOMException("timeout", "TimeoutError"))).toBe("unknown");
    expect(failureKind(new TypeError("fetch failed"))).toBe("unknown");
  });
});
