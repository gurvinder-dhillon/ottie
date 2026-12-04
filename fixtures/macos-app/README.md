# Taskwright macOS Desktop Fixture

A minimal, zero-dependency native AppKit application (`TaskwrightFixture.app`, bundle ID `dev.taskwright.fixture.macos`) used by `@taskwright/provider-agent-desktop` for local macOS Provider TCK and integration tests.

**One registered copy (#196).** Every worktree builds its own copy under the same bundle ID, and `agent-desktop launch` takes only a bundle ID or a name, not a path. `buildMacosFixtureApp()` therefore unregisters every other copy from LaunchServices (including those of removed worktrees) and registers the one it built, so a test never launches a stale copy that shows no window. Tests build it while holding the desktop lock (`lock.mjs`).

**Permissions.** Accessibility for everything; Screen Recording only for screenshots. Without Screen Recording, the macOS TCK reports its screenshot check as not proven and passes the other checks.

## Why a dedicated fixture app?

Per `AGENTS.md`, desktop automation tests may only drive apps they launch themselves (`launch --no-attach`) and must close them in a `finally` block. A dedicated fixture app guarantees tests never collide with apps the developer already has open (such as TextEdit or Calculator).

## Controls

- `invoice-number` (`NSTextField`, label `"Invoice Number"`) — invoice input
- `invoice-amount` (`NSTextField`, label `"Amount"`) — amount input
- `api-secret` (`NSSecureTextField`, label `"API Secret"`) — password field for blind secret injection tests (raw value is never echoed in UI text)
- `auto-approve` (`NSButton` checkbox, title `"Auto Approve"`)
- `submit-invoice` (`NSButton`, title `"Submit Invoice"`) — updates `submission-status`
- `reset-form` (`NSButton`, title `"Reset"`) — clears inputs
- `switch-view` (`NSButton`, title `"Switch View"`) — swaps the form view out of the accessibility tree to test `STALE_REF` invalidation
- `submission-status` (`NSTextField` label, label `"Submission Status"`) — displays submission summary

## Safety

The app automatically terminates after 5 minutes (`TASKWRIGHT_FIXTURE_TTL_SECONDS`, default `300`) so it cannot linger even if a test harness is terminated abruptly.

## Build locally (macOS)

```bash
node fixtures/macos-app/build.mjs
```

Requires Xcode Command Line Tools (`swiftc`). Output is written to `fixtures/macos-app/.build/TaskwrightFixture.app` (gitignored).
