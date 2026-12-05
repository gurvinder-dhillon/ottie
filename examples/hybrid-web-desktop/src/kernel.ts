// SPDX-License-Identifier: Apache-2.0
// One kernel for the exit flow: journal executor, a secrets service, Playwright and (on macOS) agent-desktop.

import { OttieKernel } from "@ottie-ai/core";
import { createAgentDesktopProvider } from "@ottie-ai/provider-agent-desktop";
import type { AgentDesktopDriverProvider } from "@ottie-ai/provider-agent-desktop";
import { createPlaywrightProvider } from "@ottie-ai/provider-playwright";
import type { PlaywrightDriverProvider } from "@ottie-ai/provider-playwright";
import { definePlugin, defineService } from "@ottie-ai/protocol";
import { journalExecutorPlugin } from "@ottie-ai/sdk";

export interface ExitKernel {
  readonly kernel: OttieKernel;
  readonly web: PlaywrightDriverProvider;
  readonly desktop?: AgentDesktopDriverProvider;
}

/** `secret` stands in for a vault: the flow only ever holds a reference to it. */
export async function createExitKernel(options: {
  journal: string;
  secret: string;
  desktop: boolean;
}): Promise<ExitKernel> {
  const kernel = new OttieKernel();
  await kernel.registerPlugin(
    definePlugin({
      id: "exit-secrets",
      provides: {
        services: [
          defineService("secrets", "1.0.0", {
            resolve: async (name: string) => {
              if (name !== "PORTAL_API_SECRET") throw new Error(`unknown secret ${name}`);
              return options.secret;
            },
          }),
        ],
      },
    }),
  );
  const resolver = kernel.createDriverSecretResolver();
  const web = createPlaywrightProvider({ headless: true, secretResolver: resolver });
  await kernel.registerPlugin(definePlugin({ id: "provider-playwright", provides: { driver: web } }));
  let desktop: AgentDesktopDriverProvider | undefined;
  if (options.desktop) {
    desktop = createAgentDesktopProvider({ secretResolver: resolver });
    await kernel.registerPlugin(definePlugin({ id: "provider-agent-desktop", provides: { driver: desktop } }));
  }
  await kernel.registerPlugin(journalExecutorPlugin({ path: options.journal }));
  return { kernel, web, ...(desktop ? { desktop } : {}) };
}
