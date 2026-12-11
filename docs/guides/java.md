---
title: "Automate a Java app"
---

# Automate a Java app

Ottie drives Java Swing and AWT apps through a small agent that it loads into the apps it launches. The agent reads and acts through the app's own accessibility objects, on the app's event thread. It works the same on Linux, Windows and macOS, and the app can run on any Java from 8 onwards.

::: tip You will learn

- how to launch a Java app, from a jar, a main class or the app's own launcher;
- what to do when an app brings its own Java runtime;
- what the agent can and cannot see.
  :::

## Set up

```bash
npm install @ottie-ai/sdk @ottie-ai/provider-java
ottie doctor
```

The package ships the agent jar (`ottie-java-agent.jar`) and its SHA-256. `ottie doctor` lists the Java runtimes it finds from `JAVA_HOME` and the `PATH`. It reads their `release` files and never starts Java.

Add the driver to `ottie.config.json`:

```json
{ "plugins": ["@ottie-ai/secrets-env", "@ottie-ai/provider-java"] }
```

`createLocalRuntime()` also loads it on first use, when a launch asks for it.

## A Java flow

Pass `driverId: "provider-java"` to `desktop.launch` (`ctx.desktop.launch` in the `workflow({ run(ctx) })` form). Anything only the Java driver understands goes in `driverOptions`.

```ts
import { desktop, secret, step, workflow, z } from "@ottie-ai/sdk";
import type { DesktopApp } from "@ottie-ai/sdk";

const Invoice = z.object({ invoice: z.string(), amount: z.string() });
type Invoice = z.output<typeof Invoice>;

const submitInvoice = step(
  "submit-invoice",
  async (app: DesktopApp, input: Invoice) => {
    await app.locator("id=invoiceNumber").fill(input.invoice); // the Swing component's name
    await app.locator("role=textbox[name='Amount']").fill(input.amount); // its label
    await app.locator("id=apiSecret").fill(secret("BILLING_API_SECRET"));
    await app.locator("role=combobox[name='Currency']").select("USD");
    await app.locator("role=checkbox[name='Urgent']").check();
    await app.locator("role=button[name='Submit Invoice']").click();
    return app.locator("id=status").textContent();
  },
  { retry: "never" },
);

export default workflow(
  "billing.submit-invoice",
  async (input) => {
    const app = await desktop.launch("/opt/billing/billing.jar", {
      driverId: "provider-java",
      driverOptions: { javaHome: "/usr/lib/jvm/temurin-8", jvmArgs: ["-Xmx512m"] },
    });
    return submitInvoice(app, input);
  },
  { input: Invoice },
);
```

- `id=` matches a component's Swing name (`setName`), which survives label and layout changes.
- `role=` and `name=` use the same roles as web and native desktop: `textbox`, `button`, `checkbox`, `combobox`, `table`, `cell`, `tree`, `treeitem`, `tab`, `menuitem` and `dialog`.
- Clicking a table cell, a tree node or a tab selects it. When a modal dialog opens, the next snapshot is of the dialog.

## How to launch the app

| The app is…                   | Launch it with                                                                     |
| ----------------------------- | ---------------------------------------------------------------------------------- |
| a jar                         | `launch("/apps/app.jar", { driverId: "provider-java" })`                           |
| a main class on a class path  | `driverOptions: { mainClass: "com.acme.Main", classPath: ["lib/a.jar", "lib/b.jar"] }` |
| a native launcher (jpackage, launch4j, a `.exe` or a script) | `launch("/opt/Billing/bin/Billing", { driverId: "provider-java" })` |

For a jar or a main class, Ottie runs `java -javaagent:…` with `javaHome` (default `JAVA_HOME`, else `java` on the `PATH`). A native launcher starts its own Java, so Ottie passes the agent in `JAVA_TOOL_OPTIONS`, which every Java from 8 onwards reads.

**When the app brings its own runtime.** The agent runs on whatever Java the app uses, so you do not need to match versions. A runtime trimmed with jlink or jpackage must include the `java.instrument` module, or Java refuses every agent at startup. Ottie reports that with the fix: rebuild the runtime with `--add-modules java.instrument`, or run the app's jar with a full JDK or JRE through `javaHome`.

## Write the flow with a coding agent

A coding agent looks at the app and tries a step the same way as on a web page, with the [MCP server](../agents/mcp.md) or [`ottie snapshot` and `ottie try`](../reference/cli.md#ottie-snapshot). Name the app with the `java:` prefix, so it goes to the Java driver, and allow exactly that entry in `ottie.config.json`:

```json
{
  "plugins": ["@ottie-ai/secrets-env", "@ottie-ai/provider-java"],
  "authoring": { "allowApps": ["java:dist/billing.jar"] }
}
```

```bash
ottie snapshot --app java:dist/billing.jar --skeleton
ottie try --action fill --selector id=invoiceNumber --value INV-1
```

The entry without the prefix allows the OS driver only, so it does not open the app through the Java driver. Without the Java plugin, the command says which plugin to add.

## What the agent does

- Ottie listens on `127.0.0.1` on a random port before it starts the app. The agent connects out with a one-time token from the environment, so the app never opens a port and the token is not in the process list.
- The agent never returns a password field's text and never logs field values. Secrets are resolved at the moment they are typed and are masked in screenshots.
- It acts through accessibility actions on the app's event thread, so it **does not move your mouse or take focus**, and it works under Xvfb on a Linux server.
- It loads no code and writes nothing to disk. If it fails to start, the app still starts, and Ottie reports why.
- Ottie only drives apps it launched, and closes them when the run ends.

Only Swing and AWT are supported. JavaFX and SWT apps are not, yet.

## Next

- [Automate a native desktop app](./desktop.md)
- [Manage secrets](./secrets.md)
- [The Java driver's protocol](https://github.com/gurvinder-dhillon/ottie/tree/main/plugins/provider-java#protocol-1)
