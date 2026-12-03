# @taskwright/protocol

The versioned public contracts of Taskwright. Plugins, packs, drivers, SDKs and hosts depend on this package and nothing else from the core (ADR-003, ADR-006).

- **Plugins:** `definePlugin`, the plugin manifest, and its `replaces` field.
- **Services and activities:** `defineService`, `defineActivity` and `satisfiesContract`.
- **Drivers:** the `DriverProvider` contract, the `UiNode` snapshot tree, actions and action results.
- **The stdio protocol:** JSON-RPC 2.0 messages, including `plugin/handshake` and `service/call`.
- **Runs:** `RunIdentity` (project, environment, flow version, trigger, worker; ADR-007), `newRunId()` for run ids unique across machines, and the structured run events with their `model_calls` counter.
- **The journal over RPC:** `journal/runBegin`, `journal/stepBegin`, `journal/stepProbed`, `journal/stepComplete` and `journal/runEnd`, so step bodies can run in Python (ADR-004 §2.6).
- **The kernel protocol:** `kernel/hello`, and `target/*` and `locator/*` (`KERNEL_METHODS`, `KernelRpcRequestSchema`). SDK clients in other languages, the Python SDK first (PH1-T01), use it to drive pages and apps through `taskwright kernel --stdio`. It carries secret references, never values.
- **JSON Schema:** every contract is published in `schemas/` for plugins and SDKs written in other languages. The Python SDK's models are generated from them (`python/taskwright/scripts/generate_protocol.py`).
- **Zod:** re-exported as `z`, so that plugins and Taskwright use the same Zod.

```ts
import { defineActivity, definePlugin, defineService, z } from "@taskwright/protocol";

export default definePlugin({
  id: "community-documents",
  version: "1.0.0",
  provides: {
    services: [
      defineService("documents", "1.0.0", {
        async parse(path: string) {
          return { text: `INVOICE ACME 120.50 (${path})` };
        },
      }),
    ],
  },
});
```

To start a new pack or plugin, begin from a template: see the root README.

Licence: Apache-2.0.
