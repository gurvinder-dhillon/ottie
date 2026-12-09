---
title: "Pages, apps and locators"
---

# Pages, apps and locators

A **target** is something a flow automates: a web page or a desktop app. A **locator** finds an element on a target and acts on it. The same locator syntax works for both.

## Web pages

```ts
const page = await web.open("https://portal.example.com/invoices/new"); // ctx.web.open in the run(ctx) form
await page.locator("id=invoice-number").fill("INV-1");
await page.locator("role=button[name='Submit']").click();
await page.goto("https://portal.example.com/invoices");
```

Inside a running flow, `web.open` and `desktop.launch` use the run's drivers: the page or app is traced and closed when the run ends. Outside a run they work on their own ([library mode](../guides/library-mode.md)).

Pages run in Chromium through [Playwright](https://playwright.dev). Existing Playwright code works inside a step: `page.playwright()` returns the Playwright `Page` (see [From Playwright to Ottie](../guides/from-playwright.md)).

## Desktop apps

```ts
const app = await desktop.launch("com.example.Invoices"); // bundle id or app name
await app.locator("role=textbox[name='Invoice Number']").fill("INV-1");
await app.locator("role=button[name='Post']").click();
```

Desktop apps are driven through the operating system's accessibility APIs (macOS today; Windows and Linux are next).

- **Only apps the flow launched:** Ottie never attaches to an app that was already open.
- **Background by default:** clicks and typing go through accessibility actions, without moving your mouse or taking focus.
- **macOS permission:** the app that runs Ottie needs Accessibility (System Settings > Privacy & Security > Accessibility); `ottie doctor` checks it.

Everything a flow opened or launched is closed when the run ends.

## Selectors

| Selector | Finds | Example |
| --- | --- | --- |
| `id=…` | the element's id (`data-testid` or `id` on the web; the accessibility identifier on the desktop) | `id=invoice-number` |
| `role=…[name='…']` | an element by role and accessible name, the most robust choice | `role=button[name='Submit invoice']` |
| `name=…` | by accessible name | `name=Amount` |
| `text=…` | by visible text | `text=Invoice submitted` |
| `… >> …` | inside the previous match | `role=dialog >> role=button[name='OK']` |

Roles are the same everywhere: `button`, `textbox`, `checkbox`, `radio`, `combobox`, `link`, `menuitem`, `tab`, `table`, `row`, `cell`, `text`, `dialog`, `window` and more.

## Actions and reads

```ts
const amount = page.locator("id=amount");
await amount.fill("250.00");            // also: type, press, select, check, hover, focus, click
await amount.waitFor({ state: "visible" });
const text = await page.locator("id=status").textContent();
const n = await page.locator("role=row").count();
```

- **Auto-waiting:** every action waits until the element exists and can be acted on, up to a timeout (`{ timeoutMs }`).
- **Strict:** an action fails if the selector matches more than one element. Narrow it, or chain it with `>>`.
- **Actions throw:** a failed action raises `ActionFailedError`, so a flow never carries on after a click that did not happen.

## When there is no accessibility tree

For remote desktops, canvas apps and other UIs that expose nothing to accessibility APIs, targets also take screenshots and act at coordinates:

```ts
const png = await page.screenshot({ region: { x: 0, y: 0, w: 600, h: 400 }, mask: [page.locator("id=card")] });
await page.clickAt(320, 210);
await page.typeAt(320, 260, secret("PIN"));
```

Fields a secret was typed into are always hidden in screenshots. On the desktop, coordinate actions are physical input, so they need the driver's explicit `headed` opt-in. Prefer locators wherever they work.

## Next

- [Secrets](./secrets.md): typing passwords and keys safely.
- [Healing and lockfiles](./healing.md): what happens when a selector stops matching.
