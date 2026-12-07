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

_Pending the first CI run._

## Decision

_Pending the results._
