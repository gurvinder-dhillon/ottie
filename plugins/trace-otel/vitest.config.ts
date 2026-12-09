import { configDefaults, defineConfig } from "vitest/config";

// tsc also compiles the tests into dist/, and Vitest 4 no longer skips dist/ by default: run only the sources.
export default defineConfig({
  test: {
    exclude: [...configDefaults.exclude, "dist/**"],
  },
});
