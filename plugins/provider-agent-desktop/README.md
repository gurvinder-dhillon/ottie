# `@ottie-ai/provider-agent-desktop`

Default native desktop driver plugin for Ottie, wrapping [`vercel-labs/agent-desktop`](https://github.com/vercel-labs/agent-desktop) behind the `@ottie-ai/protocol` `DriverProvider` contract (ADR-001, ADR-003).

## Platform support

- **macOS (Phase 0 / `PH0-T08`)**: full support via Accessibility (`AXUIElement`).
- **Linux (Phase 1 / `PH1-T06`)**: AT-SPI, on Ubuntu 24.04 or later. CI runs the provider TCK and the integration checks against a GTK 3 fixture (`fixtures/linux-app`) under Xvfb with openbox, a D-Bus session and the AT-SPI bus (`.github/workflows/desktop-provider.yml`).
- **Windows (Phase 1 / `PH1-T05`)**: UI Automation, on Windows 10 1809 or later in the signed-in desktop session. The same suite against a WinForms fixture (`fixtures/windows-app`) runs by hand in the same workflow (`workflow_dispatch` with `windows`), with the maintainer's approval for each run.

## Linux setup

Run Node inside the desktop session, so it shares the session's display (`DISPLAY` or `WAYLAND_DISPLAY`) and D-Bus session bus; `at-spi2-core` provides the accessibility bus. `npx agent-desktop status` reports `accessibility: granted` when the bus answers. Qt apps need `QT_ACCESSIBILITY=1` and Chromium needs `--force-renderer-accessibility` at launch. `launch` takes a program on the `PATH`, an absolute path or a desktop id.

```bash
OTTIE_DESKTOP_INTEGRATION=1 pnpm --filter @ottie-ai/provider-agent-desktop test:desktop   # inside a Linux desktop session
```

## macOS permissions

macOS requires **Accessibility** permission for the host app that launches Node (such as Terminal, iTerm, or your IDE).

Check permission state:

```bash
npx agent-desktop status
```

**Screen Recording** permission is only required when calling `captureScreenshot()`; Accessibility-only automation (`snapshot`, `fill`, `click`, `read`) does not require Screen Recording.

## Background behaviour

`agent-desktop` executes ref actions (`click`, `set-value`, `get`, `check`, `uncheck`, `select`, `focus`) using **headless semantic accessibility delivery** by default:

- Launching an app without `--activate` and clicking or setting values on its elements **does not steal OS focus** from the user's frontmost application.
- Physical pointer/keyboard actions (`double-click`, `triple-click`, `right-click`, `hover`) are refused in headless mode (`POLICY_DENIED` / `HEADED_REQUIRED`) and surface as structured `PERMISSION_DENIED` results explaining that explicit opt-in `--headed` (`createAgentDesktopProvider({ headed: true })`) is required. The adapter never auto-switches to `--headed`.
- Secondary surfaces (`sheet`, `popover`, `menu`, `menubar`, `alert`) can be snapshotted via `provider.snapshot(targetId, { surface })`, forwarding `--surface <name>` scoped to the app.

## Screenshots and coordinate actions (`PH1-T07`)

- **Screenshots:** `captureScreenshot(targetId, region?, { mask })` takes the window and crops and masks it in window points, at the display's scale (2 pixels per point on Retina). Masks are painted inside the driver, before the image leaves it.
- **Coordinate actions:** `performAt` clicks or types at a point of the window, for apps with no usable accessibility tree. It needs physical input, so it is available only with `createAgentDesktopProvider({ headed: true })`; `capabilities.coordinateActions` reflects that, and without the opt-in it is refused with `PERMISSION_DENIED`, never escalated.
  - The window is brought to front first, and a point outside the window is refused, so a physical click never lands on another app.
  - Typing at a point clicks it, then types into the element that took focus; if nothing did, it is refused rather than typed somewhere unknown.

## Safety guarantees

- `launchApp()` always passes `--no-attach` to `agent-desktop launch` so automation refuses to attach to an existing user window.
- Every app launched by the provider is tracked and closed in `dispose()` (with `--force` fallback), and any in-flight CLI child processes are terminated.
- `SecretRef` values (`{ $secret: "NAME" }`) are resolved just-in-time inside `perform()`, never emitted in events, and secure text fields are redacted on snapshot/read (Threat Model T1).
- A resolved secret reaches `agent-desktop` on stdin (`type --stdin`, `set-value --stdin`), never as a command-line argument, which other users of the machine could read in the process list.

## Native query and wait pushdown (`PH1-T40`)

`provider-agent-desktop` reports `capabilities.nativeQueryPushdown: true` and implements `DriverProvider.query` (via `agent-desktop find`) and `DriverProvider.waitFor` (via `agent-desktop wait`) for `id=`, `role=`, `name=`, and `text=` selectors without taking full accessibility snapshots. Selectors with no native `find` equivalent (such as `role=custom` or multi-parent chains) return `undefined` / `false` so `@ottie-ai/locators` falls back to snapshot matching.

## Running tests

```bash
# Unit & mocked Provider TCK tests (runs on Linux/macOS in CI)
pnpm --filter @ottie-ai/provider-agent-desktop test

# Real macOS Provider TCK, integration & process-leak chaos test (run locally on macOS)
pnpm --filter @ottie-ai/provider-agent-desktop test:macos
```

To write a JSON proof report during the local macOS run:

```bash
OTTIE_MACOS_REPORT_PATH=macos-tck-report.json \
  pnpm --filter @ottie-ai/provider-agent-desktop test:macos
```
