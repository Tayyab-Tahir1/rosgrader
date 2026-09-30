import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
    testTimeout: 30_000,
    hookTimeout: 30_000,
    // One headless browser at a time keeps the synthetic-page tests deterministic on small CI runners.
    fileParallelism: false,
  },
});
