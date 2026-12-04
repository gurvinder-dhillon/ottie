// SPDX-License-Identifier: Apache-2.0
// Shared test harness for TypeScript reference automations (PH1-T19).

import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TaskwrightKernel } from "@taskwright/core";
import { journalExecutorPlugin } from "@taskwright/journal";
import { createPlugin as createPlaywrightPlugin } from "@taskwright/provider-playwright";
import { createRuntime } from "@taskwright/sdk";
import type { Runtime } from "@taskwright/sdk";
import { createPlugin as createEnvSecretsPlugin } from "@taskwright/secrets-env";

export interface LocalPortal {
  readonly url: string;
  close(): Promise<void>;
}

/** Starts a local HTTP fixture server on 127.0.0.1 with an ephemeral port. */
export async function startLocalPortal(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<LocalPortal> {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

export interface ReferenceTestEnv {
  readonly dir: string;
  readonly kernel: TaskwrightKernel;
  readonly runtime: Runtime;
  dispose(): Promise<void>;
}

/** Creates an isolated TaskwrightKernel + Playwright + SQLite journal + env secrets runtime. */
export async function createReferenceEnv(
  name: string,
  secrets: Readonly<Record<string, string>> = {},
): Promise<ReferenceTestEnv> {
  const dir = mkdtempSync(join(tmpdir(), `tw-ref-${name}-`));
  const kernel = new TaskwrightKernel();
  await kernel.registerPlugin(journalExecutorPlugin({ path: join(dir, "journal.db") }));
  await kernel.registerPlugin(
    createEnvSecretsPlugin({
      secretResolver: kernel.createDriverSecretResolver(),
      options: { env: { ...secrets } },
    }),
  );
  await kernel.registerPlugin(
    createPlaywrightPlugin({
      secretResolver: kernel.createDriverSecretResolver(),
      options: { headless: true },
    }),
  );
  const runtime = createRuntime({ kernel, project: `ref-${name}`, environment: "test" });
  return {
    dir,
    kernel,
    runtime,
    async dispose() {
      await kernel.dispose();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
