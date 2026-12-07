# @ottie-ai/provider-java

Drives Java Swing and AWT apps through a small agent that Ottie loads into the apps it launches (ADR-006 §12). Private for now: this package holds the agent (PH2-T10), and the driver plugin that uses it lands in PH2-T11 ([#213](https://github.com/gurvinder-dhillon/ottie/issues/213)).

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

A ref is `<window id>/<child index>/...` and is resolved again on every call. Error codes: `BAD_REQUEST`, `NO_WINDOW`, `STALE_REF`, `NOT_EDITABLE`, `NO_ACTION`, `NOT_SELECTABLE`, `NO_OPTION`, `TIMEOUT` and `INTERNAL`.

## Building and testing (CI)

The agent is not part of `pnpm build`, so nothing Java runs on a developer's machine unless they ask for it. CI (`.github/workflows/java-provider.yml`) builds it with `node scripts/build-agent.mjs`, which produces `dist/ottie-java-agent.jar` and its SHA-256. It also builds the [Swing fixture](../../fixtures/java-swing/build.mjs), then runs `node scripts/test-agent.mjs` under Xvfb on Temurin 8, 11, 17, 21 and 25.
