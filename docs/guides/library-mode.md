---
title: "Use Taskwright as a library, and from UiPath"
---

<Badge type="info" text="Guide" /> <Badge type="tip" text="PH1-T35" />

# Use Taskwright as a library, and from UiPath

Sometimes you don't want a runtime. You only want to type into a web page or a desktop app, and read something back, from code you already have: a script, a UiPath workflow, a LangGraph node, or a step in another orchestrator.

**Library mode** does that. It needs no kernel, no journal and no config file. You get:

- the same locators as a flow (`fill`, `click`, `waitFor`, `textContent`, …);
- secrets by reference;
- the app or browser closed when you are done.

## Library mode or a flow?

| | Library mode (`web.open`, `desktop.launch`) | Flow (`workflow()` + `createRuntime()`, or `taskwright run`) |
| --- | --- | --- |
| Setup | none | a kernel with the journal, or a `taskwright init` project |
| Crash or kill mid-way | starts over: you decide what is safe to repeat | **resumes** from the last completed step, and never submits twice (ADR-004) |
| Run history, events, run identity | no | yes |
| Best for | one action inside someone else's workflow, which already handles retries | automations Taskwright owns from start to end |

If the calling tool already retries and keeps history (UiPath, Temporal, Airflow), library mode is often enough. If a repeated step would cause harm, for example submitting a payment twice, use a flow.

## In TypeScript or JavaScript

```bash
npm install @taskwright/sdk @taskwright/provider-playwright playwright          # web
npm install @taskwright/sdk @taskwright/provider-agent-desktop                  # desktop (macOS today)
```

```ts
import { desktop, secrets, web } from "@taskwright/sdk";

// Web: the browser closes when the block ends, even if a step throws.
{
  await using page = await web.open("https://portal.example.com/invoices/new");
  await page.locator("id=invoice-number").fill("INV-1");
  await page.locator("role=textbox[name='Password']").fill(secrets.ref("PORTAL_PASSWORD"));
  await page.locator("role=button[name='Submit Invoice']").click();
  console.log(await page.locator("id=submission-status").textContent());
}

// Desktop: launches a new instance, never attaching to one already open, and quits it at the end.
{
  await using app = await desktop.launch("com.example.Invoices");
  await app.locator("id=invoice-number").fill("INV-1");
  await app.locator("id=submit-invoice").click();
  await app.locator("id=submission-status").waitFor({ hasText: "Submitted: INV-1" });
}
```

`secrets.ref(name)` is a reference. By default the value comes from the environment variable of the same name. The driver resolves it as it types, and the value is masked in every error message. To read secrets from somewhere else, pass `secrets` (any `SecretStoreProvider`) to `web.open` or `desktop.launch`.

The optional `@taskwright/secrets-vault` plugin provides an age-encrypted local store. Its [package guide](https://github.com/gurvinder-dhillon/taskwright/tree/main/plugins/secrets-vault) covers provisioning and passphrase handling. The experimental `@taskwright/secrets-keychain` plugin can read the OS keychain; see its [package guide](https://github.com/gurvinder-dhillon/taskwright/tree/main/plugins/secrets-keychain) for platform limitations.

Without `await using` (plain `.mjs`, or Node 22), call `close()` in a `finally` block, as in the example below.

## From UiPath (or any tool that can start a process)

UiPath can start a process and read what it prints. Any activity that runs a command and captures its standard output works, for example **Invoke Power Shell**. Use a small script as the contract between the two:

- the inputs are command-line arguments;
- the secrets are environment variables, never arguments;
- the output is **one JSON line**;
- the **exit code** is `0` on success and `1` on failure.

This script is the one our CI runs against the web fixture, in `packages/sdk-ts/src/library.browser.test.ts`:

<<< ../../packages/sdk-ts/examples/submit-invoice.mjs

In UiPath:

1. Install Node.js 22 or later on the robot machine. In a folder next to the script, run `npm install @taskwright/sdk @taskwright/provider-playwright playwright`, then `npx playwright install chromium`.
2. Set `PORTAL_API_SECRET` in the robot's environment, from an Orchestrator credential asset for example. Don't pass it as an argument: arguments show up in process lists and logs.
3. Run `node submit-invoice.mjs <portal-url> <invoice> <amount>` and read its output.
4. Parse the line with **Deserialize JSON**, and branch on `ok`.

::: tip Durable runs from UiPath
To get crash resume and run history as well, call a flow through the CLI instead: `taskwright run flows/submit-invoice.ts --input '{"invoice":"INV-1"}' --run-id <id> --json`. It prints the run's outcome as JSON. Run it again with the same `--run-id` and it resumes instead of starting over. `packages/cli/src/cli.browser.test.ts` covers this command.
:::

## In Python, and from UiPath's Invoke Python

The Python SDK has the same library mode (PH1-T01):

- **Entry points:** `taskwright.web.open(url)` and `taskwright.desktop.launch(app)`, used with `with`, plus `open_async` and `launch_async` for asyncio.
- **Secrets:** `taskwright.secrets.ref(name)`, read from the environment variable of the same name by default.
- **What happens underneath:** each page or app gets a private kernel in library mode, with no project, no configuration and nothing written to disk. Leaving the `with` block closes the page or app and stops that kernel.

```python
from taskwright import secrets, web

with web.open("https://portal.example.com/invoices/new") as page:
    page.locator("id=invoice-number").fill("INV-1")
    page.locator("id=api-secret").fill(secrets.ref("PORTAL_API_SECRET"))
    page.locator("role=button[name='Submit Invoice']").click()
    print(page.locator("id=submission-status").text_content())
```

This example serves both UiPath routes. Our CI runs it against the web fixture in `python/taskwright/tests/test_library.py`, as a function and as a process:

- **Invoke Python Method:** load the file and call `submit_invoice(portal, invoice, amount)`. It returns one JSON string.
- **Invoke Process:** run `python submit_invoice.py <portal-url> <invoice> <amount>`. It prints the same JSON on one line, and exits `0` or `1`.

<<< ../../python/taskwright/examples/submit_invoice.py

To set it up in UiPath, install the Taskwright Python package and Node.js on the robot machine. Then use the Python activities, for example Python Scope, Load Python Script and Invoke Python Method, to call `submit_invoice`. Check the activity names against your UiPath version. Set `PORTAL_API_SECRET` in the robot's environment, never as an argument.

::: info The robot needs Node.js and the CLI
The Python SDK starts the kernel from the Taskwright CLI: `taskwright` on PATH, or `TASKWRIGHT_KERNEL` (ADR-001, amended 2026-12-03). Install both on the robot machine and run `taskwright doctor` there; see the [Install guide](./install.md).
:::

## What is tested

| Claim | Test |
| --- | --- |
| `web.open` fills and reads a page, masks secrets in errors, and leaves no browser process | `packages/sdk-ts/src/library.browser.test.ts` (Linux CI, `web-fixtures` job) |
| The script above prints one JSON line, exits `0` or `1`, and never prints the secret | the same file |
| `desktop.launch` fills and reads the macOS fixture app, then quits it | `packages/sdk-ts/src/library.macos.test.ts` (run locally on a Mac: `pnpm --filter @taskwright/sdk test:macos`) |
| A block that throws still closes the app; custom secret stores and drivers | `packages/sdk-ts/src/library.test.ts` |
