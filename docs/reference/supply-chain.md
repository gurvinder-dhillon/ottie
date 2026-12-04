---
title: "Release Supply Chain"
---

<Badge type="info" text="Reference" /> <Badge type="tip" text="PH1-T23" /> <Badge type="info" text="Threat Model T4" /> <Badge type="warning" text="Pre-alpha" />

# Release Supply Chain

What Taskwright publishes comes with what your security team and its scanners need to inspect it: an SBOM of every package and its dependencies, a vulnerability scan, checksums, build-provenance attestations, and VEX statements for findings that do not affect us. Taskwright does not bundle Node.js (ADR-001, amended 2026-12-03): you run your own, and `taskwright doctor` tells you when it needs a security update.

::: warning Not published yet
The packages are not on npm or PyPI yet (PH1-T21; the name is PH1-T26). Everything on this page already runs in CI on the packages exactly as they would be published, and its output is attached to each run. npm provenance and PyPI Trusted Publishing are added by the release workflow itself (PH1-T21), since they are part of publishing.
:::

## What is produced

`scripts/supply-chain.mjs` runs in the `supply-chain` workflow: on pull requests that change dependencies, every Monday, and by hand.

| Output | What it is |
| --- | --- |
| `npm/*.tgz`, `python/*.whl`, `python/*.tar.gz` | Every publishable npm package (`pnpm pack`) and the Python package (`uv build`), as they would be published |
| `sbom/npm.cdx.json`, `sbom/python.cdx.json` | CycloneDX SBOMs (Syft) of each package's full dependency tree, resolved as a user's install would resolve it |
| `scan/*.grype.json` | The vulnerability scan (Grype) of each SBOM |
| `SHA256SUMS` | SHA-256 of every package and SBOM |
| `summary.json` | Packages, component counts, findings by severity, and the verdict |
| Build-provenance attestations | Signed with Sigstore through GitHub, on manual runs (and every release, PH1-T21) |

- **Dependency trees, as users get them:** an npm lockfile over the tarballs, with our own packages pinned to the tarballs so none can come from the registry, and a virtual environment with the wheel installed.
- **The tools are pinned:** Syft 1.57.2 and Grype 0.122.1 (Apache-2.0), downloaded from their GitHub releases and checked against SHA-256 values committed in the script.

## The scan policy

- **The scan fails on a high or critical finding.** Medium and low findings are reported in the run and the summary.
- **VEX:** a finding that does not affect Taskwright is recorded in [`security/vex.openvex.json`](https://github.com/gurvinder-dhillon/taskwright/blob/main/security/vex.openvex.json) (OpenVEX) and does not fail the scan. Every `not_affected` statement needs a justification; the script refuses one without.
- **New vulnerabilities in unchanged dependencies** are caught by the weekly run.

Run it yourself (after `pnpm build`; it downloads the two tools once). Grype's vulnerability database, several GB, is kept in the tools folder too (`<tools>/grype-db`), not in `~/Library/Caches`; delete the folder to free the space:

```bash
node scripts/supply-chain.mjs --install-tools .supply-chain-tools
node scripts/supply-chain.mjs --out .supply-chain --tools .supply-chain-tools
```

## Verify what you install

```bash
sha256sum -c SHA256SUMS                                          # the files are the ones that were built
gh attestation verify taskwright-cli-<version>.tgz --repo gurvinder-dhillon/taskwright   # built by this repository's workflow
```

Feed the SBOMs to your own scanner (Grype, Trivy, Dependency-Track, or your vendor's): they are standard CycloneDX JSON.

## Node.js is yours to update

Taskwright needs Node.js 22.13 or later, and supports the maintained release lines from 22 on (see the [Install guide](../guides/install.md#supported-nodejs-versions)). `taskwright doctor` compares your version with Node's public release list and warns when a newer release of your line fixes security issues:

```text
  ! Node.js security releases: a newer v26.x release fixes security issues: v26.14.0
      fix: Update Node.js to v26.14.0 or later: https://nodejs.org (or your package manager)
```

It only downloads `nodejs.org/dist/index.json`, sending nothing about your machine or project; `taskwright doctor --offline` skips it.
