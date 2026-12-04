import { definePlugin } from "@taskwright/sdk";

export default definePlugin({
  id: "wire-transfer-guard",
  provides: {
    hooks: {
      beforeAction(_ctx, event) {
        if (event.action.kind === "click" && /wire transfer|delete account/i.test(event.targetName ?? "")) {
          throw new Error(`Blocked potentially destructive action on "${event.targetName}"`);
        }
      },
    },
  },
});
