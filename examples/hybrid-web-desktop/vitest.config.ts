import { configDefaults, defineConfig } from "vitest/config";

// The exit suite drives one shared macOS fixture app (and one desktop session): a desktop can be driven by only one
// run at a time (ADR-007 §2.2), so test files run one after another, never in parallel.
export default defineConfig({
  test: {
    exclude: [...configDefaults.exclude, "dist/**"], // tsc also compiles the tests into dist/ (Vitest 4 no longer skips it)
    fileParallelism: false,
  },
});
