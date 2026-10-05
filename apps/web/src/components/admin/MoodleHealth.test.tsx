// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConnectionHealthList, relativeTime, syncStopped } from "./MoodleHealth";

vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a> }));
afterEach(cleanup);

const NOW = new Date("2026-10-05T12:00:00Z");

describe("MoodleHealth", () => {
  it("words the last good check relative to now", () => {
    expect(relativeTime(new Date(NOW.getTime() - 20_000), NOW)).toBe("just now");
    expect(relativeTime(new Date(NOW.getTime() - 5 * 60_000), NOW)).toBe("5 min ago");
    expect(relativeTime(new Date(NOW.getTime() - 3 * 3_600_000), NOW)).toBe("3 h ago");
    expect(relativeTime(new Date(NOW.getTime() - 4 * 86_400_000), NOW)).toBe("4 days ago");
  });

  it("calls sync stopped only when connections exist and none works", () => {
    expect(syncStopped({ connections: [], serviceOk: false })).toBe(false);
    expect(syncStopped({ connections: [{}], serviceOk: false })).toBe(true);
    expect(syncStopped({ connections: [{}], serviceOk: true })).toBe(false);
  });

  it("lists each admin's connection with when to reconnect", () => {
    render(
      <ConnectionHealthList
        now={NOW}
        connections={[
          { userId: 1, name: "Admin Synthetic", status: "ok", connectedAt: new Date("2026-09-01T10:00:00Z"), lastOkAt: new Date(NOW.getTime() - 2 * 3_600_000), expiresBy: new Date("2026-12-14T10:00:00Z"), estimated: true, reconnectBy: new Date("2026-11-30T10:00:00Z") },
          { userId: 2, name: "Admin Other", status: "expired", connectedAt: new Date("2026-08-01T10:00:00Z"), lastOkAt: null, expiresBy: new Date("2026-11-13T10:00:00Z"), estimated: false, reconnectBy: new Date("2026-10-30T10:00:00Z") },
        ]}
      />,
    );
    const items = screen.getAllByRole("listitem");
    expect(items[0]).toHaveTextContent(/Admin Synthetic.*Connected .* · last checked OK 2 h ago · key valid until .*\(estimated\) · reconnect recommended by/);
    expect(items[1]).toHaveTextContent(/Admin Other.*Expired — connected .* · last checked OK never/);
  });
});
