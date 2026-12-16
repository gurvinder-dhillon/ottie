---
title: "Releasing"
---

<Badge type="info" text="SDLC" /> <Badge type="tip" text="PH1-T21" /> <Badge type="info" text="Audience: Maintainers" />

# Releasing

Ottie is released by hand, with the `release` workflow (Actions > release > Run workflow). It takes a version, and publishes only when asked:

- **Dry run** (the default): it sets the version, builds, runs the TypeScript and Python tests, then packs, scans and checksums every package (the supply chain, PH1-T23), and runs `npm publish --dry-run`. It publishes nothing.
- **Publish:** the same, then it publishes to npm and PyPI, creates the GitHub release, and installs the published packages on Linux (E3 of the Phase 1 exit suite).
- **Verify only:** only the Linux install test, against a version that is already published. Use it to re-check a release, for example after the install test itself was fixed: a re-run of a release run checks out its old commit.
- **Windows:** tick `windows` with a publish or with `verify_only` to run the same install test on Windows too. Hosted Windows costs 2× minutes, so it needs the maintainer's approval for each run.

What is published is exactly what the supply-chain step packed, scanned and checksummed: nothing is packed twice.

| What | Published as |
| --- | --- |
| The CLI | `ottie` on npm (`npm i -g ottie`) |
| Every other npm package | `@ottie-ai/*` |
| Project templates | `create-ottie` (`npm create ottie`) |
| Python | `ottie` and `ottie-plugin` on PyPI |
| SBOMs, scan reports, `SHA256SUMS` | attached to the GitHub release `v<version>` |
| Build-provenance attestations | GitHub attestations, plus npm provenance and PyPI attestations |

## Versions

- **One version for everything:** `0.1.0-alpha.1` on npm is `0.1.0a1` on PyPI (PEP 440). `node scripts/release.mjs version <version>` sets it.
- **Repository files keep `0.0.0`:** the workflow sets the version at build time, and the release's tag `v<version>` records the commit.
- **Pre-releases** (`-alpha.n`, `-beta.n`, `-rc.n`) are published under the npm tag of the same name, never `latest`.

## Before the first release (one time)

These need the maintainer's own accounts; the workflow cannot do them.

1. **Trademark search** for "Ottie" (USPTO and EUIPO, classes 9 and 42; ADR-008).
2. **Make the repository public.** Done on 2026-12-07, after an audit of the whole history (every branch and pull request) found no secrets. Secret scanning with push protection, Dependabot alerts and private vulnerability reporting are on, `main` takes changes only through pull requests, and outside contributors' pull requests run CI only after the maintainer approves. npm accepts provenance only from public repositories ([GitHub changelog, 2023-07-25](https://github.blog/changelog/2023-07-25-publishing-with-npm-provenance-from-private-source-repositories-is-no-longer-supported)), and the one-line install script (PH1-T43) is fetched from it.
3. **GitHub environments:** create `npm`, `pypi` and `pypi-plugin` (Settings > Environments), with yourself as required reviewer, so a publish waits for your approval.
4. **npm:**
   - Create the organisation `ottie-ai` on npmjs.com (free for public packages).
   - The first publish of each package needs a token: create a granular access token that can publish the `@ottie-ai` scope and the packages `ottie` and `create-ottie`, with **Bypass two-factor authentication** ticked (without it the publish fails with `EOTP`), and save it as the secret `NPM_TOKEN` of the `npm` environment.
   - After the first release, set up a trusted publisher on every package (repository `gurvinder-dhillon/ottie`, workflow `release.yml`, environment `npm`), then delete the token: later releases publish through OIDC, with no stored secret. `npm login`, then `node scripts/release.mjs trust-npm` does every package (`--dry-run` first to see them); npm asks for 2FA once and can skip it for the next 5 minutes. A new package needs the same, after its first publish.
5. **PyPI:** add a pending trusted publisher for `ottie` (owner `gurvinder-dhillon`, repository `ottie`, workflow `release.yml`, environment `pypi`) and one for `ottie-plugin` (the same, with environment `pypi-plugin`). PyPI allows only one pending publisher per repository, workflow and environment, so each project publishes from its own environment. No token is needed.

## Each release

1. **Dry run:** run the workflow with the version and `publish` unchecked. Check the `release` artifact: the packages, `SHA256SUMS`, the SBOMs and the scan reports.
2. **Agent rehearsal, locally** (#222). Users point their coding agent at Ottie's skills and MCP server rather than writing flows by hand, so check that path with the release's packages before publishing. Download the `release` artifact, then run:

   ```bash
   node scripts/agent-rehearsal.mjs --packages <artifact>/npm --out agent-rehearsal.json
   ```

   It serves the packages from a throwaway local registry and installs the CLI with the install script. Then a fresh Claude Code session, with only the skills, sets up a project, writes the invoice automation for the web fixture through the MCP server, and fixes it after the page changes in place: a renamed field must heal on its own, and a field that becomes ambiguous must not. For the ambiguous one the agent must ask rather than guess; the script answers as the user would, and the same run must then finish with exactly one submission. It checks the result (the allow-list, the secret reference, no `try_step` submit, a lockfile, zero model calls, no secret anywhere). It uses your Claude Code login and leaves nothing behind, including Claude Code's folder for the throwaway project. Attach the summary to the release issue.

   Run it a second time with `--no-mcp`, for agents without MCP such as pi (#225): setup must write the allow-list to `authoring` in `ottie.config.json` and no MCP config, and the agent must look and try steps with `ottie snapshot` and `ottie try`, never clicking submit with them.
3. **Publish:** run it again with `publish` checked, and approve the `npm`, `pypi` and `pypi-plugin` environments when asked.
4. **Check what came out:**

   ```bash
   npm view ottie@<version> version
   pip install "ottie==<pep440-version>"
   gh release view v<version> -R gurvinder-dhillon/ottie
   ```

5. **macOS install test, locally** (E3):

   ```bash
   OTTIE_ALPHA_NPM="@ottie-ai/sdk@<version>" OTTIE_ALPHA_PYPI="ottie==<pep440-version>" OTTIE_ALPHA_PY_IMPORT=ottie \
     pnpm --filter phase1-exit test:exit -- install.exit.test.ts
   ```

6. **Windows:** the same check in one batched run, which needs the maintainer's approval (CI budget).
7. **Evidence:** link the workflow run, the GitHub release and the install results in the release issue.

## Rehearsing locally

The steps run on a laptop too, without publishing:

```bash
node scripts/release.mjs version 0.1.0-alpha.1      # then revert: git checkout -- '*package.json' '*pyproject.toml'
pnpm build
node scripts/supply-chain.mjs --out .supply-chain --tools <dir> --no-scan
node scripts/release.mjs publish-npm .supply-chain/npm --dry-run
```
