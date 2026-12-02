# @taskwright/secrets-env

Environment-backed secret store plugin for Taskwright (Threat Model T1).

Resolves `ctx.secrets.ref(name)` from `process.env` (or an injected environment map with an optional prefix) strictly inside the driver at typing time—never exposing raw secret values to flows, models, logs, snapshots, or lockfiles.

Depends only on `@taskwright/protocol` (ADR-002, ADR-003, ADR-006).
