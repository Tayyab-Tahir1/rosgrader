import "@testing-library/jest-dom/vitest";

// Safe mode is forced unless the environment says "0"; unit tests exercise the app's own behaviour, so they run
// with the mode left to the database setting (`memoryDb()` switches that to live; safety tests opt back in).
process.env.ROSGRADER_SAFE_MODE = "0";
