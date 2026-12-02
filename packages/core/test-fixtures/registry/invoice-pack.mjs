// An activity pack that CONSUMES the "documents" service, whoever provides it, using only @taskwright/protocol.
import { defineActivity, definePlugin, z } from "@taskwright/protocol";

export default definePlugin({
  id: "invoice-pack",
  version: "1.0.0",
  provides: {
    activities: [
      defineActivity({
        id: "invoice.read",
        description: "Read the vendor and amount from an invoice document",
        input: z.object({ path: z.string().min(1) }),
        output: z.object({ vendor: z.string(), amount: z.number(), parser: z.string() }),
        async run({ path }, { services }) {
          // Looked up when used, not at load time: the provider may load after this pack.
          const documents = services.get("documents", { contract: "^1.0.0" });
          const { text, parser } = await documents.parse(path);
          const match = /INVOICE (\w+) ([\d.]+)/.exec(text);
          if (!match) throw new Error(`no invoice found in ${path}`);
          return { vendor: match[1], amount: Number(match[2]), parser };
        },
      }),
    ],
  },
});
