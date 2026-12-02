# `notes-driver`

A Taskwright driver plugin, generated from `templates/driver-plugin`.

A driver turns an application into a tree of `UiNode`s (`snapshot`) and performs actions on refs from that tree (`perform`). The kernel routes each target to the driver whose `canHandle` scores highest. This template drives a tiny in-memory "notes" app so it runs anywhere: replace the `App` class with calls to the application or automation library you wrap (wrap an existing open-source driver before writing one; see `docs/architecture/reference-libraries.html`).

## Develop

```bash
pnpm test        # routes a target to the driver through a real Taskwright kernel and exercises it
pnpm build
```

Rules a driver must follow (the Provider TCK, PH0-T03, will check them):

- Snapshots match `SnapshotResultSchema`.
- A ref from an old snapshot returns `STALE_REF` (retryable), never acts on the wrong element.
- Unsupported actions return `UNSUPPORTED_ACTION`; errors are results, not exceptions.
- Resources you open are released in `dispose()` or through `setup(ctx)` with `ctx.defer(...)`.

A driver that needs native or Python libraries can run out of process instead: see the `taskwright_plugin` Python helper.

## Share

Publish it as an ordinary npm package with the `taskwright-plugin` keyword. A licence is required; Apache-2.0 or MIT keeps it usable everywhere.
