import { configDefaults, defineConfig } from "vitest/config";

// The exit checks drive browsers, apps and installs: run them one file at a time, with room for slow runners.
export default defineConfig({
  test: {
    exclude: [...configDefaults.exclude, "dist/**"], // tsc also compiles the tests into dist/ (Vitest 4 no longer skips it)
    fileParallelism: false,
    testTimeout: 120_000,
  },
});
