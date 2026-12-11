---
title: "Automate a desktop app"
---

# Automate a desktop app

Ottie drives native applications through the operating system's accessibility APIs, with the same locators as the web. It works on **macOS**, **Windows** (Win32, WinForms, WPF, UWP and Electron apps over UI Automation) and **Linux** (GTK, Qt and Electron apps over AT-SPI). Java Swing and AWT apps work on every OS through the Java driver: see [Automate a Java app](./java.md).

::: tip You will learn

- what macOS, Windows and Linux need;
- how to launch an app and write steps for it;
- what Ottie will never do to apps you have open.
  :::

## Set up

```bash
npm install @ottie-ai/sdk @ottie-ai/provider-agent-desktop
ottie doctor
```

- **macOS** asks for the **Accessibility** permission for the app that runs Ottie (your terminal, editor or agent), in System Settings → Privacy & Security. **Screen Recording** is needed only for screenshots. `ottie doctor` checks both.
- **Windows** (10 version 1809 or later, or Server 2019) needs no permission: UI Automation answers in your signed-in desktop session. Run Ottie in that session, not as a service, and not elevated unless the app is (an elevated app can be read but not driven from a normal terminal).
- **Linux** (Ubuntu 24.04 or later, X11 or Wayland) needs the accessibility bus, `at-spi2-core`, which desktop distributions run already. Run Ottie from a terminal inside your desktop session, so it shares the session's display and bus; an SSH shell or a container without a bus sees no apps. Qt apps need `QT_ACCESSIBILITY=1` and Chromium needs `--force-renderer-accessibility` when launched; GTK and Electron need nothing. `ottie doctor` checks that the bus answers.

Add the driver to `ottie.config.json`:

```json
{ "plugins": ["@ottie-ai/secrets-env", "@ottie-ai/provider-agent-desktop"] }
```

## A desktop flow

```ts
import { desktop, step, workflow, z } from "@ottie-ai/sdk";
import type { DesktopApp } from "@ottie-ai/sdk";

const Order = z.object({ customer: z.string(), total: z.number() });
type Order = z.output<typeof Order>;

const enterOrder = step(
  "enter-order",
  async (app: DesktopApp, order: Order) => {
    await app.locator("role=textbox[name='Customer']").fill(order.customer);
    await app.locator("role=textbox[name='Total']").fill(order.total.toFixed(2));
    await app.locator("role=button[name='Save']").click();
    await app.locator("id=order-number").waitFor();
    return app.locator("id=order-number").textContent();
  },
  { retry: "never" },
);

export default workflow(
  "erp.enter-order",
  async (input) => {
    const app = await desktop.launch("com.example.ERP"); // macOS: an app name or bundle id; Windows: a program, path or AppUserModelID; Linux: a program, path or desktop id
    return enterOrder(app, input);
  },
  { input: Order },
);
```

`desktop.launch` inside a run uses the run's desktop driver (`ctx.desktop.launch` in the `workflow({ run(ctx) })` form is the same call).

To find roles and names, snapshot the app through the [MCP server](../agents/mcp.md) (`snapshot` with `app`), which your coding agent does for you.

## What Ottie does to your apps

- It **launches its own instance** and never attaches to a window you have open.
- It **closes what it launched** when the run ends, even after a failure.
- Reading and clicking use accessibility actions in the background: they **do not move your mouse or take focus**.
- Double-clicks, right-clicks, hover and clicks at a point need real mouse input. They are refused unless the driver is created with `headed: true`, which takes over the pointer while it acts.

## Hybrid flows

One flow can use both: read an order from a web portal with `web.open`, then type it into the desktop ERP with `desktop.launch`. Each step is journaled, so a crash between them does not enter the order twice.

## Next

- [Automate a Java app](./java.md)
- [Fix a broken selector](./debugging.md)
- [Run in production](./production.md)
