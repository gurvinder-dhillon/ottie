---
title: "Healing and lockfiles"
---

# Healing and lockfiles

Screens change: an id is renamed, a label is reworded, a field moves. A selector that matched yesterday matches nothing today. Ottie recovers without a model call, and only in a way you can check.

## The lockfile

Next to each flow, a **lockfile** records what each element looked like when the flow last worked: its id, role, name, label, nearby text, position in the tree. These are its **fingerprints**.

```text
flows/submit-invoice.ts
flows/submit-invoice.lock.json     fingerprints, one per step and target, deterministic JSON for clean diffs
```

You record fingerprints while developing:

```bash
ottie run flows/submit-invoice.ts --input-file inputs/invoice.json --update-lockfile
```

Production runs only **read** the lockfile; they never write it.

## How a broken selector heals

When a selector finds nothing, Ottie tries, cheapest first:

1. **The other fingerprints.** The id is gone, but the role, name and label still identify one element.
2. **A structural comparison** with the last good layout: siblings, ancestors and position. It is accepted only with a clear lead over the runner-up.

Two rules keep this safe:

- **A heal is used only in a step with a `postCondition`,** and it **counts only if the post-condition passes.** A step that cannot check its own outcome never heals.
- **An ambiguous or removed element is never healed** onto some other element: the step fails instead.

Every heal is a run event: you can see which selector broke, what it was healed to, and why.

## Making a heal permanent

```bash
ottie fix <run-id>                 # explains a failure: the failing step and line, the screen, candidate selectors
ottie fix <run-id> --apply-heals   # writes the accepted heals into the lockfile, for you to review and commit
```

Your coding agent can do the same through the MCP server's `diagnose_run` and `retry_run` tools. Writing heals stays a reviewed step.

## Next

- [Runs and traces](./runs-and-traces.md): where heals and failures are recorded.
