// A Taskwright driver plugin (ADR-003, ADR-006). A driver turns an application into a UiNode tree and
// performs actions on refs from it. This template drives a tiny in-memory "notes" app so it runs anywhere;
// replace the App class with calls to the real application or automation library you wrap.
// Import only from @taskwright/protocol.
import { definePlugin } from "@taskwright/protocol";
import type {
  ActionRequest,
  ActionResult,
  DefinedPlugin,
  DriverProvider,
  PluginFactoryContext,
  SecretRef,
  SecretStoreProvider,
  SnapshotResult,
  TargetDescriptor,
  UiNode,
} from "@taskwright/protocol";

const DRIVER_ID = "notes-driver";
const TARGET: TargetDescriptor = { id: "notes-driver-app", kind: "custom", appName: "notes-driver", title: "Notes" };

export interface DriverOptions {
  /** Secret store for blind injection of `SecretRef` values (Threat Model T1). */
  readonly secretResolver?: SecretStoreProvider;
}

/** Stand-in for the application this driver automates. */
class App {
  note = "";
  saved: string | null = null;
  generation = 0; // changes whenever the UI changes, so old refs become stale
}

function isSecretRef(value: unknown): value is SecretRef {
  return (
    typeof value === "object" &&
    value !== null &&
    "$secret" in value &&
    typeof (value as { $secret?: unknown }).$secret === "string"
  );
}

function fail(code: "STALE_REF" | "UNSUPPORTED_ACTION" | "TARGET_NOT_FOUND", message: string): ActionResult {
  return { ok: false, error: { code, message, retryable: code === "STALE_REF" } };
}

export function createDriver(app = new App(), opts: DriverOptions = {}): DriverProvider {
  const ref = (name: string) => `@${app.generation}:${name}`;
  const states = { enabled: true, visible: true, focused: false };

  return {
    id: DRIVER_ID,
    capabilities: { backgroundActions: true, skeletonDrill: false, nativeQueryPushdown: false, screenshots: false },

    canHandle: (target) => (target.appName === TARGET.appName ? 100 : 0),

    listTargets: async () => [TARGET],

    snapshot: async (targetId): Promise<SnapshotResult> => {
      if (targetId !== TARGET.id) throw new Error(`unknown target ${targetId}`);
      const children: UiNode[] = [
        { ref: ref("note"), role: "textbox", name: "Note", value: app.note, states, hasChildren: false },
        { ref: ref("save"), role: "button", name: "Save", states, hasChildren: false },
      ];
      if (app.saved !== null) {
        children.push({ ref: ref("status"), role: "text", name: `Saved: ${app.saved}`, states, hasChildren: false });
      }
      const root: UiNode = { ref: ref("window"), role: "window", name: "Notes", states, hasChildren: true, children };
      return { snapshotId: `snap-${app.generation}`, root };
    },

    perform: async (targetId, nodeRef, action: ActionRequest): Promise<ActionResult> => {
      if (targetId !== TARGET.id) return fail("TARGET_NOT_FOUND", `unknown target ${targetId}`);
      if (!nodeRef.startsWith(`@${app.generation}:`))
        return fail("STALE_REF", `ref ${nodeRef} is from an old snapshot`);
      const element = nodeRef.split(":")[1];
      if (element === "note" && action.kind === "fill") {
        if (typeof action.value === "string") {
          app.note = action.value;
          return { ok: true };
        }
        if (isSecretRef(action.value)) {
          if (!opts.secretResolver) {
            return fail("UNSUPPORTED_ACTION", "no secretResolver was configured for this driver");
          }
          app.note = await opts.secretResolver.resolve(action.value.$secret);
          return { ok: true };
        }
      }
      if (element === "save" && action.kind === "click") {
        app.saved = app.note;
        app.generation += 1;
        return { ok: true };
      }
      return fail("UNSUPPORTED_ACTION", `${action.kind} is not supported on ${element}`);
    },
  };
}

/**
 * Standard plugin factory called by the CLI and kernel when this package is
 * listed in `taskwright.config.json`. Receives the kernel's masking
 * `secretResolver` and any configured plugin `options`.
 */
export function createPlugin(context?: PluginFactoryContext): DefinedPlugin {
  return definePlugin({
    id: "notes-driver",
    version: "0.1.0",
    provides: {
      driver: createDriver(
        new App(),
        context?.secretResolver !== undefined ? { secretResolver: context.secretResolver } : {},
      ),
    },
  });
}

export default createPlugin();
