# @ottie-ai/provider-java

Drives Java Swing and AWT apps through a small agent that Ottie loads into the apps it launches (ADR-006 §12), on Linux, Windows and macOS, for apps on Java 8 or later. The package holds the driver and the agent jar it loads (`dist/ottie-java-agent.jar`, with its SHA-256).

```bash
npm install @ottie-ai/sdk @ottie-ai/provider-java
```

```ts
const app = await ctx.desktop.launch("/opt/billing/billing.jar", {
  driverId: "provider-java",
  driverOptions: { javaHome: "/usr/lib/jvm/temurin-8" },
});
await app.locator("id=invoiceNumber").fill("INV-7");
```

The app can be a jar, a main class (`driverOptions: { mainClass, classPath }`) or a native launcher such as a jpackage executable. The guide, [Automate a Java app](../../docs/guides/java.md), covers launching, apps that bring their own runtime, and what the agent can see.

## The driver

- `createPlugin()` registers the driver as `provider-java` (add `"@ottie-ai/provider-java"` to `ottie.config.json`), and `createJavaProvider(options)` creates it directly. The options are `secretResolver`, `javaHome`, `agentJar` and `callTimeoutMs`.
- Snapshots map Java accessible roles to Ottie's canonical roles, with bounds relative to the window. A component's Swing name (`getName()`) becomes its `automationId`, so `id=` finds it. A password field's value is never in a snapshot.
- When a modal dialog is open, the snapshot is of the dialog.
- `click` on a table cell, tree node or tab selects it. `select` chooses a combo box option by its text, and `check` toggles only when needed. The custom actions are `expand`, `selectItem` and `choose`.
- `fill` with a secret resolves it at that moment, and that field is masked in screenshots taken with `redactSensitive`.
- Coordinate actions are not supported: everything goes through accessibility, so the driver never moves the mouse or takes focus.
- Agent errors map to action errors. `STALE_REF` and `TIMEOUT` are retryable. Errors such as `NOT_EDITABLE` and `NO_OPTION` become `ELEMENT_NOT_ACTIONABLE`.

## How it works

- Ottie listens on `127.0.0.1` on a random port and starts the app with `-javaagent:ottie-java-agent.jar=connect=127.0.0.1:<port>`. For an app with a native launcher it puts the same in `JAVA_TOOL_OPTIONS`.
- The one-time token travels in `OTTIE_JAVA_AGENT_TOKEN`, so it is not in the process list.
- The agent connects out, sends a hello (`protocol: 1`, the agent version, the Java version) with the token, and then answers newline-delimited JSON requests.
- The agent loads no code and writes nothing to disk. It never logs field values, never returns a password field's text, and accepts only a literal loopback address. If it fails, the app still starts (threat model T9).
- Requires Java 8 or later. A runtime without the `java.instrument` module cannot load any agent.

## Protocol 1

Requests are `{"id", "method", "params"}`. Responses are `{"id", "result"}` or `{"id", "error": {"code", "message"}}`.

| Method       | Params                         | Result                                                                                                                                                                                                                                 |
| ------------ | ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `windows`    |                                | Visible windows: `id`, `title`, `modal`, `focused`, `className`, `bounds`                                                                                                                                                              |
| `snapshot`   | `window`                       | The window's tree. Each node has `ref`, `role`, `name`, `description`, `value` (`null` and `masked: true` for password fields), `states`, `bounds`, `actions`, `editable`, `selectable`, `componentName` (`getName()`) and `className` |
| `read`       | `ref`                          | One node, without children                                                                                                                                                                                                             |
| `click`      | `ref`                          | Runs the first accessible action (press, toggle, expand)                                                                                                                                                                               |
| `fill`       | `ref`, `text`                  | Replaces the text of an editable element                                                                                                                                                                                               |
| `select`     | `ref`                          | Selects the element in its parent (table cell, list item, tree node, tab)                                                                                                                                                              |
| `expand`     | `ref`                          | Expands a collapsed tree node                                                                                                                                                                                                          |
| `choose`     | `ref`, `option`                | Chooses a combo box or list option by its text                                                                                                                                                                                         |
| `wait`       | `title` or `gone`, `timeoutMs` | Waits for a window with that title to show, or for the window `gone` to close                                                                                                                                                          |
| `screenshot` | `window`                       | `png` (base64), painted by the app itself                                                                                                                                                                                              |

A ref is `<window id>/<child index>/...#<identity>` and is resolved again on every call. The identity is the component's identity hash, so a ref to a component the app has since replaced fails with `STALE_REF` instead of acting on the new one. Error codes: `BAD_REQUEST`, `NO_WINDOW`, `STALE_REF`, `NOT_EDITABLE`, `NO_ACTION`, `NOT_SELECTABLE`, `NO_OPTION`, `TIMEOUT` and `INTERNAL`.

## Building and testing (CI)

The agent and its tests are not part of `pnpm build` or `pnpm test`, so nothing Java runs on a developer's machine unless they ask for it.

- `pnpm test` runs the driver against a fake agent written in Node (`scripts/fake-agent.mjs`), which includes the full provider TCK. No Java is needed.
- CI (`.github/workflows/java-provider.yml`) builds the agent with `node scripts/build-agent.mjs`, which produces `dist/ottie-java-agent.jar` and its SHA-256, and builds the [Swing fixture](../../fixtures/java-swing/build.mjs). Then, under Xvfb on Temurin 8, 11, 17, 21 and 25, it runs:
  - the agent's own end-to-end tests, `node scripts/test-agent.mjs`;
  - the driver's provider TCK and locator checks against the real agent, `OTTIE_JAVA_HOME=<jdk> pnpm test:tck-java` (with `OTTIE_JAVA_LAUNCHER` set to a jpackage launcher, the same tests run through `JAVA_TOOL_OPTIONS`).
- The release workflow builds the jar with Temurin 21 before packing, so it ships in the npm package.
