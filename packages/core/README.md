# @taskwright/core

The Taskwright kernel. It loads plugins in one of two ways:

- in-process (TypeScript);
- out-of-process over JSON-RPC on stdio (Python or any language), with process-tree cleanup on exit.

It also exposes three parts of ADR-006:

- **`kernel.services`**: the open service registry. Services have names and versions, and the version range a caller asks for is checked on lookup. A plugin takes over a service only with an explicit `replaces`, and the original provider is restored when that plugin unloads.
- **`kernel.events`**: observe-or-wrap events on every service call (`<service>.<method>`).
- **`kernel.activities`**: business activities from packs. The kernel validates their input and output.
- **`kernel.secrets` and `kernel.masker`**: flows hold only secret references, and the driver resolves them when it types (`createDriverSecretResolver`). Every resolved value is masked in logs, events, errors and snapshots, and `scanDirectory` / `assertDirectoryClean` check artifacts for leaks (Threat Model T1).

```ts
import { TaskwrightKernel } from "@taskwright/core";

await using kernel = new TaskwrightKernel();
await kernel.registerPlugin(documentsPlugin);
await kernel.registerPlugin(invoicePack);

await kernel.activities.run("invoice.read", { path: "invoice.pdf" });
await kernel.unloadPlugin("community-documents");
```

Plugins should depend on `@taskwright/protocol` only. This package is for hosts, tests and tools.

Licence: Apache-2.0.
