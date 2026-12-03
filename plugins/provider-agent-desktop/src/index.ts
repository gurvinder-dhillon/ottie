import { definePlugin } from "@taskwright/protocol";
import type { DefinedPlugin, PluginFactoryContext } from "@taskwright/protocol";
import { createAgentDesktopProvider } from "./provider.js";
import type { AgentDesktopProviderOptions } from "./provider.js";

export * from "./cli.js";
export * from "./normalise.js";
export * from "./provider.js";

/** Standard plugin factory for configured `@taskwright/provider-agent-desktop` loading (ADR-003). */
export function createPlugin(context?: PluginFactoryContext<AgentDesktopProviderOptions>): DefinedPlugin {
  return definePlugin({
    id: "provider-agent-desktop",
    version: "0.1.0",
    provides: {
      driver: createAgentDesktopProvider({
        ...(context?.options ?? {}),
        ...(context?.secretResolver !== undefined ? { secretResolver: context.secretResolver } : {}),
      }),
    },
  });
}

export default createPlugin();
