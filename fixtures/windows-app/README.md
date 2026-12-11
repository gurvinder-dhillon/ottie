# Ottie Windows desktop fixture

A WinForms window (`InvoiceFixture.cs`) with the same controls as the [macOS fixture](../macos-app/README.md). `@ottie-ai/provider-agent-desktop` runs its provider TCK and integration checks against it on Windows (PH1-T05).

- **Build.** `build.mjs` compiles the fixture with the `csc.exe` that ships with the .NET Framework on Windows 10 and later, into `dist/OttieFixture.exe`. It needs no SDK and no download.
- **Controls.** UI Automation exposes each control's `Name` as its AutomationId (`invoice-number`, `invoice-amount`, `api-secret`, `auto-approve`, `submit-invoice`, `reset-form`, `switch-view`, `submission-status`).
- **Secret field.** It uses the system password character, and the app never shows its value.
- **Switch View.** It takes the form out of the window, which makes old refs stale.
- **Lifetime.** The app quits by itself after `OTTIE_FIXTURE_TTL_SECONDS` (default 300).

## Run

The Windows job in `.github/workflows/desktop-provider.yml` runs by hand (`workflow_dispatch` with `windows` checked), with the maintainer's approval for each run. On a Windows machine:

```bash
pnpm --filter @ottie-ai/provider-agent-desktop build
OTTIE_DESKTOP_INTEGRATION=1 pnpm --filter @ottie-ai/provider-agent-desktop test:desktop
```
