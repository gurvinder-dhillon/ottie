# @taskwright/provider-tck

Technology Compatibility Kit (TCK) for Taskwright driver plugins (`DriverProvider`).

Every first-party and community driver plugin—whether hosted in-process (TypeScript) or out-of-process over JSON-RPC 2.0 on stdio (Python or any language)—runs this same conformance suite through a `TckAdapter`.

## What it verifies

1. **Descriptor & routing (`descriptor-and-routing`)**: valid `DriverCapabilities`, `canHandle` scoring (`1..100` on supported targets, `0` on unhandled targets), and valid `listTargets()` output.
2. **Node normalisation (`node-normalisation`)**: recursive `UiNode` tree conforms to `@taskwright/protocol` (`CanonicalRole`, `states`, `hasChildren`, non-negative `bounds`, unique `ref`s).
3. **Actions & unknown targets (`action-and-unknown-target`)**: valid `ActionResult` on supported actions and `TARGET_NOT_FOUND` on unknown target IDs.
4. **Stale-ref handling (`stale-ref-handling`)**: outdated refs return `{ ok: false, error: { code: "STALE_REF", retryable: true } }`.
5. **Timeout enforcement (`timeout-enforcement`)**: core driver operations complete within the configured timeout budget.
6. **Leak-free disposal (`leak-free-disposal`)**: idempotent teardown leaving zero tracked child/descendant processes alive in the OS process table.

## Usage

```ts
import { formatTckReport, runProviderTck } from "@taskwright/provider-tck";

const report = await runProviderTck(myAdapter);
if (!report.passed) {
  throw new Error(formatTckReport(report));
}
```
