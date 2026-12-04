# Reference Python stdio driver plugin (`examples/python-plugin`)

Proves Python driver plugins work from day one via `ottie-plugin` (standard library only, JSON-RPC 2.0 over stdio, ADR-003).

This example drives an in-memory fixture target (`python-fixture-app`) and passes the exact same `@ottie-ai/provider-tck` conformance suite as the TypeScript in-process mock.

## Run TCK against this plugin

```bash
pnpm --filter @ottie-ai/provider-tck test
```
