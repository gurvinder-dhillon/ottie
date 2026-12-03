import { defineConfig } from "vitest/config";

// The exit checks drive browsers, apps and installs: run them one file at a time, with room for slow runners.
export default defineConfig({
  test: {
    fileParallelism: false,
    testTimeout: 120_000,
  },
});
