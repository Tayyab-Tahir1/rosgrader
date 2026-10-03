import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { procStartTime } from "./lock";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

describe("procStartTime", () => {
  it("reads field 22 even when the command name holds spaces and parentheses", () => {
    const root = mkdtempSync(path.join(tmpdir(), "rg-proc-"));
    dirs.push(root);
    mkdirSync(path.join(root, "4242"));
    // pid (comm) state ppid pgrp session tty tpgid flags minflt cminflt majflt cmajflt utime stime cutime cstime priority nice threads itrealvalue starttime …
    writeFileSync(path.join(root, "4242", "stat"), "4242 (next (server) x) S 1 4242 4242 0 -1 4194560 100 0 0 0 5 3 0 0 20 0 11 0 987654 1234 56\n");
    expect(procStartTime(4242, root)).toBe("987654");
    expect(procStartTime(4243, root)).toBeNull();
  });
});
