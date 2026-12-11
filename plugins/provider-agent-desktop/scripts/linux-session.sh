#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Runs a command inside a throwaway Linux desktop session for the desktop driver's CI tests (PH1-T06):
# Xvfb, the openbox window manager, the AT-SPI accessibility bus and a window that holds the focus.
# Call it under dbus-run-session, which provides the D-Bus session bus:
#   dbus-run-session -- scripts/linux-session.sh pnpm test:desktop
set -euo pipefail

# Stop everything this session started (Xvfb, openbox, the bus launcher, the holder), so a second session can start.
trap 'kill $(jobs -p) 2>/dev/null || true; wait 2>/dev/null || true' EXIT

export DISPLAY=:99
Xvfb :99 -screen 0 1280x800x24 -nolisten tcp &
for _ in $(seq 50); do xdpyinfo >/dev/null 2>&1 && break; sleep 0.2; done
xdpyinfo >/dev/null # fail here, with a clear message, if the display never came up

openbox >/dev/null 2>&1 &
/usr/libexec/at-spi-bus-launcher --launch-immediately &
sleep 1

# A desktop always has a focused window; Xvfb has none, and agent-desktop will not launch an app without one.
# The holder is not a Python program: agent-desktop names a Python script's app after the interpreter, and its
# text wait is scoped by app name, so a second python3 app would take the fixture's text waits.
zenity --info --title "Ottie focus holder" --text "Focus" --width 160 --timeout 900 &
for _ in $(seq 50); do xdotool search --name "Ottie focus holder" >/dev/null 2>&1 && break; sleep 0.2; done
# Small, in the bottom-right corner: without a compositor, a window it covered could not be captured (screenshots).
holder_win="$(xdotool search --name "Ottie focus holder" | head -1)"
xdotool windowsize "$holder_win" 160 60 windowmove "$holder_win" 1110 730 windowactivate --sync "$holder_win"

"$(node --input-type=module -e 'const m = await import("./dist/index.js"); console.log(m.resolveAgentDesktopBinary())')" status || true

# Keep the command's exit status through the cleanup above.
set +e
"$@"
status=$?
exit "$status"
