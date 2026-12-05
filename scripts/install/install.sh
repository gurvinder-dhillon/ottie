#!/bin/sh
# SPDX-License-Identifier: Apache-2.0
# Ottie installer for macOS and Linux (PH1-T43). Read it before you run it: it is short on purpose.
#
#   curl -fsSL https://raw.githubusercontent.com/gurvinder-dhillon/ottie/main/scripts/install/install.sh | sh
#   curl -fsSL .../install.sh | sh -s -- --with-chromium --dry-run
#
# What it does, in order:
#   1. checks Node.js (22.13 or later). If it is missing or too old, it shows the command for your package manager,
#      and runs it only if you agree (or pass --yes);
#   2. installs the Ottie CLI and the web driver with npm, at a pinned version, without sudo, into one folder
#      (<prefix>/lib/ottie, linked as <prefix>/bin/ottie): npm's global prefix if you can write to it, else ~/.local;
#   3. optionally Playwright's Chromium (--with-chromium) and the Python SDK (--with-python, into your active
#      virtual environment only);
#   4. runs `ottie doctor`.
# Running it twice is safe: npm reinstalls the same version. Nothing is written outside <prefix> and the browser
# and pip caches. To uninstall: rm -rf <prefix>/lib/ottie <prefix>/bin/ottie. --dry-run prints every command instead.

set -eu

OTTIE_VERSION="${OTTIE_VERSION:-0.1.0-alpha.1}" # pinned; updated for each release
NODE_MIN_MAJOR=22
NODE_MIN_MINOR=13

dry_run=0
assume_yes=0
with_chromium=0
with_python=0
from_dir=""
prefix=""

usage() {
  cat <<'EOF'
Usage: install.sh [options]
  --version V       Ottie version to install (default: the pinned one)
  --with-chromium   also install Playwright's Chromium (for web pages)
  --with-python     also install the Python SDK into the active virtual environment
  --from DIR        install Ottie's packages from the .tgz files in DIR (dependencies: your registry or mirror)
  --prefix DIR      npm prefix to install into (default: npm's global folder, or ~/.local)
  --yes             agree to installing Node.js with your package manager if it is needed
  --dry-run         print the commands instead of running them
  -h, --help        this help
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --version) OTTIE_VERSION="$2"; shift 2 ;;
    --with-chromium) with_chromium=1; shift ;;
    --with-python) with_python=1; shift ;;
    --from) from_dir="$2"; shift 2 ;;
    --prefix) prefix="$2"; shift 2 ;;
    --yes) assume_yes=1; shift ;;
    --dry-run) dry_run=1; shift ;;
    -h | --help) usage; exit 0 ;;
    *) echo "unknown option: $1" >&2; usage >&2; exit 2 ;;
  esac
done

say() { printf '%s\n' "ottie-install: $*"; }
run() {
  # Prints, then runs, a command; with --dry-run only prints it.
  printf '  $ %s\n' "$*"
  [ "$dry_run" -eq 1 ] || "$@"
}

# The Python version of a release: 0.1.0-alpha.1 -> 0.1.0a1 (PEP 440).
pep440() { printf '%s' "$1" | sed -e 's/-alpha\./a/' -e 's/-beta\./b/' -e 's/-rc\./rc/'; }

node_ok() {
  command -v node >/dev/null 2>&1 || return 1
  v=$(node -p 'process.versions.node' 2>/dev/null) || return 1
  major=${v%%.*}
  rest=${v#*.}
  minor=${rest%%.*}
  [ "$major" -gt "$NODE_MIN_MAJOR" ] || { [ "$major" -eq "$NODE_MIN_MAJOR" ] && [ "$minor" -ge "$NODE_MIN_MINOR" ]; }
}

# The command that installs Node.js here, or nothing if we know none.
node_install_command() {
  if command -v brew >/dev/null 2>&1; then echo "brew install node"
  elif command -v apt-get >/dev/null 2>&1; then echo "sudo apt-get install -y nodejs npm"
  elif command -v dnf >/dev/null 2>&1; then echo "sudo dnf install -y nodejs npm"
  fi
}

confirm() {
  [ "$assume_yes" -eq 1 ] && return 0
  [ "${OTTIE_INSTALL_NONINTERACTIVE:-0}" = 1 ] && return 1 # CI and tests: no prompt, no consent
  [ -r /dev/tty ] || return 1                              # piped and no terminal: never assume consent
  printf '%s [y/N] ' "$1" >/dev/tty
  read -r answer </dev/tty || return 1
  [ "$answer" = y ] || [ "$answer" = Y ]
}

# 1. Node.js
if node_ok; then
  say "Node.js $(node -p 'process.versions.node') found"
else
  cmd=$(node_install_command)
  say "Ottie needs Node.js ${NODE_MIN_MAJOR}.${NODE_MIN_MINOR} or later$(command -v node >/dev/null 2>&1 && printf ' (found %s)' "$(node -v)")."
  if [ -n "$cmd" ] && confirm "Install it now with: $cmd ?"; then
    # shellcheck disable=SC2086 # the command is one of the fixed strings above
    run $cmd
    [ "$dry_run" -eq 1 ] || node_ok || { say "Node.js is still missing or too old: install ${NODE_MIN_MAJOR}.${NODE_MIN_MINOR}+ from https://nodejs.org and run this again"; exit 1; }
  else
    say "install it${cmd:+ with: $cmd}, or from https://nodejs.org (or with nvm), then run this again"
    [ "$dry_run" -eq 1 ] || exit 1
  fi
fi

# 2. The CLI and the web driver, without sudo, in their own folder: <prefix>/lib/ottie, linked into <prefix>/bin.
#    One folder means Ottie's packages resolve to each other (also when they come from --from files), and
#    uninstalling is removing that folder and the link.
if [ -z "$prefix" ]; then
  global=$(npm prefix -g 2>/dev/null || echo "")
  if [ -n "$global" ] && [ -w "$global" ] && [ -w "$global/lib" ] 2>/dev/null; then
    prefix="$global"
  else
    prefix="$HOME/.local"
  fi
fi
home="$prefix/lib/ottie"
bin="$prefix/bin"
if [ -n "$from_dir" ]; then
  set -- "$from_dir"/*.tgz
  [ -e "$1" ] || { say "no .tgz packages in $from_dir"; exit 1; }
  say "installing Ottie from $from_dir into $home"
else
  set -- "ottie@$OTTIE_VERSION" "@ottie-ai/provider-playwright@$OTTIE_VERSION"
  say "installing Ottie $OTTIE_VERSION into $home"
fi
run mkdir -p "$home" "$bin"
[ -f "$home/package.json" ] || { [ "$dry_run" -eq 1 ] || printf '{ "name": "ottie-install", "private": true }\n' >"$home/package.json"; }
run npm install --prefix "$home" --no-audit --no-fund --loglevel=error "$@"
run ln -sf "$home/node_modules/.bin/ottie" "$bin/ottie"
case ":$PATH:" in
  *":$bin:"*) ;;
  *) say "add $bin to your PATH, for example: echo 'export PATH=\"$bin:\$PATH\"' >> ~/.profile"; PATH="$bin:$PATH" ;;
esac

# 3. Optional parts.
if [ "$with_chromium" -eq 1 ]; then
  # The Playwright that the web driver itself uses, so the browser matches it.
  pw="$home/node_modules/.bin/playwright"
  if [ -x "$pw" ] || [ "$dry_run" -eq 1 ]; then run "$pw" install chromium; else say "Playwright not found next to the web driver; run: npx playwright install chromium"; fi
fi
if [ "$with_python" -eq 1 ]; then
  if [ -n "${VIRTUAL_ENV:-}" ]; then
    run python -m pip install "ottie==$(pep440 "$OTTIE_VERSION")"
  else
    say "the Python SDK goes into your project's virtual environment: activate it, then run: pip install \"ottie==$(pep440 "$OTTIE_VERSION")\""
  fi
fi

# 4. Check the machine.
run "$bin/ottie" doctor
say "done"
