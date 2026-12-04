# `@taskwright/provider-agent-desktop`

Default native desktop driver plugin for Taskwright, wrapping [`vercel-labs/agent-desktop`](https://github.com/vercel-labs/agent-desktop) behind the `@taskwright/protocol` `DriverProvider` contract (ADR-001, ADR-003).

## Platform support

- **macOS (Phase 0 / `PH0-T08`)**: full support via Accessibility (`AXUIElement`).
- **Windows (Phase 1 / `PH1-T05`)**: planned on the same `agent-desktop` CLI envelope.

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

## Safety guarantees

- `launchApp()` always passes `--no-attach` to `agent-desktop launch` so automation refuses to attach to an existing user window.
- Every app launched by the provider is tracked and closed in `dispose()` (with `--force` fallback), and any in-flight CLI child processes are terminated.
- `SecretRef` values (`{ $secret: "NAME" }`) are resolved just-in-time inside `perform()`, never emitted in events, and secure text fields are redacted on snapshot/read (Threat Model T1).

## Native query and wait pushdown (`PH1-T40`)

`provider-agent-desktop` reports `capabilities.nativeQueryPushdown: true` and implements `DriverProvider.query` (via `agent-desktop find`) and `DriverProvider.waitFor` (via `agent-desktop wait`) for `id=`, `role=`, `name=`, and `text=` selectors without taking full accessibility snapshots. Selectors with no native `find` equivalent (such as `role=custom` or multi-parent chains) return `undefined` / `false` so `@taskwright/locators` falls back to snapshot matching.

## Running tests

```bash
# Unit & mocked Provider TCK tests (runs on Linux/macOS in CI)
pnpm --filter @taskwright/provider-agent-desktop test

# Real macOS Provider TCK, integration & process-leak chaos test (run locally on macOS)
pnpm --filter @taskwright/provider-agent-desktop test:macos
```

To write a JSON proof report during the local macOS run:

```bash
TASKWRIGHT_MACOS_REPORT_PATH=macos-tck-report.json \
  pnpm --filter @taskwright/provider-agent-desktop test:macos
```
