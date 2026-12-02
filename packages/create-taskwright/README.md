# create-taskwright

Starts a new Taskwright extension from a template (ADR-006). It has no dependencies.

```bash
npm create taskwright@latest -- pack my-pack                 # an activity pack: business steps with typed input and output
npm create taskwright@latest -- driver-plugin my-driver      # a driver: snapshots and actions for a new kind of target
npm create taskwright@latest -- pack my-pack --out packs/my-pack
```

Then run `cd my-pack && npm install && npm test`. The generated project's tests run it through a real Taskwright kernel.

| Template        | What you get                                                                                                   |
| --------------- | -------------------------------------------------------------------------------------------------------------- |
| `pack`          | One activity defined with `defineActivity`, and a test that runs it through the kernel.                        |
| `driver-plugin` | An in-memory driver with refs, stale-ref errors and unsupported actions, plus tests that route a target to it. |

The generated `package.json` is `private`. Remove that line when you are ready to publish.

## In the Taskwright repository

`pnpm new <template> <name>` creates the project in `examples/<name>`, using `workspace:*` dependencies. `pnpm check:templates` fails if the examples in `examples/` no longer match the templates. Edit the template, never the example.

Licence: Apache-2.0.
