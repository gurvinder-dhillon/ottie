# @taskwright/protocol

The versioned public contracts of Taskwright. Plugins, packs, drivers, SDKs and hosts depend on this package and nothing else from the core (ADR-003, ADR-006).

- **Plugins:** `definePlugin`, the plugin manifest, and its `replaces` field.
- **Services and activities:** `defineService`, `defineActivity` and `satisfiesContract`.
- **Drivers:** the `DriverProvider` contract, the `UiNode` snapshot tree, actions and action results.
- **The stdio protocol:** JSON-RPC 2.0 messages, including `plugin/handshake` and `service/call`.
- **JSON Schema:** every contract is published in `schemas/` for plugins written in other languages.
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
