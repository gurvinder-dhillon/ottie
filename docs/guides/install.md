---
title: "Install Taskwright"
---

<Badge type="info" text="Guide" /> <Badge type="tip" text="PH1-T43" /> <Badge type="warning" text="Pre-alpha" />

# Install Taskwright

Taskwright runs on Node.js. The CLI holds the kernel: it journals steps, drives pages and apps, and keeps secrets. The Python SDK starts that same kernel as a child process (ADR-001, amended 2026-12-03), so a Python install also needs Node.js and the CLI.

::: warning Not published yet
Taskwright is pre-alpha. Its packages are not on npm or PyPI yet, and the published names are still being chosen (PH1-T26). Until then, [install from source](#from-source). The commands below show the shape the alpha will have.
:::

## What you need

| You want to | You need |
| --- | --- |
| Run flows written in TypeScript or JavaScript | Node.js 22.13 or later, and the CLI |
| Automate web pages | the web driver, and Playwright's Chromium |
| Automate desktop apps (macOS first) | the desktop driver; on macOS, the Accessibility permission |
| Write flows in Python | Python 3.11 or later, and the Python SDK, **plus** Node.js and the CLI |

Node.js 22.13 is the floor because the journal uses `node:sqlite`.

### Supported Node.js versions

- **Supported:** the maintained Node.js release lines from 22 on: 22 (from 22.13) and 24, the LTS lines, and the current line. CI tests on Node.js 22.
- **Not supported:** Node.js 20 and older, and any line past its end of life.
- **Keep it patched:** Taskwright uses your Node.js; it does not ship its own. `taskwright doctor` warns when a newer release of your line fixes security issues (see [Release Supply Chain](../reference/supply-chain.md)).

## Install it yourself

One step at a time, so you can see and control each one.

1. **Node.js 22.13 or later.** From [nodejs.org](https://nodejs.org), or your package manager (`brew install node`, `winget install OpenJS.NodeJS.LTS`, or `nvm install 22`).
2. **The CLI and the web driver:**

   ```bash
   npm install -g @taskwright/cli @taskwright/provider-playwright
   npx playwright install chromium
   ```

3. **The desktop driver** (only for desktop apps):

   ```bash
   npm install -g @taskwright/provider-agent-desktop
   ```

   On macOS, allow the terminal (or the app that runs Taskwright) in **System Settings > Privacy & Security > Accessibility**. Screen Recording is only needed for desktop screenshots in traces.

4. **The Python SDK** (only for flows written in Python):

   ```bash
   pip install taskwright
   ```

   The SDK finds the kernel through `TASKWRIGHT_KERNEL` if you set it, and otherwise the `taskwright` command on your `PATH`.

5. **Check the machine:**

   ```bash
   taskwright doctor
   ```

### What `taskwright doctor` checks

It prints ✓ for what works, `!` for something optional that is missing, and ✗ for something required. Each line that is not ✓ ends with the exact command or setting that fixes it. It exits with 1 only when a required check fails, so scripts and CI can use it. `--json` prints the same checks as JSON.

| Check | Required? | What it looks at |
| --- | --- | --- |
| Node.js | yes | the version is 22.13 or later |
| Node.js security releases | no | no newer release of your line fixes security issues (`--offline` skips this, the one network check) |
| Project | when there is one | `taskwright.config.json` in this folder loads with all its plugins (doctor uses a scratch journal and writes nothing) |
| Web driver, Playwright Chromium | no | the driver resolves, and headless Chromium starts and closes |
| Desktop driver, macOS permissions | no | the driver resolves; on macOS, Accessibility and Screen Recording |
| Python SDK | no | `import taskwright` works in `python3` |

Sample output on a Mac with the drivers installed:

```text
taskwright doctor
  ✓ Node.js: v22.13.0 (22.13 or later is needed)
  ✓ Node.js security releases: no security release newer than v22.13.0 in its line
  ✓ Taskwright CLI: 0.0.0
  - Project: no taskwright.config.json here (only needed for `taskwright run`)
      fix: taskwright init
  ✓ Web driver: @taskwright/provider-playwright found
  ✓ Playwright Chromium: headless Chromium starts
  ✓ Desktop driver: @taskwright/provider-agent-desktop found
  ✓ macOS Accessibility permission: granted
  ! macOS Screen Recording permission: denied (only for desktop screenshots: in traces and screenshot())
      fix: System Settings > Privacy & Security > Screen Recording: allow it, then restart that app
  - Python SDK: not installed (only needed for flows written in Python)
      fix: pip install taskwright  (the name is provisional until the alpha)
Ready. 1 optional item to look at above.
```

## If the Python SDK cannot find the kernel

`Runtime()`, `web.open()` and `desktop.launch()` raise `KernelNotFoundError` with the steps to fix it:

```text
the Taskwright kernel was not found. The Python SDK runs flows on the Taskwright CLI, which needs Node.js.
  1. Install Node.js 22.13 or later: https://nodejs.org (or your package manager)
  2. Install the CLI and the web driver:  npm install -g @taskwright/cli @taskwright/provider-playwright
  3. Check the machine:                   taskwright doctor
Or set TASKWRIGHT_KERNEL to a kernel (for example the CLI's bin.js). See the Install guide.
```

`TASKWRIGHT_KERNEL` can point to the CLI's `bin.js` (run with `node`) or to any kernel executable. Use it when the CLI is not on `PATH`, for example in a project-local install (`npm install @taskwright/cli`, then `TASKWRIGHT_KERNEL=node_modules/@taskwright/cli/dist/bin.js`).

## Offline and locked-down machines

Nothing needs the internet at run time. To install on a machine without it:

1. On a connected machine, pack the packages: `npm pack @taskwright/cli @taskwright/provider-playwright` (and the desktop driver if needed), and `pip download taskwright`.
2. Copy the `.tgz` and wheel files, a Node.js installer, and Playwright's browser folder (`PLAYWRIGHT_BROWSERS_PATH`) to the machine.
3. Install from the files: `npm install -g ./taskwright-cli-<version>.tgz …` and `pip install --no-index --find-links . taskwright`.
4. Run `taskwright doctor`.

## One-line install script

::: info Coming with the alpha (PH1-T43)
A script will do the manual steps above in one command, and end by running `taskwright doctor`. It will be short, readable, and safe to read before you run it. It installs Node.js only if it is missing, and only with your consent. The manual steps above stay supported.
:::

## From source

Until the packages are published, build the CLI from the repository. You need Node.js 22.13 or later, pnpm and, for Python, uv.

```bash
git clone https://github.com/gurvinder-dhillon/taskwright.git
cd taskwright
pnpm install && pnpm build
npx playwright install chromium
node packages/cli/dist/bin.js doctor
```

To use that kernel from Python, point `TASKWRIGHT_KERNEL` to the built CLI:

```bash
export TASKWRIGHT_KERNEL="$PWD/packages/cli/dist/bin.js"
uv sync --all-packages
```
