# G-S07 spike: a Java agent inside the app as the Swing/AWT driver

Issue: [#210](https://github.com/gurvinder-dhillon/ottie/issues/210). Feeds PH2-T05 ([#71](https://github.com/gurvinder-dhillon/ottie/issues/71)).

## Question

Can Ottie drive Java Swing/AWT apps with a small agent loaded into the app's own JVM, instead of a Windows-only Java Access Bridge sidecar? It has to work on Java 8 to 25, through a native launcher, with no OS input, and inside the threat model.

## How it works

```
Ottie (Node)                                 the app's JVM
  listens on 127.0.0.1:<random port>  <───   ottie-java-agent.jar connects out, presents the token,
  checks the one-time token                  then answers newline-delimited JSON requests on Swing's
  sends snapshot / fill / click / ...  ───>  event thread, through the accessibility API
```

- Ottie launches the app with `-javaagent:ottie-java-agent.jar=connect=127.0.0.1:<port>`, or puts the same in `JAVA_TOOL_OPTIONS` for apps started by a native launcher.
- The one-time token travels in the `OTTIE_JAVA_AGENT_TOKEN` environment variable, so it is not in the process list.
- The app never listens on a socket. The agent refuses any address that isn't a literal loopback address, writes nothing to disk, never logs field values and never returns a password field's text. If anything goes wrong it reports it on stderr and the app starts anyway.
- Reads run on the event thread with a timeout. Actions are queued, and the agent then waits for the event thread to go idle, so a click that opens a modal dialog returns while the dialog is open.
- Screenshots are painted by the app itself (`Window.printAll`), so they can only contain the app's own pixels.

| Path                        | What it is                                                                                                     |
| --------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `agent/src/`                | The agent: Java 8 bytecode, no dependencies (`Agent`, `Tree`, `Actions`, `Edt`, `Json`)                        |
| `app/src/SwingFixture.java` | The fixture: text fields, a password field, buttons, a table with a custom renderer, a tree, a modal dialog    |
| `build.mjs`                 | `javac --release 8`, the jars, and with `--jpackage` two app images (default runtime, and `java.desktop` only) |
| `run.mjs`                   | The harness: launches, drives and checks the fixture, and writes `results/<label>.json`                        |

## How to run

**In CI only.** Nothing Java runs on the maintainer's Mac. `.github/workflows/java-agent-spike.yml` runs on pull requests that touch this folder:

- On ubuntu under Xvfb, Temurin 8, 11, 17, 21 and 25 in one job.
- `JAVA_TOOL_OPTIONS` injection into two jpackage launchers.
- A by-hand Windows job (32-bit Java 8, 64-bit Java 21, a jpackage `.exe`), run only with the maintainer's approval.

Each run writes `results/<label>.json`, uploads the results and screenshots of the fixture's own window as an artifact, and puts a table in the job summary.

## Results

From the CI run on [#211](https://github.com/gurvinder-dhillon/ottie/pull/211) ([run 47924337733](https://github.com/gurvinder-dhillon/ottie/actions/runs/47924337733)), ubuntu under Xvfb. Every check passed. The JSON for each run is in `results/`.

| Run                                    | Java      | Checks                       | Snapshot (56 nodes) | Fill  | Click | Click opening a modal | Screenshot |
| -------------------------------------- | --------- | ---------------------------- | ------------------- | ----- | ----- | --------------------- | ---------- |
| `linux-temurin-8`                      | 1.8.0_514 | 20/20                        | 47 ms               | 7 ms  | 73 ms | 79 ms                 | 93 ms      |
| `linux-temurin-11`                     | 11.0.33.1 | 20/20                        | 85 ms               | 64 ms | 73 ms | 87 ms                 | 293 ms     |
| `linux-temurin-17`                     | 17.0.21.1 | 20/20                        | 99 ms               | 12 ms | 74 ms | 91 ms                 | 159 ms     |
| `linux-temurin-21`                     | 21.0.13.1 | 20/20                        | 97 ms               | 9 ms  | 73 ms | 83 ms                 | 170 ms     |
| `linux-temurin-25`                     | 25.0.5.1  | 20/20                        | 153 ms              | 7 ms  | 73 ms | 94 ms                 | 181 ms     |
| `linux-jpackage` (`JAVA_TOOL_OPTIONS`) | 21.0.13.1 | 17/17                        | 92 ms               | 7 ms  | 74 ms | 82 ms                 | 69 ms      |
| `linux-jpackage-no-instrument`         |           | 1/1 (expected start failure) |                     |       |       |                       |            |

The click times include the about 70 ms that `JButton.doClick` holds the button pressed. Findings:

- **The accessibility API is enough for standard Swing.** Fill (`AccessibleEditableText`), click (`AccessibleAction`), table and tree selection (`AccessibleSelection`) and expanding a node worked unchanged on every JDK. A custom renderer's text became the cell's name. No Swing-specific code was needed.
- **Modal dialogs don't block.** A click that opens a modal dialog returned in under 100 ms. The dialog was listed, driven and closed, and the app carried on.
- **Safety held on every JDK.** A password field's text was never returned. The secret was absent from the app's output, the agent logged only fixed messages, and nothing was written to the working folder or home. The agent refused a non-loopback address and stayed idle without a token. Ottie refused a wrong token, and the app kept running in all three cases.
- **A runtime without `java.instrument` won't start with an agent.** A jpackage image built with only `java.desktop` exits at JVM startup with "Module java.instrument may be missing from runtime image". The default jpackage runtime includes the module. Ottie must detect this and tell the user how to fix it (rebuild the runtime with `--add-modules java.instrument`).
- **Windows** is left to PH2-T05. The single budgeted Windows run is better spent on the real provider and its TCK (32-bit Java 8, 64-bit Java 21, a jpackage `.exe`) than on this spike. The by-hand job in the workflow is the starting point.

## Decision

**Go.** PH2-T05 builds `legacy.java` as a Java agent inside the app, recorded in ADR-006 section 12 and threat model T9. A Java Access Bridge sidecar becomes optional, for apps Ottie cannot launch. This spike is deleted in the PR that lands the provider, and its harness checks become the provider's tests.
