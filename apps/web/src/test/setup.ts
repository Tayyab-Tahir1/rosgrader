import { vi } from "vitest";
import "@testing-library/jest-dom/vitest";

// Safe mode is forced unless the environment says "0"; unit tests exercise the app's own behaviour, so they run
// with the mode left to the database setting (`memoryDb()` switches that to live; safety tests opt back in).
process.env.ROSGRADER_SAFE_MODE = "0";

// Clock-shift guard (`npm run test:clock`): with TEST_NOW set, `new Date()` / `Date.now()` report that instant (timers
// keep running in real time), so suites that quietly depend on the time of day fail on a date they were not written on.
if (process.env.TEST_NOW) {
  const at = new Date(process.env.TEST_NOW);
  if (Number.isNaN(at.getTime())) throw new Error(`TEST_NOW is not a date: ${process.env.TEST_NOW}`);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(at);
}
