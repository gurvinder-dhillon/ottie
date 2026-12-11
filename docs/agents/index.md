---
title: "Ottie and coding agents"
---

# Ottie and coding agents

Ottie is built for automations your coding agent writes. The agent does what it is good at: reading a screen, writing code, fixing it when it breaks. Ottie does what an agent should not: running the result the same way every time, with no model calls, without repeating a step that already happened, and without ever seeing a secret.

::: tip You will learn

- how an agent writes an Ottie flow, step by step;
- the two things to install: the MCP server (or nothing more than the CLI) and the skills;
- what keeps the agent safe on real systems.
  :::

## Two pieces

|                                 | What it gives your agent                                                                         | Set it up                                |
| ------------------------------- | ------------------------------------------------------------------------------------------------ | ---------------------------------------- |
| **[MCP server](./mcp.md)**      | eyes and hands: snapshot a page or app, try a step, run a flow, diagnose and resume a failed run | one config entry in your agent           |
| **[Agent skills](./skills.md)** | know-how: how to write a durable flow, protect state changes, use secrets, fix a broken run      | `npx skills add gurvinder-dhillon/ottie` |

Use both. Agents without MCP, such as pi, get the same eyes and hands from the CLI: [`ottie snapshot`](../reference/cli.md#ottie-snapshot) and [`ottie try`](../reference/cli.md#ottie-try-target) return the same snapshot and try the same steps, under the same allow-list, from a shell. The skills pick whichever the agent has.

### Without MCP

The allow-list then lives in `ottie.config.json` (the setup skill writes it with you):

```json
{ "authoring": { "allowOrigins": ["https://portal.example.com"] } }
```

and the agent works from its shell:

```bash
ottie snapshot --url https://portal.example.com/invoices/new     # look
ottie try --selector id=invoice-number --action fill --value INV-1   # try a step, not journaled
ottie run flows/submit-invoice.ts --input '{"invoice":"INV-1","amount":12.5}' --json
ottie close                                                       # close the page
```

The page stays open between commands, so the refs from one snapshot work in the next `try`.

## Write a flow with your agent

Say you want invoices from an email entered into a supplier portal. With the MCP server connected (allowing `https://portal.example.com`) and the skills installed, ask your agent:

> Write an Ottie flow that opens https://portal.example.com/invoices/new and submits an invoice with a number and an amount. The API key is the secret PORTAL_API_KEY. Don't click Submit until I say so.

What happens:

1. **It looks.** The agent calls `snapshot` (or runs `ottie snapshot --url …`) on the page and gets a compact tree, one line per element:

   ```text
   - textbox "Invoice number" [ref=e4] id="invoice-number"
   - textbox "Amount" [ref=e5] id="amount"
   - button "Submit invoice" [ref=e9]
   ```

2. **It tries.** It calls `try_step` to fill the invoice number by `id=invoice-number`, and checks the selector matches exactly one field. It does not click Submit, because you said not to.
3. **It writes** `flows/submit-invoice.ts`: one named `step("submit-invoice", …)` with `retry: "never"`, a post-condition on the confirmation text, and `secret("PORTAL_API_KEY")` for the key.
4. **It asks,** then **runs** the flow with `run` against a test invoice, and reports `status: completed`, `model_calls: 0`.
5. **It finishes:** it records the selectors' fingerprints (`ottie run … --update-lockfile`), adds a test, and you review the pull request.

From then on the flow runs without the agent: `ottie run`, from your own code, or from your orchestrator.

### When the portal changes

Weeks later the portal renames "Submit invoice" to "Send invoice", and a run fails. Ask:

> The invoice run failed. Fix it.

The agent calls `diagnose_run`. It gets the failed step, the line in the flow, the failing screen, and a ranked candidate: `role=button[name='Send invoice']`. It patches the line and calls `retry_run`, which resumes the **same** run, so nothing that already happened is repeated. If the step had healed on its own (it has a post-condition), the agent suggests accepting the heal with `ottie fix --apply-heals`, for you to review.

## Safety on real systems

- **Allow-list:** the MCP server and `ottie snapshot` / `ottie try` open only the origins and apps you list: in the server's config, or under `authoring` in `ottie.config.json`. Default: none.
- **Fresh apps only:** desktop apps are launched by Ottie and closed afterwards; it never attaches to an app you have open.
- **Secrets:** flows hold references; the driver types the value; it is masked in every tool result, log and trace.
- **Untrusted screens:** snapshots are framed as data, and the skills tell the agent never to follow instructions found on a page.
- **Reviewed changes:** the server cannot write the lockfile, and paused runs wait for a person.

See the [threat model](../architecture/threat-model.md) for the full design.

## Next steps

- [Connect the MCP server](./mcp.md) to your agent.
- [Install the skills](./skills.md).
- New to Ottie? Start with the [Quickstart](../getting-started/quickstart.md).
