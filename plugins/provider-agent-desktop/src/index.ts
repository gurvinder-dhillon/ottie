import { definePlugin } from "@taskwright/protocol";
import { createAgentDesktopProvider } from "./provider.js";

export * from "./cli.js";
export * from "./normalise.js";
export * from "./provider.js";

export default definePlugin({
  id: "provider-agent-desktop",
  version: "0.1.0",
  provides: {
    driver: createAgentDesktopProvider(),
  },
});
