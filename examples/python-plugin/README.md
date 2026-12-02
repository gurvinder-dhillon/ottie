# Reference Python stdio driver plugin (`examples/python-plugin`)

Proves Python driver plugins work from day one via `taskwright-plugin` (standard library only, JSON-RPC 2.0 over stdio, ADR-003).

This example drives an in-memory fixture target (`python-fixture-app`) and passes the exact same `@taskwright/provider-tck` conformance suite as the TypeScript in-process mock.

## Run TCK against this plugin

```bash
pnpm --filter @taskwright/provider-tck test
```
