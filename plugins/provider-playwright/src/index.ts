import { definePlugin } from "@taskwright/protocol";
import { createPlaywrightProvider } from "./provider.js";

export * from "./normalise.js";
export * from "./provider.js";

export default definePlugin({
  id: "provider-playwright",
  version: "0.1.0",
  provides: {
    driver: createPlaywrightProvider(),
  },
});
