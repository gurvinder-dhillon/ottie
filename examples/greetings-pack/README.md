# `greetings-pack`

A Taskwright activity pack, created with `npm create taskwright@latest -- pack <name>`.

Activities are business-level steps ("read an invoice", "post to the ERP") with typed input and output. The kernel validates both on every run, so a broken pack fails loudly instead of passing bad data along.

## Develop

```bash
npm test        # runs the activities through a real Taskwright kernel
npm run build
```

Edit `src/index.ts`: add activities with `defineActivity`, list them in `provides.activities`. Use only `@taskwright/protocol` in the pack itself; tests may use `@taskwright/core`.

To use a service another plugin provides (for example `documents`), look it up inside `run` with `ctx.services.get("documents", { contract: "^1.0.0" })`, not at load time: the provider may load later.

## Share

Remove `"private": true` from `package.json` (it guards against publishing by accident), then publish it as an ordinary npm package. Keep the `taskwright-pack` keyword so others can find it. A licence is required; Apache-2.0 or MIT keeps it usable everywhere.
