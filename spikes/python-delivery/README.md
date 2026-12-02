# Spike G-S03: how `pip install taskwright` gets the TypeScript kernel

**Question:** the kernel is TypeScript (ADR-001) but Python users must be able to `pip install taskwright` without installing Node. Compare:

- **Option A — bundled:** a single-executable kernel inside per-platform wheels (the Playwright driver pattern).
- **Option B — download on install:** a tiny wheel plus `taskwright install`, which downloads a pinned, checksum-verified kernel binary (the Playwright _browsers_ pattern).

Note on the baseline: Playwright for Python actually does both. It bundles its Node driver in platform wheels (A) and downloads browsers on `playwright install` (B).

**Status:** done on macOS (local), Linux ([CI run](https://github.com/gurvinder-dhillon/taskwright/actions/runs/46806145144)) and Windows (the single budgeted [Windows run](https://github.com/gurvinder-dhillon/taskwright/actions/runs/46809093332), shared with G-S01).

## Run it

```bash
cd spikes/python-delivery
npm ci                                   # pinned Bun 1.4.4
node scripts/fetch.mjs                   # official Node v26.13.0 archives, SHA-256 verified, into .cache/
node scripts/build.mjs                   # Node SEA + Bun executables for macOS, Linux and Windows
python3 -I scripts/build_wheels.py       # option A wheels (per platform) and the option B wheel
python3 -I scripts/e2e.py                # installs each wheel into a fresh venv and calls the kernel
                                         # add --gatekeeper-dialog on macOS to re-test a quarantined copy (shows a dialog)
```

The kernel is a stand-in (`kernel/main.mjs`, JSON-RPC over stdio): what matters for delivery is the embedded runtime, not the kernel's code. The wheel builder and the tests use only the Python standard library. Linux ran in CI (`.github/workflows/spike-g-s03.yml`, `ubuntu-latest`; the workflow was removed in PH0-T19 once G-S03 closed and is in git history).

## Results

### Executable and wheel sizes

|                                   | macOS arm64 | Linux x64   | Windows x64 |
| --------------------------------- | ----------- | ----------- | ----------- |
| Node SEA executable, raw          | 145.7 MB    | 150.7 MB    | 100.2 MB    |
| **Option A wheel, Node SEA**      | **43.8 MB** | **47.0 MB** | **38.6 MB** |
| Bun executable, raw               | 88.7 MB     | 109.1 MB    | 115.3 MB    |
| Option A wheel, Bun               | 40.3 MB     | 51.6 MB     | 54.5 MB     |
| **Option B wheel** (any platform) | 4.7 KB      | 4.7 KB      | 4.7 KB      |

Every option A wheel is well under PyPI's default 100 MB per-file limit; the Linux wheels built natively in CI have the same sizes as those cross-built on the Mac. Bun is smaller raw on macOS but **not** smaller once compressed on Linux and Windows. (`results/executables-*.json`, `results/wheels-*.json`.)

### End-to-end checks

| Check                                                                                | macOS 26 arm64             | Linux (ubuntu-latest)                                                                               | Windows Server 2025                                                                           |
| ------------------------------------------------------------------------------------ | -------------------------- | --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| A (Node, Bun): kernel installed inside the package, executable bit survives pip      | pass                       | pass                                                                                                | pass                                                                                          |
| A (Node, Bun): `hello()` round trip through the bundled kernel                       | pass                       | pass                                                                                                | pass                                                                                          |
| B: before install, `hello` fails with a clear hint                                   | pass                       | pass                                                                                                | pass                                                                                          |
| B: `taskwright install` downloads, verifies SHA-256, caches per version and platform | pass                       | pass                                                                                                | pass                                                                                          |
| B: second install reuses the verified cache                                          | pass                       | pass                                                                                                | pass                                                                                          |
| B: a tampered download is rejected and nothing is cached                             | pass                       | pass                                                                                                | pass                                                                                          |
| B: offline install fails cleanly and points to `TASKWRIGHT_KERNEL`                   | pass                       | pass                                                                                                | pass                                                                                          |
| B: air-gapped install via `TASKWRIGHT_KERNEL`, no network                            | pass                       | pass                                                                                                | pass                                                                                          |
| Platform security checks (below)                                                     | pass (signing, quarantine) | n/a                                                                                                 | pass (Mark of the Web)                                                                        |
| Total                                                                                | **19 / 19**                | **14 / 14** ([run](https://github.com/gurvinder-dhillon/taskwright/actions/runs/46806145144), 73 s) | **17 / 17** ([run](https://github.com/gurvinder-dhillon/taskwright/actions/runs/46809093332)) |

### Start-up (`hello()` in a fresh interpreter)

|                          | macOS first run | macOS later (median) | Linux first run | Linux later (median) | Windows first run | Windows later (median) |
| ------------------------ | --------------- | -------------------- | --------------- | -------------------- | ----------------- | ---------------------- |
| A, Node SEA              | 922 ms          | 21 ms                | 22 ms           | 24 ms                | 585 ms            | 52 ms                  |
| A, Bun                   | 598 ms          | 10 ms                | 16 ms           | 16 ms                | 46 ms             | 40 ms                  |
| B, Node SEA (downloaded) | 863 ms          | 21 ms                | 25 ms           | 23 ms                | 142 ms            | 88 ms                  |

On macOS the first run after install is slow because the OS verifies the large signed binary once; Linux has no such cost; Windows sits in between. (`results/e2e-*.json`.)

### macOS code signing and Gatekeeper

| Situation                                                           | Result                                            |
| ------------------------------------------------------------------- | ------------------------------------------------- |
| Node SEA as built                                                   | **unsigned** (injection removes Node's signature) |
| Unsigned executable launched                                        | **killed at launch** (SIGKILL) on Apple Silicon   |
| Ad-hoc signed (`codesign --sign -`), not quarantined                | runs                                              |
| Bun compile output                                                  | already ad-hoc signed                             |
| Files installed by pip (A) or downloaded by Python's `urllib` (B)   | **no quarantine attribute**                       |
| Ad-hoc signed **and** quarantined (as if downloaded with a browser) | **killed**                                        |
| `spctl --assess` on the ad-hoc signed binary                        | rejected (expected: not notarized)                |

So ad-hoc signing is enough for both options as long as the kernel arrives through pip or our installer. A kernel that a person downloads with a browser (for example a manual air-gapped install) is quarantined and blocked unless it is signed with a Developer ID and notarized.

### Windows: Mark of the Web, SmartScreen and Defender

| Situation                                                                                         | Result                                                                                                           |
| ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Kernel installed by pip (A, Node and Bun) or by `taskwright install` (B)                          | **no Mark of the Web** (`Zone.Identifier` stream absent)                                                         |
| A kernel that does carry the Mark of the Web (as if downloaded with a browser), started from code | runs (SmartScreen checks programs started from Explorer, not from code)                                          |
| Defender detections during the run                                                                | none, **but real-time protection was off on the runner**, so this says nothing about a managed enterprise laptop |

So on Windows, too, pip delivery avoids the "downloaded from the internet" path. What this run could not test: Defender real-time scanning of a large unsigned executable, and enterprise application-control policies (AppLocker, WDAC) that may block unsigned executables outright. Both are answered by Authenticode signing, tracked in PH1-T23.

## Comparison

| Criterion                        | A — bundled                                         | B — download on install                                                                    |
| -------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `pip install` is enough          | **yes**                                             | no: needs `taskwright install` (or auto-install on first use)                              |
| Works offline / air-gapped       | **yes**: wheels can be mirrored like any wheel      | via `TASKWRIGHT_KERNEL` and a manual copy (needs Developer ID signing on macOS, see above) |
| Wheel size                       | 39–55 MB per platform, under the 100 MB limit       | 4.7 KB                                                                                     |
| Supply chain                     | one artifact, pip's own hashes (`--require-hashes`) | a second download channel to secure: pinned SHA-256 in the wheel (tested), plus hosting    |
| Corporate proxies / PyPI mirrors | work as for any wheel                               | the kernel host must be reachable or mirrored separately                                   |
| Release work                     | build one wheel per platform                        | publish binaries + manifest, keep URLs alive                                               |
| macOS signing                    | ad-hoc enough                                       | ad-hoc enough for installer downloads; Developer ID for manual downloads                   |

## Operational consequences of bundling a runtime

**The Gatekeeper dialog seen during the spike.** One macOS check deliberately marks a temporary copy of the kernel as downloaded by a browser (the `com.apple.quarantine` attribute) to see what Gatekeeper does. Gatekeeper refuses to run an ad-hoc signed, quarantined executable and shows a "Not Opened … Move to Trash" dialog. That check is now opt-in (`--gatekeeper-dialog`), since it pops up a window on the developer's screen.

**Will users see it?** Not when they install with pip or `taskwright install`: neither sets the quarantine attribute (tested), so the ad-hoc signed kernel runs. They would see it if they download a kernel binary with a browser, AirDrop or a chat app, for example for a manual air-gapped install. The fix is to sign the macOS kernel with an Apple Developer ID and notarize it in the release pipeline, which also helps enterprises whose device management rejects unsigned code. Tracked in PH1-T23.

**Security updates for the embedded Node.** Yes: bundling Node means we own its patching, as Playwright, Electron apps and every single-executable tool do. Option B does not avoid this (it still ships Node). What it takes, tracked in PH1-T23:

- Bundle an LTS line of Node and release a patched build within a stated window after each Node security release; a scheduled check flags when the bundled version has a published security release.
- Pin and record the exact Node version in each release.
- Let enterprises that patch Node themselves run a kernel built on their own managed Node via `TASKWRIGHT_KERNEL`.

**Enterprise scanners.** Scanners (Trivy, Grype, Snyk, Defender and others) will find the embedded Node in the wheel and report any CVEs for that Node version, so a stale runtime would be flagged. Being current is the main answer; the rest is evidence that makes reviews easy (PH1-T23):

- A CycloneDX SBOM per release listing Node and every npm and Python dependency, with VEX statements for findings that do not apply.
- PyPI Trusted Publishing with build-provenance attestations, and published checksums.
- Developer ID signing and notarization on macOS, Authenticode signing on Windows (SmartScreen and Defender reputation; the Windows run checks unsigned behaviour).
- CI scans of the built wheels that fail on high or critical findings.

## Decision

**Option A: bundle a Node SEA kernel in per-platform wheels.** `pip install taskwright` just works, including behind mirrors and offline, with one artifact to secure, and every wheel is comfortably under PyPI's limit. Keep `TASKWRIGHT_KERNEL` (tested here) as the override for custom kernels. Prefer Node SEA over Bun: same runtime as the TypeScript kernel and its tests, smaller compressed on Linux and Windows; Bun's faster start-up (10–16 ms vs 21–24 ms warm) does not matter next to UI latency.

Consequences for PH1-T01: build wheels per platform in the release pipeline; ad-hoc sign macOS executables during the build so they run at all; track wheel size in CI with an alert well below 100 MB. For enterprise trust, sign the kernel properly (Developer ID + notarization on macOS, Authenticode on Windows), publish an SBOM and keep the embedded Node patched (PH1-T23, #77).
