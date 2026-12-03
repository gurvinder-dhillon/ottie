# @taskwright/trace

Trace bundles for Taskwright runs (PH1-T09): a portable, secret-masked folder per run. It holds the run's events with code locations, the UI tree and tree diff after each step, screenshots, and network metadata.

The SDK writes bundles when tracing is on (`createRuntime({ trace: { dir } })` or `taskwright run --trace`). This package holds the format:

- `TraceBundleWriter` writes a bundle; every text file goes through the run's secret masker.
- `readTraceBundle(dir)` reads one, and `readTreeDiff` reads a step's diff.
- `diffTrees(before, after)` compares UI trees by a stable path of role, automation id and name.
- `scrubUrl(url)` keeps the origin, the path and the query parameter names, never their values.
- `writeTraceViewer(dir)` writes the bundle's self-contained viewer page, `index.html` (PH1-T10). The writer also refreshes it when each attempt ends.

The format and what is never written (secrets, unredacted screenshots, request contents) are in [Trace Bundle Format](../../docs/reference/trace-bundle.md).

Licence: Apache-2.0.
