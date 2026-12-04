---
title: "ADR-003: One Plugin Model, Two Hosts"
---

<Badge type="info" text="ADR-003" /> <Badge type="tip" text="Status: Accepted (2026-12-01)" /> <Badge type="warning" text="Amended by ADR-006 (2026-12-02)" /> <Badge type="info" text="Tier 2 · Append-Only Decision Record" /> <Badge type="info" text="Amends ADR-001 decisions 2, 3 and 5" />

# ADR-003: One Plugin Model, Two Hosts (In-Process and stdio)

::: info Renamed
Taskwright is now **Ottie** (ADR-008, 2026-12-04). This record keeps the names of its time.
:::

Replaces the three overlapping extension mechanisms in ADR-001 (Cordis services, Pi-style single-file extensions, and a separate JSON-RPC driver protocol) with one plugin contract that can run in-process (TypeScript) or out-of-process over JSON-RPC on stdio (Python or any language).

::: info Amendment proposed in ADR-006 (2026-12-02)
ADR-006 (Proposed) keeps this ADR's single contract and its in-process and stdio hosts, but replaces the closed `provides` list with an open registry of named services that plugins can provide, replace or newly define. See [ADR-006](ADR-006-replaceable-services.md).
:::

::: tip Amended by ADR-006: implemented in G-D02 (2026-12-02)
The registry is built on this ADR's two hosts: `provides` now also takes `services` and `activities`, the manifest gains `replaces`, the stdio protocol gains `service/call`, and the setup context gains `services`, `on` and `wrap`. Drivers, the stdio handshake and the PH0-T04 chaos test are unchanged. ADR-006 was accepted on 2026-12-02, so this amendment is in effect.
:::

## 1. Context

ADR-001 introduced three ways to extend Taskwright. Each was reasonable on its own, but together they create three concepts for contributors to learn, three code paths to test, and a third-party framework (Cordis) at the centre of the kernel. Cordis is mature and widely used (MIT, since 2022, about 10k GitHub stars, used by Koishi), but its v4 line is still in release candidates and nearly all of its commits come from one maintainer. We still need all three properties they were chosen for:

- **Leak-free cleanup** of browsers, OS handles, sidecar processes and streams, in reverse order of creation, on success, failure, timeout or crash.
- **Easy contributor extensions**: a hook, guard or tool should be one small file.
- **Python plugins** for enterprise targets that only have Python or COM bindings (SAP GUI Scripting via `win32com`, Java Access Bridge via `ctypes`).
- **Scoped access**: an AI healer or untrusted plugin must not be able to reach the vault or destructive actions.

## 2. Decision

1. **One contract.** Every plugin is declared with `definePlugin({ id, provides, setup })`. `provides` can contain any of: `driver` (a `DriverProvider`), `hooks` (`beforeAction`, `afterAction`, `onTargetNotFound`), `tools` (extra MCP tools), `secrets` (a secret store) and later `executor`. The schema lives in `@taskwright/protocol`.
2. **Two hosts, same contract.** TypeScript plugins may run in-process. Plugins in any other language run as a child process speaking JSON-RPC 2.0 over stdio, using messages generated from the same protocol schemas. A TypeScript plugin can also be run out-of-process for isolation. The kernel cannot tell the difference beyond latency.
3. **Hooks are a plugin capability, not a second system.** A "single-file extension" is just a plugin file without a package around it, placed in `.taskwright/plugins/`. Live reload is a later convenience, not part of the contract.
4. **Cleanup uses the language, not a framework.** The kernel gives each plugin, run and step its own `AsyncDisposableStack` (TypeScript 5.2 explicit resource management, `await using`). Resources register with `ctx.defer(resource)` and are disposed last-in-first-out. Out-of-process plugins are additionally cleaned up by terminating their whole process tree, which is the most reliable cleanup available.
5. **Scoping is capability passing.** A plugin or healer receives only the capability objects it is granted. The healer's context is built without `secrets` or write actions, so it cannot reach them even by mistake. No dependency-injection framework is required.
6. **Cordis is not a dependency.** It remains a design reference. If the kernel grows enough to need a service container, that is a separate ADR.

## 3. Sketch

```
// .taskwright/plugins/wire-transfer-guard.ts  (in-process, one file)
import { definePlugin } from "@taskwright/sdk";

export default definePlugin({
  id: "wire-transfer-guard",
  provides: {
    hooks: {
      async beforeAction(ctx, action) {
        if (/wire transfer|delete account/i.test(action.targetName ?? "")) {
          await ctx.human.confirm(`Allow "${action.targetName}"?`); // throws if refused
        }
      },
    },
  },
});
```

```
# plugins/sap_gui.py  (out-of-process, same contract over stdio)
from taskwright_plugin import define_plugin, Driver

class SapGui(Driver):
    def can_handle(self, target): return 100 if target.window_class == "SAP_FRONTEND_SESSION" else 0
    def snapshot(self, target_id, opts): ...
    def perform(self, target_id, ref, action): ...

define_plugin(id="sap-gui", provides={"driver": SapGui()}).serve()
```

## 4. Alternatives Considered

- **Keep Cordis + Pi-style extensions + JSON-RPC (ADR-001 as written):** rejected for v0.x: three concepts for contributors, a kernel tied to a framework whose next major version is still in release candidates with a bus factor of one, and every property we wanted is available from the language and the OS. *What we give up:* Cordis's dependency-tracked service hot-swapping and reload, and patterns proven in Koishi. Revisit if the kernel needs those.
- **Out-of-process only:** simplest isolation, but adds latency and packaging weight to trivial TypeScript hooks. Kept as an option per plugin instead.
- **WebAssembly plugins:** strong sandboxing, but no access to COM, Java Access Bridge or native drivers, which are the main reason enterprise users write plugins.

## 5. Consequences

- **Positive:** one concept to document and test; the Provider TCK tests both hosts with the same suite; Python and TypeScript plugins have equal privileges; no third-party framework in the kernel, so plugins depend only on `@taskwright/protocol`.
- **Trade-offs:** we write our own small plugin host and lifecycle code; out-of-process plugins pay a serialization cost per call (acceptable next to 200–5,000 ms UI latency, measured in the Phase 0 TCK).
- **Security:** out-of-process plugins run arbitrary code with the worker's OS permissions. Plugin trust rules are covered in the [Threat Model](../threat-model.md).

## 6. Proof Required (Tracked in Phase 0)

Decision accepted by maintainer in G-D01 (#63); the proofs below are enforced as acceptance checks on PH0-T03 (#64), PH0-T04 (#65) and PH0-T17 (#67):

- The same Provider TCK suite passes for one in-process TypeScript plugin and one Python stdio plugin, in Linux CI and on macOS (Windows in the Phase 1 budgeted run).
- A disposal test kills a run at random points and asserts no browser, child process or file handle survives (checked from the OS process table).
