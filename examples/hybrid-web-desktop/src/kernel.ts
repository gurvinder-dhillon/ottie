// SPDX-License-Identifier: Apache-2.0
// One kernel for the exit flow: journal executor, a secrets service, Playwright and (on macOS) agent-desktop.

import { TaskwrightKernel } from "@taskwright/core";
import { createAgentDesktopProvider } from "@taskwright/provider-agent-desktop";
import type { AgentDesktopDriverProvider } from "@taskwright/provider-agent-desktop";
import { createPlaywrightProvider } from "@taskwright/provider-playwright";
import type { PlaywrightDriverProvider } from "@taskwright/provider-playwright";
import { definePlugin, defineService } from "@taskwright/protocol";
import { journalExecutorPlugin } from "@taskwright/sdk";

export interface ExitKernel {
  readonly kernel: TaskwrightKernel;
  readonly web: PlaywrightDriverProvider;
  readonly desktop?: AgentDesktopDriverProvider;
}

/** `secret` stands in for a vault: the flow only ever holds a reference to it. */
export async function createExitKernel(options: {
  journal: string;
  secret: string;
  desktop: boolean;
}): Promise<ExitKernel> {
  const kernel = new TaskwrightKernel();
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
