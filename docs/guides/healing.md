---
title: "Make flows survive UI changes"
---

# Make flows survive UI changes

Screens change. This guide makes a flow heal a broken selector, without a model call and without surprises. How healing decides is in [Healing and lockfiles](../concepts/healing.md).

## 1. Give state-changing steps a post-condition

A heal is used only in a step that can check its own outcome:

```ts
import { step, web, workflow, z } from "@ottie-ai/sdk";
import type { WebPage } from "@ottie-ai/sdk";

const saveContact = step(
  "save-contact",
  async (page: WebPage, name: string) => {
    await page.locator("id=contact-name").fill(name);
    await page.locator("role=button[name='Save']").click();
    return page.locator("id=saved").textContent();
  },
  { retry: "never", postCondition: (saved, _page, name) => saved.includes(name) },
);

export default workflow("crm.save-contact", async (input) => saveContact(await web.open(input.portal), input.name), {
  input: z.object({ portal: z.string().url(), name: z.string() }),
});
```

Lockfile entries and heals are keyed by the step's name, so keep it stable once the flow has run.

## 2. Record fingerprints

Run once on a screen that works, then commit the lockfile with the flow:

```bash
ottie run flows/save-contact.ts --input-file inputs/contact.json --update-lockfile
git add flows/save-contact.ts flows/save-contact.lock.json
```

Run it again with `--update-lockfile` whenever you change the flow's selectors.

## 3. Watch for heals

Production runs read the lockfile and never write it. A healed run completes, and records which selector broke and what replaced it:

```bash
ottie runs <run-id> --events
```

## 4. Accept or fix

```bash
ottie fix <run-id> --flow flows/save-contact.ts --apply-heals
git diff flows/
```

Review the diff like any change. Better still, update the selector in the code.

## In Python

```python
outcome = runtime.run(save_contact, data, run_id="c-1", lockfile=True)
```

`Lockfile(update=True)`, imported from `ottie`, records fingerprints during development.
