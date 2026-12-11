---
title: "Install Ottie"
---

<Badge type="info" text="Guide" /> <Badge type="tip" text="PH1-T43" /> <Badge type="warning" text="Pre-alpha" />

# Install Ottie

Ottie runs on Node.js. The CLI holds the kernel: it journals steps, drives pages and apps, and keeps secrets. The Python SDK starts that same kernel as a child process (ADR-001, amended 2026-12-03), so a Python install also needs Node.js and the CLI.

::: warning Not published yet
Ottie is pre-alpha. Its packages are not on npm or PyPI yet: they come with the alpha release (PH1-T21). Until then, [install from source](#from-source). The commands below show the shape the alpha will have.
:::

## What you need

| You want to | You need |
| --- | --- |
| Run flows written in TypeScript or JavaScript | Node.js 22.18 or later, and the CLI |
| Automate web pages | the web driver, and Playwright's Chromium |
| Automate desktop apps (macOS, Windows, Linux) | the desktop driver; on macOS, the Accessibility permission; on Linux, the AT-SPI accessibility bus; on Windows, nothing more |
| Write flows in Python | Python 3.11 or later, and the Python SDK, **plus** Node.js and the CLI |

Node.js 22.18 is the floor: the journal uses `node:sqlite`, and from 22.18 Node.js runs TypeScript flows (`.ts`) directly, with nothing to build.

### Supported Node.js versions

- **Supported:** the maintained Node.js release lines from 22 on: 22 (from 22.18) and 24, the LTS lines, and the current line. CI tests on Node.js 22.
- **Not supported:** Node.js 20 and older, and any line past its end of life.
- **Keep it patched:** Ottie uses your Node.js; it does not ship its own. `ottie doctor` warns when a newer release of your line fixes security issues (see [Release Supply Chain](../reference/supply-chain.md)).

## Install it yourself

One step at a time, so you can see and control each one.

1. **Node.js 22.18 or later.** From [nodejs.org](https://nodejs.org), or your package manager (`brew install node`, `winget install OpenJS.NodeJS.LTS`, or `nvm install 22`).
2. **The CLI and the web driver:**

   ```bash
   npm install -g ottie @ottie-ai/provider-playwright
   npx playwright install chromium
   ```

3. **The desktop driver** (only for desktop apps):

   ```bash
   npm install -g @ottie-ai/provider-agent-desktop
   ```

   On macOS, allow the terminal (or the app that runs Ottie) in **System Settings > Privacy & Security > Accessibility**. Screen Recording is only needed for desktop screenshots in traces. On Linux, run Ottie inside your desktop session, with `at-spi2-core` installed (see [Automate a desktop app](../guides/desktop.md)).

4. **The Python SDK** (only for flows written in Python):

   ```bash
   pip install ottie
   ```

   The SDK finds the kernel through `OTTIE_KERNEL` if you set it, and otherwise the `ottie` command on your `PATH`.

5. **Check the machine:**

   ```bash
   ottie doctor
   ```

### What `ottie doctor` checks

It prints ✓ for what works, `!` for something optional that is missing, and ✗ for something required. Each line that is not ✓ ends with the exact command or setting that fixes it. It exits with 1 only when a required check fails, so scripts and CI can use it. `--json` prints the same checks as JSON.

| Check | Required? | What it looks at |
| --- | --- | --- |
| Node.js | yes | the version is 22.18 or later |
| Node.js security releases | no | no newer release of your line fixes security issues (`--offline` skips this, the one network check) |
| Project | when there is one | `ottie.config.json` in this folder loads with all its plugins (doctor uses a scratch journal and writes nothing) |
| Web driver, Playwright Chromium | no | the driver resolves, and headless Chromium starts and closes |
| Desktop driver, permissions | no | the driver resolves; on macOS, Accessibility and Screen Recording; on Linux, the AT-SPI accessibility bus answers |
| Python SDK | no | `import ottie` works in `python3` |

Sample output on a Mac with the drivers installed:

```text
ottie doctor
  ✓ Node.js: v22.18.0 (22.18 or later is needed)
  ✓ Node.js security releases: no security release newer than v22.18.0 in its line
  ✓ Ottie CLI: 0.0.0
  - Project: no ottie.config.json here (only needed for `ottie run`)
      fix: ottie init
  ✓ Web driver: @ottie-ai/provider-playwright found
  ✓ Playwright Chromium: headless Chromium starts
  ✓ Desktop driver: @ottie-ai/provider-agent-desktop found
  ✓ macOS Accessibility permission: granted
  ! macOS Screen Recording permission: denied (only for desktop screenshots: in traces and screenshot())
      fix: System Settings > Privacy & Security > Screen Recording: allow it, then restart that app
  - Python SDK: not installed (only needed for flows written in Python)
      fix: pip install ottie
Ready. 1 optional item to look at above.
```

## If the Python SDK cannot find the kernel

`Runtime()`, `web.open()` and `desktop.launch()` raise `KernelNotFoundError` with the steps to fix it:

```text
the Ottie kernel was not found. The Python SDK runs flows on the Ottie CLI, which needs Node.js.
  1. Install Node.js 22.18 or later: https://nodejs.org (or your package manager)
  2. Install the CLI and the web driver:  npm install -g ottie @ottie-ai/provider-playwright
  3. Check the machine:                   ottie doctor
Or set OTTIE_KERNEL to a kernel (for example the CLI's bin.js). See the Install guide.
```

`OTTIE_KERNEL` can point to the CLI's `bin.js` (run with `node`) or to any kernel executable. Use it when the CLI is not on `PATH`, for example in a project-local install (`npm install ottie`, then `OTTIE_KERNEL=node_modules/ottie/dist/bin.js`).

## Offline and locked-down machines

Nothing needs the internet at run time. Installing does: Ottie's packages depend on others (Zod, Playwright and more). Two ways to install without it:

- **An internal npm mirror** (Artifactory, Nexus, Verdaccio), the usual way in companies: point npm at it (`npm config set registry <mirror>`), then use the script or the manual steps. For the Python SDK, point pip at your PyPI mirror the same way.
- **A prepared folder,** on a connected machine with the same operating system and architecture:
  1. Install into a folder: `sh install.sh --prefix /tmp/ottie --with-chromium` (Playwright keeps its browser in `~/.cache/ms-playwright`, or `PLAYWRIGHT_BROWSERS_PATH`).
  2. Copy `/tmp/ottie` and the browser folder to the same paths on the other machine, with a Node.js installer.
  3. For Python: `pip download ottie -d wheels` on the connected machine, then `pip install --no-index --find-links wheels ottie` on the other.
  4. Run `ottie doctor`.

`--from DIR` installs Ottie's own packages from files in DIR, for example a release's packages, while their dependencies still come from your npm registry or mirror.

## One-line install script

One command does the manual steps above and ends with `ottie doctor`. Read [`scripts/install/install.sh`](https://github.com/gurvinder-dhillon/ottie/blob/main/scripts/install/install.sh) before you run it: it is short on purpose.

```bash
curl -fsSL https://raw.githubusercontent.com/gurvinder-dhillon/ottie/main/scripts/install/install.sh | sh
```

On Windows (PowerShell):

```powershell
irm https://raw.githubusercontent.com/gurvinder-dhillon/ottie/main/scripts/install/install.ps1 | iex
```

::: warning Works once the alpha is published
The script installs from npm, so it works once the alpha is released (PH1-T21), and the address above once the repository is public. Until then, use `--from` with packages you packed yourself, or [install from source](#from-source).
:::

What it does:

1. **Node.js:** checks for 22.18 or later. If it is missing or too old, it shows the command for your package manager (`brew`, `apt-get`, `dnf`, or `winget` on Windows) and runs it only if you agree, or pass `--yes`. Piped with no terminal, it never assumes you agree.
2. **The CLI and the web driver:** installs them at a pinned version into one folder, `<prefix>/lib/ottie`, linked as `<prefix>/bin/ottie`. It never uses `sudo`: the prefix is npm's global folder if you can write to it, otherwise `~/.local` (on Windows, `%LOCALAPPDATA%\Ottie`). If that `bin` folder is not on your `PATH`, it prints the line that adds it, and changes nothing itself.
3. **Optional:** Playwright's Chromium (`--with-chromium`, the version the web driver uses), and the Python SDK (`--with-python`) into your active virtual environment only. It never installs the SDK system-wide.
4. **Check:** runs `ottie doctor`.

| Option (`sh -s -- …`; PowerShell: `-Version`, `-WithChromium` …) | What it does |
| --- | --- |
| `--version V` | install another version than the pinned one |
| `--with-chromium` | also install Playwright's Chromium |
| `--with-python` | also install the Python SDK into the active virtual environment |
| `--from DIR` | install Ottie's packages from the files in DIR; their dependencies still come from your registry or mirror |
| `--prefix DIR` | install under DIR |
| `--yes` | agree to installing Node.js with your package manager |
| `--dry-run` | print every command, run none, write nothing |

- **Safe to run twice:** it reinstalls the same version into the same folder.
- **Uninstall:** `rm -rf <prefix>/lib/ottie <prefix>/bin/ottie` (Windows: remove `%LOCALAPPDATA%\Ottie`).
- **Example:** `curl -fsSL …/install.sh | sh -s -- --with-chromium --dry-run` shows what it would do, without doing it.

## From source

Until the packages are published, build the CLI from the repository. You need Node.js 22.18 or later, pnpm and, for Python, uv.

```bash
git clone https://github.com/gurvinder-dhillon/ottie.git
cd ottie
pnpm install && pnpm build
npx playwright install chromium
node packages/cli/dist/bin.js doctor
```

To use that kernel from Python, point `OTTIE_KERNEL` to the built CLI:

```bash
export OTTIE_KERNEL="$PWD/packages/cli/dist/bin.js"
uv sync --all-packages
```
