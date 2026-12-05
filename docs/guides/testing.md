---
title: "Test your flows"
---

# Test your flows

A flow is code, so it is tested like code: in your pull requests, without touching the real system.

::: tip You will learn

- how to test a flow with Node's test runner;
- how to replay a flow against recorded screens, with no browser;
- how to prove a resume never repeats a step.
  :::

## Test against a demo page or a test system

`createLocalRuntime` runs a flow inside your test, with the project's plugins. The project `ottie init` creates has this test:

```ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { createLocalRuntime, newRunId } from "@ottie-ai/sdk";
import submitInvoice from "../flows/submit-invoice.ts";

test("submits the invoice on the demo portal, once", async () => {
  process.env.PORTAL_API_KEY ??= "test-key";
  const runtime = await createLocalRuntime({ journal: ".ottie/test-journal.db" });
  try {
    const runId = newRunId();
    const outcome = await runtime.run(submitInvoice, { invoice: "INV-TEST", amount: 10 }, { runId });
    assert.equal(outcome.status, "completed");
    // Running it again replays the journal: the portal is not submitted a second time.
    const again = await runtime.run(submitInvoice, { invoice: "INV-TEST", amount: 10 }, { runId });
    assert.equal(again.status === "completed" && again.resumed, true);
  } finally {
    await runtime.dispose();
  }
});
```

Point flows at a test system through their input (`portal: …`), never by editing the flow.

## Replay against recorded screens

Record a run once, then test the flow against that recording: no browser, no network, the same result every time.

```bash
ottie run flows/submit-invoice.ts --input-file inputs/invoice.json --trace
ottie test flows/submit-invoice.ts --snapshot .ottie/traces/<run-id> --input-file inputs/invoice.json --json
```

`--snapshot` takes a trace folder, or a JSON file with one accessibility tree or a sequence of screens (`{ "screens": [...] }`). `--expect '{…}'` compares the result.

A replay checks that the flow's selectors and logic still fit the recorded screens. It cannot tell you that the real application still looks like them: keep a scheduled run against a test system for that.

## Run test files

```bash
ottie test test/ --json
```

runs test files or folders with Vitest from the nearest package. Projects that use `node:test`, like the one `ottie init` creates, run `npm test`.

## In CI

Commit the lockfile (`<flow>.lock.json`) and the recordings you test against. Do not commit `.ottie/`: it holds your journal. Use test secrets from your CI's secret store, passed as environment variables.

## Next

- [Fix a broken selector](./debugging.md)
- [Run in production](./production.md)
