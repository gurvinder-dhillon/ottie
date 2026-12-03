import { definePlugin } from "@taskwright/protocol";
import type { DefinedPlugin, PluginFactoryContext } from "@taskwright/protocol";
import { createPlaywrightProvider } from "./provider.js";
import type { PlaywrightProviderOptions } from "./provider.js";

export * from "./normalise.js";
export * from "./provider.js";

/** Standard plugin factory for configured `@taskwright/provider-playwright` loading (ADR-003). */
export function createPlugin(context?: PluginFactoryContext<PlaywrightProviderOptions>): DefinedPlugin {
  return definePlugin({
    id: "provider-playwright",
    version: "0.1.0",
    provides: {
      driver: createPlaywrightProvider({
        headless: true,
        ...(context?.options ?? {}),
        ...(context?.secretResolver !== undefined ? { secretResolver: context.secretResolver } : {}),
      }),
    },
  });
}

export default createPlugin();
