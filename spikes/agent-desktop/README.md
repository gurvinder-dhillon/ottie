# Spike G-S01: agent-desktop as the default desktop driver

**Question:** can [`vercel-labs/agent-desktop`](https://github.com/vercel-labs/agent-desktop) be Taskwright's default desktop driver behind the `DriverProvider` contract (ADR-001), driven from Node?

**Status:** done. macOS ran locally; Windows ran once in the single budgeted CI run shared with G-S03 ([run 46809093332](https://github.com/gurvinder-dhillon/taskwright/actions/runs/46809093332)).

## Run it

```bash
cd spikes/agent-desktop
npm ci               # installs the pinned agent-desktop 1.4.0 from the lockfile
npm run spike        # writes results/darwin.json, exit code 0 only if every check passes
node spike.mjs --discover   # also dumps trimmed trees of the spike's own apps
node spike-windows.mjs      # Windows: needs the fixture running first (see `.github/workflows/gate-windows.yml` in git history, removed in PH0-T19)
```

macOS needs **Accessibility** permission for the app that launches the script (Terminal, or Claude.app when run from Claude). `npx agent-desktop status` shows the state. Screen Recording is not needed.

Safety: the script only touches apps it launches itself. `launch --no-attach` refuses to attach to an instance you already have open, and every app the script starts is closed in a `finally` block. Raw snapshots are never written; results contain only trimmed trees of TextEdit and Calculator started by the spike. The Windows script targets windows only by id (never by app name, which on a runner could match its own shell); its fixture (`fixtures/winforms.ps1`) closes itself after 5 minutes.

## Results (macOS 26.7.2, Apple Silicon, Node 26, agent-desktop 1.4.0)

11 of 11 checks passed in every run: 4 runs while iterating, then 4 more with the final script (`results/darwin.json` has the full detail of the last run, `results/darwin-repeat.json` summarises 3 consecutive runs). Nothing was left running and no temp files were left behind.

| Check                                                                   | Result                                                                                      |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Launch a fresh app and get a ready window                               | pass (TextEdit with a temp document, Calculator)                                            |
| Snapshot returns a tree with refs                                       | pass (TextEdit 8 refs, Calculator 26 refs)                                                  |
| Find the document text area by role                                     | pass, but its role is `textfield` (not `textarea`): role normalisation belongs in our TCK   |
| `set-value` then `get` returns the same text, headless                  | pass                                                                                        |
| A fresh snapshot independently shows the new text                       | pass                                                                                        |
| Find Calculator buttons by role and accessible name                     | pass (`2`, `Add`, `3`, `Equals`)                                                            |
| Headless clicks 2 + 3 = and the display reads 5                         | pass; the display text carries invisible left-to-right marks (`‎5`) that must be normalised |
| A headless click on a background app leaves the frontmost app unchanged | pass; `launch` did not take focus either                                                    |

### Latency (median of 10 after warm-up, ms)

| Operation                                            | Median | Max |
| ---------------------------------------------------- | ------ | --- |
| Process start only (`version`)                       | 6      | 10  |
| `snapshot -i` (Calculator, 26 refs)                  | 170    | 197 |
| `snapshot -i` (TextEdit document)                    | 164    | 189 |
| `snapshot --skeleton -i`                             | 171    | 178 |
| `find` one button by role + name                     | 169    | 181 |
| `click` a ref (includes ref resolution and delivery) | 432    | 442 |
| `get` a property                                     | 57     | 66  |
| **First** snapshot right after launching an app      | ~2,300 | —   |

## Findings

1. **Works on macOS, headless, from Node.** Every interaction a Phase 0 flow needs (launch, observe, find by role and name, set a value, click, read back, close) worked without taking focus.
2. **Binding: use the CLI, not the C library.** Starting a process costs about 6 ms, around 3–4% of a warm snapshot, so the CLI's JSON envelopes (versioned, currently `2.7`) are good enough. The C library is not in the npm package (only in GitHub release archives) and would add ABI pinning and packaging work for negligible gain. To remove even the 6 ms later, `agent-desktop mcp` keeps one long-lived process over stdio, which fits our stdio plugin host (ADR-003).
3. **Refs persist while the element persists.** A ref taken before `set-value` still resolved afterwards. Our locator engine must still re-resolve from the lockfile on `STALE_REF` / `AMBIGUOUS_TARGET`.
4. **Cold start is the slow part.** The first snapshot after launching an app takes about 2.3 s; afterwards about 165–170 ms. Flows should launch once per run, and the TCK should measure warm and cold separately.
5. **`click` is the slowest warm action (~430 ms).** Acceptable next to real UI latency, but worth watching; there is no settle flag to tune.
6. **Normalisation work for us:** platform role names (`textfield` for a multi-line text area) and invisible bidi marks in text values. Both belong in the Provider TCK.
7. **Gotchas found by the spike itself:**
   - `wait --window` blocks until a window _appears_, so it times out for a window that already exists. Use `launch`'s `data.window` instead.
   - Cleanup has to live in `finally`: an early version of the spike leaked a Calculator twice, and left temp folders behind. This is the leak-free disposal rule from ADR-003, and the Provider TCK's disposal test must cover it.
8. **Install:** npm 11 blocks dependency install scripts by default, but the package still works because platform binaries (4–8 MB each, with SHA-256 files) are bundled; the postinstall script only downloads from GitHub Releases, with checksum verification, if a bundled binary is missing or fails its checksum. One npm package for all platforms is about 33 MB unpacked. Useful input for G-S03.

## Project health (2026-12-01)

- 52 releases since the repository was created in February 2026; v1.0.0 on 2026-10-28, v1.4.0 on 2026-12-01 (roughly weekly).
- Apache-2.0, about 27.7k stars.
- Concentrated: 7 human contributors, one with 279 commits, the next with 22. Same bus-factor risk as noted in the roadmap; the `DriverProvider` contract and TCK keep it swappable.

## Results (Windows Server 2025, 10.0.26100, x64, agent-desktop 1.4.0)

14 of 14 checks passed in the single CI run (`results/win32.json`). No Accessibility grant is needed on Windows (`status` reports it granted, the others not required).

| Check                                                                                                              | Result                                                                                            |
| ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| Launch Notepad and get a ready window                                                                              | pass                                                                                              |
| Snapshot returns refs; text area found by role                                                                     | pass (17 refs; Notepad's edit box is reported as `textfield`, the same role as TextEdit on macOS) |
| `set-value` then `get`, and a fresh snapshot shows the text, headless                                              | pass                                                                                              |
| WinForms fixture found by window title; Vendor text box by accessible name; Post and Exit buttons by role and name | pass                                                                                              |
| `set-value` on Vendor, headless click on Post, status reads `Posted: ACME` in a fresh snapshot                     | pass ([screenshot](results/win32-fixture.png))                                                    |
| Exit button closes the window                                                                                      | pass                                                                                              |

Latency (median of 10, ms): process start 20, snapshot of the fixture window 128, `get` 127, `click` 455. The first snapshot after a window appears took 244–313 ms: no multi-second cold start as on macOS.

Not covered by this run: whether headless actions leave the foreground window alone on Windows (the runner has no user at the screen), and unattended sessions (locked screen, RDP), which are PH3-T07.

## Decision

agent-desktop is **viable as the default desktop driver on macOS and Windows**, driven through its CLI from Node. PH0-T08 (macOS) and PH1-T05 (Windows) build on it. ADR-001 stays as is. agent-desktop already normalises roles across platforms (`textfield` for TextEdit and Notepad); the Provider TCK still checks it.
