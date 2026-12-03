import { defineConfig } from "vitest/config";

// The exit suite drives one shared macOS fixture app (and one desktop session): a desktop can be driven by only one
// run at a time (ADR-007 §2.2), so test files run one after another, never in parallel.
export default defineConfig({
  test: {
    fileParallelism: false,
  },
});
