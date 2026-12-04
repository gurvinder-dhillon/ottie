// A community plugin that DEFINES a new service, "documents" (ADR-006), using only @ottie-ai/protocol.
import { definePlugin, defineService } from "@ottie-ai/protocol";

export default definePlugin({
  id: "community-documents",
  version: "1.0.0",
  provides: {
    services: [
      defineService("documents", "1.0.0", {
        async parse(path) {
          return { text: `INVOICE ACME 120.50 (${path})`, pages: 1, parser: "community-ts" };
        },
      }),
    ],
  },
});
