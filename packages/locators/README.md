# @taskwright/locators

The Taskwright locator layer. It parses selectors such as `role=button[name='Save']` and matches them against a driver's `UiNode` snapshot. It then acts through a `Locator`, which waits until the element is actionable and fails clearly:

- `StrictModeViolationError` when a selector matches more than one element;
- `LocatorTimeoutError` when it matches none in time.

```ts
import { createLocator } from "@taskwright/locators";

const save = createLocator(driver, targetId, "role=button[name='Save']");
await save.click();
```

The same locators work for every driver (web, desktop, vision), because each driver returns the same `UiNode` tree (see `@taskwright/protocol`).

Licence: Apache-2.0.
