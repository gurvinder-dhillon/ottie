import { PROTOCOL_VERSION } from "@taskwright/protocol";
import type {
  ActionRequest,
  ActionResult,
  DriverProvider,
  SnapshotResult,
  TargetDescriptor,
  UiNode,
} from "@taskwright/protocol";

export const MOCK_TARGET: TargetDescriptor = {
  id: "mock-target-1",
  kind: "custom",
  appName: "tck-mock-app",
  title: "TCK Mock App",
};

export const MOCK_UNHANDLED_TARGET: TargetDescriptor = {
  id: "other-target-1",
  kind: "vision",
  title: "Unhandled Surface",
};

/**
 * Reference conformant in-memory DriverProvider used to verify the TCK itself.
 */
export function createMockDriver(): DriverProvider {
  let generation = 0;
  let fieldValue = "";
  let savedValue: string | undefined;

  const states = { enabled: true, visible: true, focused: false };
  const makeRef = (key: string) => `@g${generation}:${key}`;

  return {
    id: "tck-mock",
    capabilities: {
      backgroundActions: true,
      skeletonDrill: false,
      nativeQueryPushdown: false,
      screenshots: false,
    },

    canHandle: (target) => (target.appName === MOCK_TARGET.appName ? 100 : 0),

    listTargets: async () => [MOCK_TARGET],

    snapshot: async (targetId): Promise<SnapshotResult> => {
      if (targetId !== MOCK_TARGET.id) {
        throw new Error(`Unknown target "${targetId}"`);
      }
      const children: UiNode[] = [
        {
          ref: makeRef("input"),
          role: "textbox",
          name: "Message",
          value: fieldValue,
          states,
          hasChildren: false,
        },
        {
          ref: makeRef("save"),
          role: "button",
          name: "Save",
          states,
          hasChildren: false,
        },
      ];
      if (savedValue !== undefined) {
        children.push({
          ref: makeRef("status"),
          role: "text",
          name: `Saved: ${savedValue}`,
          states,
          hasChildren: false,
        });
      }
      return {
        snapshotId: `mock-snap-${generation}`,
        root: {
          ref: makeRef("window"),
          role: "window",
          name: "TCK Mock App",
          states,
          hasChildren: true,
          children,
        },
      };
    },

    perform: async (targetId, ref, action: ActionRequest): Promise<ActionResult> => {
      if (targetId !== MOCK_TARGET.id) {
        return {
          ok: false,
          error: {
            code: "TARGET_NOT_FOUND",
            message: `Unknown target "${targetId}"`,
            retryable: false,
          },
        };
      }
      if (!ref.startsWith(`@g${generation}:`)) {
        return {
          ok: false,
          error: {
            code: "STALE_REF",
            message: `Ref "${ref}" is stale (current generation: ${generation})`,
            retryable: true,
          },
        };
      }

      const key = ref.split(":")[1];
      if (key === "input" && action.kind === "fill" && typeof action.value === "string") {
        fieldValue = action.value;
        return { ok: true };
      }
      if (key === "save" && action.kind === "click") {
        savedValue = fieldValue;
        generation += 1;
        return { ok: true };
      }
      return {
        ok: false,
        error: {
          code: "UNSUPPORTED_ACTION",
          message: `Action "${action.kind}" not supported on "${String(key)}"`,
          retryable: false,
        },
      };
    },

    dispose: () => {
      // Idempotent no-op.
    },
  };
}

/**
 * Deliberately broken DriverProvider used to prove the TCK catches non-conformance
 * and produces a readable failure report.
 */
export function createBrokenDriver(): DriverProvider {
  return {
    id: "tck-broken",
    capabilities: {
      backgroundActions: false,
      skeletonDrill: false,
      nativeQueryPushdown: false,
      screenshots: false,
    },
    canHandle: () => 50,
    listTargets: async () => [MOCK_TARGET],
    snapshot: async () => ({
      snapshotId: "broken-snap",
      root: {
        ref: "@b:0",
        // Deliberately invalid CanonicalRole to trigger node-normalisation failure.
        role: "not-a-canonical-role" as UiNode["role"],
        states: { enabled: true, visible: true, focused: false },
        hasChildren: false,
      },
    }),
    // Deliberately returns ok: true for unknown targets and stale refs.
    perform: async () => ({ ok: true }),
  };
}

/**
 * Returns standalone ESM source for a stdio JSON-RPC 2.0 mock driver plugin
 * matching `createMockDriver()` so the TCK can test both hosts identically.
 */
export function createStdioMockPluginSource(id = "tck-mock-stdio", version = "0.1.0"): string {
  return `
import { createInterface } from "node:readline";

let generation = 0;
let fieldValue = "";
let savedValue;

const TARGET = ${JSON.stringify(MOCK_TARGET)};
const states = { enabled: true, visible: true, focused: false };
const makeRef = (key) => "@g" + generation + ":" + key;

const manifest = {
  id: ${JSON.stringify(id)},
  version: ${JSON.stringify(version)},
  protocolVersion: ${JSON.stringify(PROTOCOL_VERSION)},
  host: "stdio",
  provides: {
    driver: {
      id: ${JSON.stringify(id)},
      capabilities: {
        backgroundActions: true,
        skeletonDrill: false,
        nativeQueryPushdown: false,
        screenshots: false,
      },
    },
  },
};

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  const req = JSON.parse(trimmed);
  let result;

  switch (req.method) {
    case "plugin/handshake":
      result = { manifest };
      break;
    case "plugin/shutdown":
      result = { ok: true };
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, result }) + "\\n");
      process.exit(0);
      return;
    case "driver/canHandle":
      result = { score: req.params.target.appName === TARGET.appName ? 100 : 0 };
      break;
    case "driver/listTargets":
      result = { targets: [TARGET] };
      break;
    case "driver/snapshot": {
      const children = [
        { ref: makeRef("input"), role: "textbox", name: "Message", value: fieldValue, states, hasChildren: false },
        { ref: makeRef("save"), role: "button", name: "Save", states, hasChildren: false },
      ];
      if (savedValue !== undefined) {
        children.push({ ref: makeRef("status"), role: "text", name: "Saved: " + savedValue, states, hasChildren: false });
      }
      result = {
        snapshotId: "mock-snap-" + generation,
        root: { ref: makeRef("window"), role: "window", name: "TCK Mock App", states, hasChildren: true, children },
      };
      break;
    }
    case "driver/perform": {
      const { targetId, ref, action } = req.params;
      if (targetId !== TARGET.id) {
        result = { ok: false, error: { code: "TARGET_NOT_FOUND", message: "Unknown target", retryable: false } };
      } else if (!ref.startsWith("@g" + generation + ":")) {
        result = { ok: false, error: { code: "STALE_REF", message: "Ref is stale", retryable: true } };
      } else {
        const key = ref.split(":")[1];
        if (key === "input" && action.kind === "fill" && typeof action.value === "string") {
          fieldValue = action.value;
          result = { ok: true };
        } else if (key === "save" && action.kind === "click") {
          savedValue = fieldValue;
          generation += 1;
          result = { ok: true };
        } else {
          result = { ok: false, error: { code: "UNSUPPORTED_ACTION", message: "Unsupported", retryable: false } };
        }
      }
      break;
    }
    default:
      process.stdout.write(JSON.stringify({
        jsonrpc: "2.0",
        id: req.id,
        error: { code: -32601, message: "Method not found: " + req.method },
      }) + "\\n");
      return;
  }

  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, result }) + "\\n");
});

process.stdin.on("end", () => process.exit(0));
`;
}
