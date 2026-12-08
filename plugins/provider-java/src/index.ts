// SPDX-License-Identifier: Apache-2.0
// @ottie-ai/provider-java: the Java Swing/AWT driver (PH2-T11, ADR-006 §12).

import { definePlugin } from "@ottie-ai/protocol";
import type { DefinedPlugin, PluginFactoryContext } from "@ottie-ai/protocol";
import { createJavaProvider, JAVA_DRIVER_ID } from "./provider.js";
import type { JavaProviderOptions } from "./provider.js";

export * from "./agent.js";
export * from "./normalise.js";
export * from "./provider.js";

/** Standard plugin factory (ADR-003): `"plugins": ["@ottie-ai/provider-java"]` in `ottie.config.json`. */
export function createPlugin(context?: PluginFactoryContext<JavaProviderOptions>): DefinedPlugin {
  return definePlugin({
    id: JAVA_DRIVER_ID,
    version: "0.1.0",
    provides: {
      driver: createJavaProvider({
        ...(context?.options ?? {}),
        ...(context?.secretResolver !== undefined ? { secretResolver: context.secretResolver } : {}),
      }),
    },
  });
}

export default createPlugin();
