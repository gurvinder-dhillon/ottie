// A Taskwright activity pack (ADR-006 §4). Activities are business-level steps with typed input and output;
// the kernel validates both on every run. Import only from @taskwright/protocol.
import { defineActivity, definePlugin, z } from "@taskwright/protocol";

export const greet = defineActivity({
  id: "greetings-pack.greet",
  description: "Greet someone by name",
  input: z.object({ name: z.string().min(1) }),
  output: z.object({ greeting: z.string() }),
  run({ name }) {
    // To use a service another plugin provides, look it up when the activity runs, e.g.:
    //   const documents = ctx.services.get("documents", { contract: "^1.0.0" });
    return { greeting: `Hello, ${name}!` };
  },
});

export default definePlugin({
  id: "greetings-pack",
  version: "0.1.0",
  provides: { activities: [greet] },
});
