---
title: "Core concepts"
---

# Core concepts

Six ideas explain how Ottie works. Each page is short, with the code you need.

| Concept | In one sentence |
| --- | --- |
| [Flows and steps](./flows-and-steps.md) | A flow is a function with typed input; each `ctx.step` is journaled, so a run survives a crash without repeating a step. |
| [Pages, apps and locators](./targets-and-locators.md) | `ctx.web.open()` and `ctx.desktop.launch()` give targets; locators find elements by id, role, name or text, and wait for them. |
| [Secrets](./secrets.md) | Flows hold references; the driver types the value, and it is masked in everything Ottie records. |
| [Healing and lockfiles](./healing.md) | Ottie records each element's fingerprints, finds an element again when its selector breaks, and uses a heal only when the step's post-condition holds. |
| [Runs and traces](./runs-and-traces.md) | Every run has an identity, events and a model-call count; a trace shows what happened on screen, step by step. |
| [Plugins and configuration](./plugins-and-configuration.md) | Drivers, secrets, activity packs and model providers are plugins, listed in `ottie.config.json`, with environment profiles. |

```mermaid
flowchart TB
  F["Flow: workflow({ id, input, run })"] --> S1["ctx.step('open')"] --> S2["ctx.step('submit')"] --> S3["ctx.step('read result')"]
  S2 -. "journaled" .-> J[("Journal<br/>.ottie/journal.db")]
  S2 -- "locator + action" --> D["Driver: web or desktop"]
  D -. "fingerprints" .-> L["Lockfile<br/>submit-invoice.lock.json"]
  S2 -. "events" .-> T["Run events and trace"]
