import eslint from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "**/dist/**",
      "**/node_modules/**",
      "docs/**",
      "spikes/**",
      "python/**",
      ".venv/**",
      ".turbo/**",
      ".claude/**",
      "examples/hybrid-web-desktop/agent-eval/evidence/**",
    ],
  },
  eslint.configs.recommended,
  ...tseslint.configs.strict,
  {
    files: [
      "**/scripts/**/*.mjs",
      "**/bench/**/*.mjs",
      "packages/create-taskwright/**/*.mjs",
      "fixtures/**/*.mjs",
      "packages/journal/{contract,test-fixtures}/**/*.mjs",
      "examples/hybrid-web-desktop/agent-eval/**/*.mjs",
    ],
    languageOptions: {
      globals: {
        Buffer: "readonly",
        URL: "readonly",
        URLSearchParams: "readonly",
        console: "readonly",
        process: "readonly",
      },
    },
  },
);
