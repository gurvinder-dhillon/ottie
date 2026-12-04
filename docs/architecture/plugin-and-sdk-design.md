---
title: "Plugin & SDK Design"
---

<Badge type="info" text="Tier 2 · Living Architecture" /> <Badge type="info" text="Audience: Architects, Plugin Authors, SDK Contributors" /> <Badge type="info" text="Linked: CAP-01, CAP-09, CAP-10, CAP-22, ADR-003" />

# Plugin & SDK Design

Taskwright is engineered so **nobody has to wait on core maintainers** to support a new enterprise app, orchestrator, vault, or guardrail. This document defines the stable contracts that make plugins small to write in both TypeScript and Python.

## 1. One Plugin Model, Two Hosts (ADR-003)

Every extension is a plugin declared with `definePlugin({ id, provides, setup })`. The same contract runs in two hosts:

| Host | How it runs | Best for | Languages |
| --- | --- | --- | --- |
| **In-process** | Loaded into the kernel; resources registered on the plugin's disposal stack (`ctx.defer`, released last-in-first-out). | Hooks and guards, built-in drivers (Playwright, agent-desktop), executors, secret stores, extra MCP tools. A single file in `.taskwright/plugins/` is enough. | TypeScript |
| **Out-of-process (stdio)** | Child process speaking JSON-RPC 2.0 over stdio, with messages generated from the protocol schemas. Cleaned up by terminating its process tree. | Drivers that need native or Python bindings: **SAP GUI Scripting** (`win32com`), **Java Access Bridge** (32/64-bit), Excel COM, mainframe 3270, local document or vision models. | **Python, or any language**; TypeScript too, for isolation |

A plugin can `provide` any of: `driver`, `hooks` (`beforeAction`, `afterAction`, `onTargetNotFound`), `tools`, `secrets`, and later `executor`. Plugins receive only the capabilities they are granted; the healer is never granted secrets or write actions.

### Configured Plugin Factory (`createPlugin`)

Any in-process plugin package listed in `taskwright.config.json` can export `createPlugin(context)` (matching `PluginFactory` from `@taskwright/protocol`):

```ts
import { definePlugin } from "@taskwright/protocol";
import type { DefinedPlugin, PluginFactoryContext } from "@taskwright/protocol";

export function createPlugin(context?: PluginFactoryContext): DefinedPlugin {
  return definePlugin({
    id: "my-driver",
    version: "0.1.0",
    provides: {
      driver: createMyDriver({
        ...(context?.options ?? {}),
        secretResolver: context?.secretResolver,
      }),
    },
  });
}

export default createPlugin();
```

`context.secretResolver` is the kernel's lazy, masking `SecretStoreProvider` (Threat Model T1): drivers resolve `{ $secret }` references at the moment of typing without knowing which secrets plugin is installed, and every resolved value is automatically registered with the kernel's masker. `context.options` carries the plugin's options object from `taskwright.config.json`. Secrets providers are recognised by the `"secrets"` service they declare (ADR-006), never by package name. Plugins that need neither options nor secret resolution can export a default `DefinedPlugin` directly.

### One-file project plugins

`createLocalRuntime()` and `taskwright run` automatically load top-level `.js`, `.mjs` and `.ts` files in `.taskwright/plugins/`, in filename order, after configured package plugins. Each file default-exports a plugin created with `definePlugin`; project files are trusted executable code, not installed or sandboxed by Taskwright. Node versions where TypeScript stripping is opt-in need `--experimental-strip-types` to load `.ts` files; `.mjs` works without it. Python files are not auto-discovered; Python stdio plugins still use explicit, checksum-pinned config entries. ADR-006 §2.8 also describes `.py` discovery; that broader cross-language path remains a follow-up.

```ts
// .taskwright/plugins/wire-transfer-guard.ts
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
```

`beforeAction`, `afterAction` and `onTargetNotFound` run around the SDK's real locator operations. Plugins may also observe or wrap `action.perform` through `ctx.on()` or `ctx.wrap()` in `setup`; wrappers must call `next()` to allow the driver action.

## 2. The Canonical `UiNode` & `DriverProvider` Contract

Every driver—whether Playwright, `agent-desktop`, Java JAB, Vision, or a user-built SAP plugin—implements this exact small surface area:

```
export type CanonicalRole =
  | "window" | "dialog" | "button" | "textbox" | "checkbox" | "radio"
  | "combobox" | "menu" | "menuitem" | "tab" | "table" | "row" | "cell"
  | "link" | "text" | "image" | "tree" | "treeitem" | "toolbar" | "custom";

export interface UiNode {
  ref: string;                            // Provider's live handle (e.g. "@s8f3k2p9:e14")
  role: CanonicalRole;                    // Normalized semantic role
  name?: string;                          // Accessible label / visible title
  value?: string;                         // Current input or cell value
  automationId?: string;                  // Stable native ID (UIA AutomationId / DOM data-testid / SAP ID)
  bounds?: { x: number; y: number; w: number; h: number };
  states: { enabled: boolean; visible: boolean; focused: boolean; checked?: boolean };
  hasChildren: boolean;                   // Enables skeleton & targeted drill traversal
  children?: UiNode[];
  nativeAttrs?: Record<string, unknown>;  // Escape hatch for XPath on OS/app-specific properties
}

export interface DriverProvider {
  readonly id: string;
  readonly capabilities: {
    backgroundActions: boolean;
    skeletonDrill: boolean;
    nativeQueryPushdown: boolean;         // Optional fast-path for Playwright / SAP / direct UIA
    screenshots: boolean;
  };

  // Auto-routing score: 0 (cannot handle) to 100 (exact specialist)
  canHandle(target: TargetDescriptor): number;

  // Discovery & Observation (serves BOTH deterministic locators & CUA/MCP agents)
  listTargets(): Promise<TargetDescriptor[]>;
  snapshot(targetId: string, opts?: {
    skeleton?: boolean;
    rootRef?: string;
    maxDepth?: number;
  }): Promise<{ snapshotId: string; root: UiNode }>;

  // Optional fast-path native query pushdown
  query?(targetId: string, parsedSelector: ParsedSelector): Promise<UiNode[]>;

  // Execution & Visual Capture
  perform(targetId: string, ref: string, action: ActionRequest): Promise<ActionResult>;
  captureScreenshot?(targetId: string, region?: Rect): Promise<Buffer>;
}
```

### Auto-Routing Rules (`canHandle` Scoring)

- **URL / Chromium / Electron / WebView2** → `provider-playwright` scores **100**
- **Windows `HWND` class `SunAwtFrame` / `SunAwtDialog`** → `provider-java-jab` scores **100** (spawns 32-bit or 64-bit sidecar matching target JVM)
- **SAP GUI (`SAP_FRONTEND_SESSION`)** → user/community `provider-sap` scores **100**
- **General macOS / Windows / Linux Desktop App** → `provider-agent-desktop` scores **80**
- **Citrix / RDP / Empty Accessibility Tree / Explicit `.vision.*`** → `provider-vision` scores **100**

## 3. Turning Snapshot-Ref Drivers into Playwright-Style Code

Both `vercel-labs/agent-desktop` and `cua-driver` expose snapshot-bound ephemeral refs (e.g., `@s8f3k2p9:e14`) rather than persistent selectors. Taskwright's Kernel bridges this transparently:

1. Bot calls `erp.locator("role=button[name='Post']").click()` or `erp.xpath("//Table//Row[2]/Cell[3]").fill("42")`.
2. Kernel's **Auto-Wait Loop** calls `provider.snapshot(targetId, { skeleton: true })` and drills only into matching branches.
3. Kernel evaluates the chained locator (or, from Phase 2, an XPath predicate) in memory to find the live `ref`. Target: under 2 ms on a 2,000-node tree, to be confirmed by a benchmark in the repo.
4. Kernel checks actionability (`visible && enabled`) and calls `provider.perform(targetId, ref, action)`.
5. If the provider returns `STALE_REF`, the Kernel silently re-snapshots and retries within the timeout—so deterministic scripts never see ephemeral refs.

## 4. Swappable Orchestration Contracts

### Pattern A: `ExecutorService` Plugin

For **code-first durable engines** (built-in SQLite/Postgres journal, **Temporal**, Hatchet, DBOS, Inngest). Every executor must pass the ADR-004 contract suite:

```
interface ExecutorService {
  step<T>(name: string, fn: () => Promise<T>, opts?: StepOpts): Promise<T>; // check, idempotencyKey, postCondition, retry
  sleep(durationMs: number): Promise<void>;
  waitForSignal<T>(signalName: string, timeoutMs?: number): Promise<T>;
  callFlow<I, O>(flowId: string, input: I): Promise<O>;
}
```

> **As built (PH1-T37):** the SDK provides `ctx.callFlow(name, flow, input)`. It takes the flow object, which is typed end to end, and a step name, which makes the child run id deterministic. It is built on the executor's `run` and `PauseRequestError` (ADR-004 §12), so every executor that passes the contract suite supports it. An executor with native child workflows (Temporal) may map it later.

### Pattern B: External DAG Caller

For **batch DAG schedulers** (**Airflow**, Dagster, Prefect, Kestra, n8n, GitHub Actions):

- Call flows via thin `TaskwrightOperator`, Python SDK, CLI (`taskwright run <flow> --json`), or Worker HTTP/gRPC API.
- Returns structured JSON output + trace bundle URL straight into DAG metadata/XCom.

## 5. TypeScript & Python SDKs (Playwright Model)

One engine, two first-class SDKs, following Playwright's architecture:

- **TypeScript SDK (`@taskwright/sdk`):** in-process interface to the kernel.
- **Python SDK (`taskwright` on PyPI):** idiomatic sync and async client speaking JSON-RPC over stdio to the kernel, which ships *inside the wheel* as a single executable, so `pip install taskwright` needs no separate Node install (proven by spike G-S03).
  > **Amended 2026-12-03 (ADR-001):** the kernel is not bundled. The SDK starts the Taskwright CLI installed from npm, which needs Node.js 22.13 or later. `taskwright doctor` and the install guide cover setup.
- **No hand-written drift:** the Python client and Pydantic models are generated from the protocol schemas; a parity test runs the same reference flows through both SDKs.
- **Python steps run in Python:** a step body written in Python executes in the Python process and its result is journaled by the kernel (ADR-004). Pytest, Pydantic, Pandas and Airflow work natively.
- **Timing:** the Python SDK ships in the first public release (Phase 1), not later.

> **As built (PH1-T01, slices 1 to 4a):**
> - **Python** (`python/taskwright`): the client starts `taskwright kernel --stdio` and speaks the kernel protocol (`@taskwright/protocol` `kernel-rpc.ts`, plus the `journal/*` methods). The flow's code, step bodies, checks and post-conditions run in Python, and every step is journaled by the kernel.
> - **Kernel:** it drives targets through the locator engine on the project's configured plugins, and secret references are resolved by the driver, never in Python.
> - **Also built:** Pydantic protocol models generated from the JSON Schemas, the async API, library mode, and healing with parity against the TypeScript SDK (the Phase 1 exit suite).
> - **Delivery:** the kernel comes from the npm CLI (`taskwright` on PATH, or `TASKWRIGHT_KERNEL`), not from the wheel; `taskwright doctor` checks the machine (ADR-001, amended 2026-12-03; PH1-T43).

## 6. Plugin Verification: The Provider TCK

Every official and community driver plugin ships against `@taskwright/provider-tck` (Technology Compatibility Kit): a fixture suite verifying node normalization, `STALE_REF` handling, timeout enforcement, screenshot alignment and leak-free disposal. The same suite runs against both plugin hosts. When upstream `agent-desktop` or Playwright releases a new version, CI runs the TCK automatically.
